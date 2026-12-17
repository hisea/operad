import Foundation
import Security

/// A `TokenStore` failure. The `OSStatus` is the Keychain's own code; the
/// token itself is never part of the message.
enum TokenStoreError: Error, Equatable, LocalizedError {
    case keychain(OSStatus)

    var errorDescription: String? {
        switch self {
        case let .keychain(status):
            return Words.keychainFailed(status)
        }
    }
}

/// The operad bearer token, as one Keychain generic-password item.
///
/// The item is `kSecClassGenericPassword`, service `io.operad.ios.operad`,
/// account `token`, accessible `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
/// as the old operad-ios app kept it. The token never appears in
/// `UserDefaults`, a URL or a log line.
final class TokenStore {
    /// The Keychain service every build of the app uses.
    static let service = "io.operad.ios.operad"
    /// The Keychain account the token is stored under.
    static let account = "token"

    private let service: String

    init(service: String = TokenStore.service) {
        self.service = service
    }

    /// The stored token, or `nil` when the item is missing or unreadable.
    func get() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// Stores the token, replacing the previous one.
    func set(_ token: String) throws {
        let data = Data(token.utf8)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]

        let update = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else {
            throw TokenStoreError.keychain(update)
        }

        var add = baseQuery
        add.merge(attributes) { _, new in new }
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw TokenStoreError.keychain(status)
        }
    }

    /// Deletes the item. A missing item is not an error. The Keychain's own
    /// status is returned so a caller (or a test) can tell a refused delete
    /// from a successful one.
    @discardableResult
    func delete() -> OSStatus {
        SecItemDelete(baseQuery as CFDictionary)
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: TokenStore.account,
        ]
    }
}
