//! Secrets in the system's keychain, by the caller's service and account.
//! The caller chooses both; this module has no service of its own.

/// The error texts. They are fixed: an error never carries a secret or the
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

/// The secret kept for `service` and `account`, or `None` when there is none.
pub fn get(
    store: &impl SecretStore,
    service: &str,
    account: &str,
) -> Result<Option<String>, &'static str> {
    if service.is_empty() || account.is_empty() {
        return Err(READ_FAILED);
    }
    match store.get(service, account) {
        Ok(secret) => Ok(Some(secret)),
        Err(StoreError::NotFound) => Ok(None),
        Err(StoreError::Failed) => Err(READ_FAILED),
    }
}

/// Keeps `secret` for `service` and `account`, replacing the one kept before.
pub fn set(
    store: &impl SecretStore,
    service: &str,
    account: &str,
    secret: &str,
) -> Result<(), &'static str> {
    if service.is_empty() || account.is_empty() {
        return Err(WRITE_FAILED);
    }
    store
        .set(service, account, secret)
        .map_err(|_| WRITE_FAILED)
}

/// Removes the secret kept for `service` and `account`; nothing kept is not
/// an error.
pub fn delete(store: &impl SecretStore, service: &str, account: &str) -> Result<(), &'static str> {
    if service.is_empty() || account.is_empty() {
        return Err(DELETE_FAILED);
    }
    match store.delete(service, account) {
        Ok(()) | Err(StoreError::NotFound) => Ok(()),
        Err(StoreError::Failed) => Err(DELETE_FAILED),
    }
}

/// The system's keychain through the `keyring` crate: the macOS Keychain's
/// generic passwords (service and account, as `security -s -a` writes them)
/// and the Windows Credential Manager.
pub struct SystemKeychain;

#[cfg(not(target_os = "ios"))]
mod system {
    use super::{SecretStore, StoreError, SystemKeychain};

    pub(super) fn store_error(error: keyring::Error) -> StoreError {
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
}

/// iOS: generic password items of the app's own keychain access group.
#[cfg(target_os = "ios")]
mod system {
    use super::{SecretStore, StoreError, SystemKeychain};
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    /// errSecItemNotFound.
    const NOT_FOUND: i32 = -25300;

    fn store_error(error: security_framework::base::Error) -> StoreError {
        if error.code() == NOT_FOUND {
            StoreError::NotFound
        } else {
            StoreError::Failed
        }
    }

    impl SecretStore for SystemKeychain {
        fn get(&self, service: &str, account: &str) -> Result<String, StoreError> {
            let bytes = get_generic_password(service, account).map_err(store_error)?;
            String::from_utf8(bytes).map_err(|_| StoreError::Failed)
        }

        fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), StoreError> {
            set_generic_password(service, account, secret.as_bytes()).map_err(store_error)
        }

        fn delete(&self, service: &str, account: &str) -> Result<(), StoreError> {
            delete_generic_password(service, account).map_err(store_error)
        }
    }
}

#[cfg(all(test, not(target_os = "ios")))]
mod tests {
    use super::system::store_error;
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
