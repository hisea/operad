//! The keychain module against an in-memory keychain, and one real round
//! trip through the system's keychain on macOS.

use std::cell::RefCell;
use std::collections::BTreeMap;

use operad_desktop_native::keychain::{
    self, DELETE_FAILED, READ_FAILED, SERVICE, SecretStore, StoreError, WRITE_FAILED,
};

/// Items by (service, account); `failing` makes every call fail.
#[derive(Default)]
struct MemoryStore {
    items: RefCell<BTreeMap<(String, String), String>>,
    failing: bool,
}

impl MemoryStore {
    fn failing() -> Self {
        MemoryStore {
            failing: true,
            ..Default::default()
        }
    }

    fn keys(&self) -> Vec<(String, String)> {
        self.items.borrow().keys().cloned().collect()
    }
}

impl SecretStore for MemoryStore {
    fn get(&self, service: &str, account: &str) -> Result<String, StoreError> {
        if self.failing {
            return Err(StoreError::Failed);
        }
        self.items
            .borrow()
            .get(&(service.to_owned(), account.to_owned()))
            .cloned()
            .ok_or(StoreError::NotFound)
    }

    fn set(&self, service: &str, account: &str, secret: &str) -> Result<(), StoreError> {
        if self.failing {
            return Err(StoreError::Failed);
        }
        self.items
            .borrow_mut()
            .insert((service.to_owned(), account.to_owned()), secret.to_owned());
        Ok(())
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), StoreError> {
        if self.failing {
            return Err(StoreError::Failed);
        }
        self.items
            .borrow_mut()
            .remove(&(service.to_owned(), account.to_owned()))
            .map(|_| ())
            .ok_or(StoreError::NotFound)
    }
}

const SERVER: &str = "http://127.0.0.1:4777";

#[test]
fn keeps_the_token_under_the_earlier_apps_service_and_the_servers_address() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVER, "t-1").unwrap();
    assert_eq!(SERVICE, "io.operad.desktop");
    assert_eq!(
        store.keys(),
        vec![("io.operad.desktop".to_owned(), SERVER.to_owned())]
    );
}

#[test]
fn reads_a_token_the_earlier_app_kept() {
    let store = MemoryStore::default();
    store.set("io.operad.desktop", SERVER, "old-token").unwrap();
    assert_eq!(
        keychain::get(&store, SERVER),
        Ok(Some("old-token".to_owned()))
    );
}

#[test]
fn gives_none_for_a_server_with_no_token() {
    let store = MemoryStore::default();
    assert_eq!(keychain::get(&store, SERVER), Ok(None));
}

#[test]
fn a_second_set_replaces_the_token() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVER, "t-1").unwrap();
    keychain::set(&store, SERVER, "t-2").unwrap();
    assert_eq!(keychain::get(&store, SERVER), Ok(Some("t-2".to_owned())));
}

#[test]
fn keeps_each_servers_token_apart() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVER, "t-1").unwrap();
    keychain::set(&store, "http://100.64.0.2:4777", "t-2").unwrap();
    assert_eq!(keychain::get(&store, SERVER), Ok(Some("t-1".to_owned())));
    assert_eq!(
        keychain::get(&store, "http://100.64.0.2:4777"),
        Ok(Some("t-2".to_owned()))
    );
}

#[test]
fn delete_removes_the_token_and_a_missing_one_is_not_an_error() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVER, "t-1").unwrap();
    assert_eq!(keychain::delete(&store, SERVER), Ok(()));
    assert_eq!(keychain::get(&store, SERVER), Ok(None));
    assert_eq!(keychain::delete(&store, SERVER), Ok(()));
}

#[test]
fn a_failing_keychain_gives_the_fixed_texts() {
    let store = MemoryStore::failing();
    assert_eq!(keychain::get(&store, SERVER), Err(READ_FAILED));
    assert_eq!(
        keychain::set(&store, SERVER, "secret-token"),
        Err(WRITE_FAILED)
    );
    assert_eq!(keychain::delete(&store, SERVER), Err(DELETE_FAILED));
    for text in [READ_FAILED, WRITE_FAILED, DELETE_FAILED] {
        assert!(!text.contains("secret-token"));
    }
}

#[test]
fn an_empty_server_address_is_refused() {
    let store = MemoryStore::default();
    assert_eq!(keychain::set(&store, "", "t-1"), Err(WRITE_FAILED));
    assert_eq!(keychain::get(&store, ""), Err(READ_FAILED));
    assert_eq!(keychain::delete(&store, ""), Err(DELETE_FAILED));
    assert!(store.keys().is_empty());
}

/// Whether this machine has a keychain to write to: a default keychain.
#[cfg(target_os = "macos")]
fn has_keychain() -> bool {
    std::process::Command::new("security")
        .arg("default-keychain")
        .output()
        .map(|out| out.status.success() && !out.stdout.is_empty())
        .unwrap_or(false)
}

/// The system's keychain: write, read, replace and remove an item, under a
/// service of its own so the app's items are never touched. Skipped, with a
/// line saying so, where there is no keychain; not built off macOS.
#[cfg(target_os = "macos")]
#[test]
fn round_trip_through_the_macos_keychain() {
    use keychain::SystemKeychain;
    if !has_keychain() {
        eprintln!("skipped: this machine has no default keychain");
        return;
    }
    let service = "io.operad.desktop.test";
    let account = format!("http://127.0.0.1:{}", std::process::id());
    let store = SystemKeychain;
    assert_eq!(store.get(service, &account), Err(StoreError::NotFound));
    store.set(service, &account, "t-1").unwrap();
    store.set(service, &account, "t-2").unwrap();
    assert_eq!(store.get(service, &account), Ok("t-2".to_owned()));
    store.delete(service, &account).unwrap();
    assert_eq!(store.get(service, &account), Err(StoreError::NotFound));
    assert_eq!(store.delete(service, &account), Err(StoreError::NotFound));
}
