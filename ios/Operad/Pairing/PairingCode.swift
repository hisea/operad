import Foundation

/// How the app reads a server address: which addresses iOS refuses in plain
/// HTTP, and which are on the tailnet. Copied from the old operad-ios app.
enum PairingAddress {
    /// A server root without a trailing slash.
    static func normalized(_ url: URL) -> URL {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return url
        }
        var path = components.path
        while path.count > 1, path.hasSuffix("/") { path.removeLast() }
        if path == "/" { path = "" }
        components.path = path
        return components.url ?? url
    }

    /// Whether the app refuses plain HTTP to `url`: the token would cross
    /// networks unencrypted. Plain HTTP is only for an address on this
    /// network: loopback, a private or link-local IP address (10/8,
    /// 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10), a `.local`
    /// name or a name without a dot. Everything else needs https, a public IP
    /// address and a tailnet address (`*.ts.net`, 100.64/10) included.
    static func needsHTTPS(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "http" else { return false }
        guard let host = url.host, !host.isEmpty else { return true }
        var name = withoutBrackets(host)
        while name.hasSuffix(".") { name.removeLast() }
        guard !name.isEmpty else { return true }
        if isLoopback(name) { return false }
        if name.contains(":") {
            var address = in6_addr()
            guard name.withCString({ inet_pton(AF_INET6, $0, &address) }) == 1 else { return true }
            let bytes = withUnsafeBytes(of: address) { Array($0) }
            // An IPv4-mapped address (::ffff:a.b.c.d, in either spelling)
            // is the IPv4 address it carries.
            if bytes[0..<10].allSatisfy({ $0 == 0 }), bytes[10] == 0xff, bytes[11] == 0xff {
                let mapped = bytes[12...].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
                return !onThisNetwork(mapped)
            }
            let uniqueLocal = bytes[0] & 0xfe == 0xfc
            let linkLocal = bytes[0] == 0xfe && bytes[1] & 0xc0 == 0x80
            return !(uniqueLocal || linkLocal)
        }
        if let address = ipv4(name) {
            return !onThisNetwork(address)
        }
        return name.contains(".") && !name.hasSuffix(".local")
    }

    /// An IPv4 address on this network: loopback, private or link-local.
    private static func onThisNetwork(_ address: UInt32) -> Bool {
        address & 0xff00_0000 == 0x7f00_0000 // 127/8
            || address & 0xff00_0000 == 0x0a00_0000 // 10/8
            || address & 0xfff0_0000 == 0xac10_0000 // 172.16/12
            || address & 0xffff_0000 == 0xc0a8_0000 // 192.168/16
            || address & 0xffff_0000 == 0xa9fe_0000 // 169.254/16
    }

    /// Whether `url` names the server on the tailnet: a MagicDNS name under
    /// `.ts.net`, or a Tailscale address. Such an address dials through the
    /// app's own node when the node is on.
    static func isTailnetURL(_ url: URL) -> Bool {
        guard let host = url.host, !host.isEmpty else { return false }
        var name = withoutBrackets(host)
        while name.hasSuffix(".") { name.removeLast() }
        guard !name.isEmpty else { return false }
        return name.hasSuffix(".ts.net") || isTailscale(name)
    }

    /// A Tailscale address: IPv4 `100.64.0.0/10` or IPv6 `fd7a:115c:a1e0::/48`.
    static func isTailscale(_ host: String) -> Bool {
        var name = withoutBrackets(host)
        while name.hasSuffix(".") { name.removeLast() }
        if name.contains(":") {
            var address = in6_addr()
            guard name.withCString({ inet_pton(AF_INET6, $0, &address) }) == 1 else {
                return false
            }
            let prefix: [UInt8] = [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]
            return withUnsafeBytes(of: address) { bytes in
                Array(bytes.prefix(prefix.count)) == prefix
            }
        }
        guard let address = ipv4(name) else { return false }
        // The high 10 bits of 100.64.0.0/10, as a network-order number.
        return address & 0xffc0_0000 == 0x6440_0000
    }

    /// `localhost` (and names under `.localhost`), `::1`, the IPv4-mapped
    /// loopback, and every spelling of `127.0.0.0/8`.
    static func isLoopback(_ host: String) -> Bool {
        var name = host.lowercased()
        while name.hasSuffix(".") { name.removeLast() }
        if name == "localhost" || name.hasSuffix(".localhost") || name == "::1" {
            return true
        }
        if name.hasPrefix("::ffff:") {
            return isLoopback(String(name.dropFirst("::ffff:".count)))
        }
        guard let address = ipv4(name) else { return false }
        return address & 0xff00_0000 == 0x7f00_0000
    }

    private static func ipv4(_ host: String) -> UInt32? {
        var address = in_addr()
        guard host.withCString({ inet_aton($0, &address) }) == 1 else {
            return nil
        }
        return UInt32(bigEndian: address.s_addr)
    }

    private static func withoutBrackets(_ host: String) -> String {
        var name = host.lowercased()
        if name.hasPrefix("["), name.hasSuffix("]") {
            name = String(name.dropFirst().dropLast())
        }
        return name
    }
}

