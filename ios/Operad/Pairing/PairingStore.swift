import Foundation
import Security

/// The paired server: its address and the token every request carries.
struct Credentials: Equatable {
    let url: URL
    let token: String
}

/// The token never reaches a log or a test failure's description.
extension Credentials: CustomStringConvertible, CustomDebugStringConvertible {
    var description: String { "Credentials(url: \(url.absoluteString), token: <redacted>)" }
    var debugDescription: String { description }
}

/// The pair's halves: the address in `UserDefaults`, the token in the Keychain
/// through `TokenStore`. Copied from the old operad-ios app, with one address.
///
/// `read` returns `nil` unless both are there: an address without a token is
/// not a pair. `delete` removes both, which is what Unpair does.
final class PairingStore {
    /// The `UserDefaults` key the address is stored under.
    static let urlKey = "io.operad.ios.server.url"

    private let defaults: UserDefaults
    private let tokens: TokenStore

    init(defaults: UserDefaults = .standard, tokens: TokenStore = TokenStore()) {
        self.defaults = defaults
        self.tokens = tokens
    }

    /// The stored pair, or `nil` when the address or the token is missing.
    func read() -> Credentials? {
        guard
            let text = defaults.string(forKey: Self.urlKey),
            let url = URL(string: text),
            let token = tokens.get(),
            !token.isEmpty
        else {
            return nil
        }
        return Credentials(url: PairingAddress.normalized(url), token: token)
    }

    /// Stores the pair. The token is written first, so a failed Keychain write
    /// leaves no address pointing at a token it does not have.
    func write(_ credentials: Credentials) throws {
        try tokens.set(credentials.token)
        defaults.set(PairingAddress.normalized(credentials.url).absoluteString, forKey: Self.urlKey)
    }

    /// Deletes the address and the token. A missing item is not an error.
    @discardableResult
    func delete() -> OSStatus {
        defaults.removeObject(forKey: Self.urlKey)
        return tokens.delete()
    }
}
