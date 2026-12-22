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

/// Apple Security framework `errSecItemNotFound`.
#[cfg(any(target_os = "ios", test))]
const IOS_ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

/// Maps an Apple Security framework OSStatus code to a bare `StoreError`.
#[cfg(any(target_os = "ios", test))]
fn ios_store_error_code(code: i32) -> StoreError {
    if code == IOS_ERR_SEC_ITEM_NOT_FOUND {
        StoreError::NotFound
    } else {
        StoreError::Failed
    }
}

/// Decodes raw generic-password bytes from the iOS Security framework as UTF-8,
/// returning a bare `StoreError::Failed` on invalid bytes so no bytes leak.
#[cfg(any(target_os = "ios", test))]
fn decode_ios_password(bytes: Vec<u8>) -> Result<String, StoreError> {
    String::from_utf8(bytes).map_err(|_| StoreError::Failed)
}

/// The item calls of the iOS Security framework, each failing with its
/// OSStatus. `update` and `add` leave the item readable after the first unlock
/// and on this device only (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`),
/// so that it goes to no other phone with a backup.
#[cfg(any(target_os = "ios", test))]
trait IosItems {
    fn read(&self, service: &str, account: &str) -> Result<Vec<u8>, i32>;
    /// Changes the item there is: its secret too when one is given.
    fn update(&self, service: &str, account: &str, secret: Option<&[u8]>) -> Result<(), i32>;
    fn add(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), i32>;
}

/// Reads an item, and moves one stored before to this device only. When that
/// change fails the item stays as it was, and is read all the same.
#[cfg(any(target_os = "ios", test))]
fn ios_get(items: &impl IosItems, service: &str, account: &str) -> Result<String, StoreError> {
    let bytes = items.read(service, account).map_err(ios_store_error_code)?;
    let _ = items.update(service, account, None);
    decode_ios_password(bytes)
}

/// Changes the item, or adds it when there is none. It is never deleted first:
/// a write that fails leaves the item as it was.
#[cfg(any(target_os = "ios", test))]
fn ios_set(
    items: &impl IosItems,
    service: &str,
    account: &str,
    secret: &str,
) -> Result<(), StoreError> {
    match items.update(service, account, Some(secret.as_bytes())) {
        Err(IOS_ERR_SEC_ITEM_NOT_FOUND) => items.add(service, account, secret.as_bytes()),
        updated => updated,
    }
    .map_err(ios_store_error_code)
}

/// iOS: generic password items of the app's own keychain access group.
#[cfg(target_os = "ios")]
mod system {
    use super::{IosItems, SecretStore, StoreError, SystemKeychain, ios_get, ios_set, ios_store_error_code};
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::data::CFData;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::{CFString, CFStringRef};
    use security_framework::passwords::{delete_generic_password, get_generic_password};
    use security_framework_sys::access_control::kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    use security_framework_sys::item::{
        kSecAttrAccount, kSecAttrService, kSecClass, kSecClassGenericPassword, kSecValueData,
    };
    use security_framework_sys::keychain_item::{SecItemAdd, SecItemUpdate};

    // Security.framework's attribute name, which `security-framework-sys` does not declare.
    unsafe extern "C" {
        static kSecAttrAccessible: CFStringRef;
    }

    /// One of the framework's constant strings.
    fn constant(name: CFStringRef) -> CFString {
        // SAFETY: the framework's constants are static strings it keeps.
        unsafe { CFString::wrap_under_get_rule(name) }
    }

    /// What names one item.
    fn item(service: &str, account: &str) -> Vec<(CFString, CFType)> {
        // SAFETY: reading the framework's constants.
        unsafe {
            vec![
                (constant(kSecClass), constant(kSecClassGenericPassword).as_CFType()),
                (constant(kSecAttrService), CFString::new(service).as_CFType()),
                (constant(kSecAttrAccount), CFString::new(account).as_CFType()),
            ]
        }
    }

    /// What an item is written with.
    fn attributes(secret: Option<&[u8]>) -> Vec<(CFString, CFType)> {
        // SAFETY: reading the framework's constants.
        unsafe {
            let mut written = vec![(
                constant(kSecAttrAccessible),
                constant(kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly).as_CFType(),
            )];
            if let Some(secret) = secret {
                written.push((constant(kSecValueData), CFData::from_buffer(secret).as_CFType()));
            }
            written
        }
    }

    fn status(code: i32) -> Result<(), i32> {
        if code == 0 { Ok(()) } else { Err(code) }
    }

    impl IosItems for SystemKeychain {
        fn read(&self, service: &str, account: &str) -> Result<Vec<u8>, i32> {
            get_generic_password(service, account).map_err(|error| error.code())
        }

