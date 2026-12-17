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

    /// Whether iOS's App Transport Security refuses plain HTTP to `url`.
    ///
    /// With `NSAllowsLocalNetworking` it allows unqualified names, `.local`
    /// names, loopback and IP literals. It refuses a dotted name elsewhere
    /// (a Tailscale MagicDNS name such as `host.tailnet.ts.net`) and the
    /// Tailscale addresses, which it does not count as local: IPv4
    /// `100.64.0.0/10` and IPv6 `fd7a:115c:a1e0::/48`.
    static func isBlockedByATS(_ url: URL) -> Bool {
        guard
            url.scheme?.lowercased() == "http",
            let host = url.host,
            !host.isEmpty
        else {
            return false
        }
        var name = host.lowercased()
        while name.hasSuffix(".") { name.removeLast() }
        guard !name.isEmpty, !isLoopback(name) else { return false }
        if isTailscale(name) { return true }
        if isIPLiteral(name) { return false }
        // An unqualified name reaches this network only.
        guard name.contains(".") else { return false }
        return !name.hasSuffix(".local")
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

    /// An IPv4 address in any form `inet_aton` reads, or an IPv6 address.
    static func isIPLiteral(_ host: String) -> Bool {
        var name = withoutBrackets(host)
        while name.hasSuffix(".") { name.removeLast() }
        if name.contains(":") {
            var address = in6_addr()
            return name.withCString { inet_pton(AF_INET6, $0, &address) == 1 }
        }
        return ipv4(name) != nil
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
        // A plain-HTTP address ATS refuses is not worth a request.
        guard !PairingAddress.isBlockedByATS(normalized) else {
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