/// A pairing link, decoded: `operad://pair?url=<url>&token=<token>`, the link
/// the QR code of `operad pair` carries (`src/connection/link.ts`).
///
/// Every other query item is ignored. The same rules read a typed address and
/// token: the address is `http` or `https` with a host, and the token is not
/// empty.
struct PairingCode: Equatable {
    let url: URL
    let token: String

    static let scheme = "operad"
    static let host = "pair"

    /// Parses a scanned payload, or says why it is not a pairing link.
    static func parse(_ text: String) -> Result<PairingCode, PairingCodeError> {
        guard let components = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return .failure(.notALink)
        }
        guard components.scheme?.lowercased() == scheme else {
            return .failure(.wrongScheme)
        }
        guard components.host?.lowercased() == host else {
            return .failure(.wrongHost)
        }
        let items = components.queryItems ?? []
        guard let address = items.first(where: { $0.name == "url" })?.value else {
            return .failure(.missingURL)
        }
        guard let token = items.first(where: { $0.name == "token" })?.value else {
            return .failure(.missingToken)
        }
        return parse(urlText: address, token: token)
    }

    /// Parses a typed address and token with the same rules as a scanned link.
    static func parse(urlText: String, token: String) -> Result<PairingCode, PairingCodeError> {
        let address = urlText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !address.isEmpty else {
            return .failure(.missingURL)
        }
        guard
            let components = URLComponents(string: address),
            let scheme = components.scheme?.lowercased(),
            scheme == "http" || scheme == "https",
            let host = components.host,
            !host.isEmpty,
            components.user == nil,
            components.password == nil,
            let url = components.url
        else {
            return .failure(.invalidURL)
        }
        let normalized = PairingAddress.normalized(url)
        // The token is not sent in the clear beyond this network.
        guard !PairingAddress.needsHTTPS(normalized) else {
            return .failure(.plainHTTPNeedsHTTPS)
        }
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else {
            return .failure(.invalidToken)
        }
        return .success(PairingCode(url: normalized, token: token))
    }
}

/// The token never reaches a log or a test failure's description.
extension PairingCode: CustomStringConvertible, CustomDebugStringConvertible {
    var description: String { "PairingCode(url: \(url.absoluteString), token: <redacted>)" }
    var debugDescription: String { description }
}

/// Why a payload is not a pairing, in one line the pairing screen shows.
enum PairingCodeError: Error, Equatable, LocalizedError {
    case notALink
    case wrongScheme
    case wrongHost
    case missingURL
    case invalidURL
    case plainHTTPNeedsHTTPS
    case missingToken
    case invalidToken

    var errorDescription: String? {
        switch self {
        case .notALink: return Words.notALink
        case .wrongScheme: return Words.wrongScheme
        case .wrongHost: return Words.wrongHost
        case .missingURL: return Words.missingURL
        case .invalidURL: return Words.invalidURL
        case .plainHTTPNeedsHTTPS: return Words.plainHTTPNeedsHTTPS
        case .missingToken: return Words.missingToken
        case .invalidToken: return Words.invalidToken
        }
    }
}