        fn update(&self, service: &str, account: &str, secret: Option<&[u8]>) -> Result<(), i32> {
            let query = CFDictionary::from_CFType_pairs(&item(service, account));
            let changes = CFDictionary::from_CFType_pairs(&attributes(secret));
            // SAFETY: both dictionaries live through the call.
            status(unsafe {
                SecItemUpdate(query.as_concrete_TypeRef(), changes.as_concrete_TypeRef())
            })
        }

        fn add(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), i32> {
            let mut new = item(service, account);
            new.extend(attributes(Some(secret)));
            let new = CFDictionary::from_CFType_pairs(&new);
            // SAFETY: the dictionary lives through the call, and no result is asked for.
            status(unsafe { SecItemAdd(new.as_concrete_TypeRef(), std::ptr::null_mut()) })
        }
    }

    impl SecretStore for SystemKeychain {
        fn get(&self, service: &str, account: &str) -> Result<String, StoreError> {
            ios_get(self, service, account)
        }

        fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), StoreError> {
            ios_set(self, service, account, secret)
        }

        fn delete(&self, service: &str, account: &str) -> Result<(), StoreError> {
            delete_generic_password(service, account)
                .map_err(|error| ios_store_error_code(error.code()))
        }
    }

    /// The real keychain of a simulator: run by `scripts/verify-ios-nsh.sh`,
    /// which gives the test binary the entitlement the keychain asks for. It
    /// uses a service of its own and made-up secrets, and removes its items.
    #[cfg(test)]
    mod simulator {
        use super::*;
        use core_foundation::base::CFTypeRef;
        use core_foundation::boolean::CFBoolean;
        use security_framework::passwords::set_generic_password;
        use security_framework_sys::item::kSecReturnAttributes;
        use security_framework_sys::keychain_item::SecItemCopyMatching;

        const SERVICE: &str = "io.operad.test.keychain";

        struct Removed(String);

        impl Drop for Removed {
            fn drop(&mut self) {
                let _ = delete_generic_password(SERVICE, &self.0);
            }
        }

        /// Whether the item is readable after the first unlock, on this device only.
        fn this_device_only(account: &str) -> bool {
            let mut query = item(SERVICE, account);
            // SAFETY: reading the framework's constant.
            let wanted = unsafe { constant(kSecReturnAttributes) };
            query.push((wanted, CFBoolean::true_value().as_CFType()));
            let query = CFDictionary::from_CFType_pairs(&query);
            let mut found: CFTypeRef = std::ptr::null();
            // SAFETY: the query lives through the call; a result is the caller's to release.
            let code = unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), &mut found) };
            assert_eq!(code, 0, "the item's attributes could not be read");
            // SAFETY: the attributes of one item are a dictionary, owned by this call.
            let found: CFDictionary<CFString, CFType> =
                unsafe { TCFType::wrap_under_create_rule(found.cast()) };
            // SAFETY: reading the framework's constants.
            let (name, expected) = unsafe {
                (
                    constant(kSecAttrAccessible),
                    constant(kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly),
                )
            };
            found
                .find(&name)
                .and_then(|value| value.downcast::<CFString>())
                .is_some_and(|value| value == expected)
        }

        #[test]
        fn keeps_items_on_this_device_and_moves_an_old_one_there_when_read() {
            let account = format!("http://127.0.0.1:{}", std::process::id());
            let _removed = Removed(account.clone());
            let _ = delete_generic_password(SERVICE, &account);
            let keychain = SystemKeychain;

            // As the module stored an item before: no accessibility of its own.
            set_generic_password(SERVICE, &account, b"made-up-old").expect("an item");
            assert!(!this_device_only(&account));
            assert_eq!(keychain.get(SERVICE, &account), Ok("made-up-old".to_string()));
            assert!(this_device_only(&account));
            assert_eq!(keychain.get(SERVICE, &account), Ok("made-up-old".to_string()));

            // A new secret over an item stored before.
            delete_generic_password(SERVICE, &account).expect("removed");
            set_generic_password(SERVICE, &account, b"made-up-old").expect("an item");
            assert_eq!(keychain.set(SERVICE, &account, "made-up-new"), Ok(()));
            assert!(this_device_only(&account));
            assert_eq!(keychain.get(SERVICE, &account), Ok("made-up-new".to_string()));

            // A first secret.
            assert_eq!(keychain.delete(SERVICE, &account), Ok(()));
            assert_eq!(keychain.get(SERVICE, &account), Err(StoreError::NotFound));
            assert_eq!(keychain.set(SERVICE, &account, "made-up-first"), Ok(()));
            assert!(this_device_only(&account));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_os = "ios"))]
    #[test]
    fn only_a_missing_item_is_not_found() {
        use super::system::store_error;
        assert_eq!(store_error(keyring::Error::NoEntry), StoreError::NotFound);
        assert_eq!(
            store_error(keyring::Error::NoDefaultStore),
            StoreError::Failed
        );
    }

    #[cfg(not(target_os = "ios"))]
    #[test]
    fn a_platform_error_holding_the_secret_carries_none_of_it() {
        use super::system::store_error;
        // keyring's BadEncoding holds the item's bytes; the error kept is bare.
        let error = store_error(keyring::Error::BadEncoding(b"secret-token".to_vec()));
        assert_eq!(error, StoreError::Failed);
        assert!(!format!("{error:?}").contains("secret"));
    }

    #[test]
    fn ios_only_not_found_maps_to_not_found() {
        assert_eq!(
            ios_store_error_code(IOS_ERR_SEC_ITEM_NOT_FOUND),
            StoreError::NotFound
        );
        // errSecMissingEntitlement (-34018), errSecDuplicateItem (-25299), errSecParam (-50)
        assert_eq!(ios_store_error_code(-34018), StoreError::Failed);
        assert_eq!(ios_store_error_code(-25299), StoreError::Failed);
        assert_eq!(ios_store_error_code(-50), StoreError::Failed);
    }

    #[test]
    fn ios_password_decoding_accepts_utf8_and_drops_invalid_bytes() {
        assert_eq!(
            decode_ios_password(b"operad-token".to_vec()),
            Ok("operad-token".to_string())
        );
        let invalid = decode_ios_password(vec![0xff, 0xfe, b's', b'e', b'c']);
        assert_eq!(invalid, Err(StoreError::Failed));
        assert!(!format!("{invalid:?}").contains("sec"));
    }

    /// One item, and whether it is kept to this device. A status in `refuses`
    /// fails every change and leaves the item alone, as the framework does.
    #[derive(Default)]
    struct FakeItems {
        item: std::cell::RefCell<Option<(Vec<u8>, bool)>>,
        refuses: Option<i32>,
    }

    impl FakeItems {
        /// An item stored before: not kept to this device.
        fn with_old_item(refuses: Option<i32>) -> Self {
            FakeItems {
                item: std::cell::RefCell::new(Some((b"made-up-old".to_vec(), false))),
                refuses,
            }
        }

        fn held(&self) -> Option<(Vec<u8>, bool)> {
            self.item.borrow().clone()
        }
    }

    impl IosItems for FakeItems {
        fn read(&self, _service: &str, _account: &str) -> Result<Vec<u8>, i32> {
            self.held()
                .map(|(secret, _)| secret)
                .ok_or(IOS_ERR_SEC_ITEM_NOT_FOUND)
        }

        fn update(&self, _service: &str, _account: &str, secret: Option<&[u8]>) -> Result<(), i32> {
            let mut item = self.item.borrow_mut();
            let Some(held) = item.as_mut() else {
                return Err(IOS_ERR_SEC_ITEM_NOT_FOUND);
            };
            if let Some(status) = self.refuses {
                return Err(status);
            }
            if let Some(secret) = secret {
                held.0 = secret.to_vec();
            }
            held.1 = true;
            Ok(())
        }

        fn add(&self, _service: &str, _account: &str, secret: &[u8]) -> Result<(), i32> {
            if let Some(status) = self.refuses {
                return Err(status);
            }
            *self.item.borrow_mut() = Some((secret.to_vec(), true));
            Ok(())
        }
    }

    /// errSecInteractionNotAllowed: the phone is locked.
    const LOCKED: i32 = -25308;

    #[test]
    fn ios_reading_an_item_stored_before_keeps_it_to_this_device() {
        let items = FakeItems::with_old_item(None);
        assert_eq!(ios_get(&items, "s", "a"), Ok("made-up-old".to_string()));
        assert_eq!(items.held(), Some((b"made-up-old".to_vec(), true)));
    }

    #[test]
    fn ios_an_item_that_cannot_be_changed_is_still_read_and_kept() {
        let items = FakeItems::with_old_item(Some(LOCKED));
        assert_eq!(ios_get(&items, "s", "a"), Ok("made-up-old".to_string()));
        assert_eq!(items.held(), Some((b"made-up-old".to_vec(), false)));
    }

    #[test]
    fn ios_a_new_secret_is_added_or_changes_the_item_to_this_device() {
        let items = FakeItems::default();
        assert_eq!(ios_get(&items, "s", "a"), Err(StoreError::NotFound));
        assert_eq!(ios_set(&items, "s", "a", "made-up-1"), Ok(()));
        assert_eq!(items.held(), Some((b"made-up-1".to_vec(), true)));
        let old = FakeItems::with_old_item(None);
        assert_eq!(ios_set(&old, "s", "a", "made-up-2"), Ok(()));
        assert_eq!(old.held(), Some((b"made-up-2".to_vec(), true)));
    }

    #[test]
    fn ios_a_write_that_fails_leaves_the_old_item() {
        let items = FakeItems::with_old_item(Some(LOCKED));
        assert_eq!(ios_set(&items, "s", "a", "made-up-2"), Err(StoreError::Failed));
        assert_eq!(items.held(), Some((b"made-up-old".to_vec(), false)));
    }
}
