//! The token of each server in the system's keychain. The service and the
//! account are those of the earlier app (`desktop/src/bun/secrets.ts`): the
//! service `io.operad.desktop` and the server's address, so the tokens it
//! kept stay readable.

/// The keychain service the earlier app kept its tokens under.
pub const SERVICE: &str = "io.operad.desktop";

/// The error texts. They are fixed: an error never carries a token or the
/// platform's own message, which could hold one.
pub const READ_FAILED: &str = "the keychain could not be read";
pub const WRITE_FAILED: &str = "the keychain could not be written";
pub const DELETE_FAILED: &str = "the keychain item could not be removed";

/// Why a store call failed, without any detail that could hold a secret.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreError {
    /// There is no item for the service and account.
    NotFound,
    /// Anything else: no keychain, access refused, a bad item.
    Failed,
}

/// A keychain: items by service and account. Tests pass an in-memory fake.
pub trait SecretStore {
    fn get(&self, service: &str, account: &str) -> Result<String, StoreError>;
    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), StoreError>;
    fn delete(&self, service: &str, account: &str) -> Result<(), StoreError>;
}

/// The token kept for `server`, or `None` when there is none.
pub fn get(store: &impl SecretStore, server: &str) -> Result<Option<String>, &'static str> {
    if server.is_empty() {
        return Err(READ_FAILED);
    }
    match store.get(SERVICE, server) {
        Ok(token) => Ok(Some(token)),
        Err(StoreError::NotFound) => Ok(None),
        Err(StoreError::Failed) => Err(READ_FAILED),
    }
}

/// Keeps `token` for `server`, replacing the one kept before.
pub fn set(store: &impl SecretStore, server: &str, token: &str) -> Result<(), &'static str> {
    if server.is_empty() {
        return Err(WRITE_FAILED);
    }
    store.set(SERVICE, server, token).map_err(|_| WRITE_FAILED)
}

/// Removes the token kept for `server`; nothing kept is not an error.
pub fn delete(store: &impl SecretStore, server: &str) -> Result<(), &'static str> {
    if server.is_empty() {
        return Err(DELETE_FAILED);
    }
    match store.delete(SERVICE, server) {
        Ok(()) | Err(StoreError::NotFound) => Ok(()),
        Err(StoreError::Failed) => Err(DELETE_FAILED),
    }
}

/// The system's keychain through the `keyring` crate: the macOS Keychain's
/// generic passwords (service and account, as `security -s -a` writes them)
/// and the Windows Credential Manager.
pub struct SystemKeychain;

fn store_error(error: keyring::Error) -> StoreError {
    match error {
        keyring::Error::NoEntry => StoreError::NotFound,
        _ => StoreError::Failed,
    }
}

impl SecretStore for SystemKeychain {
    fn get(&self, service: &str, account: &str) -> Result<String, StoreError> {
        let entry = keyring::Entry::new(service, account).map_err(store_error)?;
        entry.get_password().map_err(store_error)
    }

    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), StoreError> {
        let entry = keyring::Entry::new(service, account).map_err(store_error)?;
        entry.set_password(secret).map_err(store_error)
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), StoreError> {
        let entry = keyring::Entry::new(service, account).map_err(store_error)?;
        entry.delete_credential().map_err(store_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_missing_item_is_not_found() {
        assert_eq!(store_error(keyring::Error::NoEntry), StoreError::NotFound);
        assert_eq!(
            store_error(keyring::Error::NoDefaultStore),
            StoreError::Failed
        );
    }

    #[test]
    fn a_platform_error_holding_the_secret_carries_none_of_it() {
        // keyring's BadEncoding holds the item's bytes; the error kept is bare.
        let error = store_error(keyring::Error::BadEncoding(b"secret-token".to_vec()));
        assert_eq!(error, StoreError::Failed);
        assert!(!format!("{error:?}").contains("secret"));
    }
}
