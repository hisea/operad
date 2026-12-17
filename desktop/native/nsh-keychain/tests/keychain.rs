//! The keychain module against an in-memory keychain, through its real
//! exports for the fixed errors, and one real round trip through the system's
//! keychain on macOS.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;

use nsh_keychain::Keychain;
use nsh_keychain::keychain::{
    self, DELETE_FAILED, READ_FAILED, SecretStore, StoreError, WRITE_FAILED,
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

const SERVICE: &str = "com.example.app";
const SERVER: &str = "http://127.0.0.1:4777";

fn block_on<F: Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a Tokio runtime")
        .block_on(future)
}

#[test]
fn keeps_the_secret_under_the_callers_service_and_account() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVICE, SERVER, "t-1").unwrap();
    assert_eq!(store.keys(), vec![(SERVICE.to_owned(), SERVER.to_owned())]);
}

#[test]
fn reads_a_secret_the_caller_kept() {
    let store = MemoryStore::default();
    store.set(SERVICE, SERVER, "old-token").unwrap();
    assert_eq!(
        keychain::get(&store, SERVICE, SERVER),
        Ok(Some("old-token".to_owned()))
    );
}

#[test]
fn gives_none_for_an_account_with_no_secret() {
    let store = MemoryStore::default();
    assert_eq!(keychain::get(&store, SERVICE, SERVER), Ok(None));
}

#[test]
fn a_second_set_replaces_the_secret() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVICE, SERVER, "t-1").unwrap();
    keychain::set(&store, SERVICE, SERVER, "t-2").unwrap();
    assert_eq!(
        keychain::get(&store, SERVICE, SERVER),
        Ok(Some("t-2".to_owned()))
    );
}

#[test]
fn keeps_each_service_and_account_apart() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVICE, SERVER, "t-1").unwrap();
    keychain::set(&store, SERVICE, "http://100.64.0.2:4777", "t-2").unwrap();
    keychain::set(&store, "com.example.other", SERVER, "t-3").unwrap();
    assert_eq!(
        keychain::get(&store, SERVICE, SERVER),
        Ok(Some("t-1".to_owned()))
    );
    assert_eq!(
        keychain::get(&store, SERVICE, "http://100.64.0.2:4777"),
        Ok(Some("t-2".to_owned()))
    );
    assert_eq!(
        keychain::get(&store, "com.example.other", SERVER),
        Ok(Some("t-3".to_owned()))
    );
}

#[test]
fn delete_removes_the_secret_and_a_missing_one_is_not_an_error() {
    let store = MemoryStore::default();
    keychain::set(&store, SERVICE, SERVER, "t-1").unwrap();
    assert_eq!(keychain::delete(&store, SERVICE, SERVER), Ok(()));
    assert_eq!(keychain::get(&store, SERVICE, SERVER), Ok(None));
    assert_eq!(keychain::delete(&store, SERVICE, SERVER), Ok(()));
}

#[test]
fn a_failing_keychain_gives_the_fixed_texts() {
    let store = MemoryStore::failing();
    assert_eq!(keychain::get(&store, SERVICE, SERVER), Err(READ_FAILED));
    assert_eq!(
        keychain::set(&store, SERVICE, SERVER, "secret-token"),
        Err(WRITE_FAILED)
    );
    assert_eq!(
        keychain::delete(&store, SERVICE, SERVER),
        Err(DELETE_FAILED)
    );
    for text in [READ_FAILED, WRITE_FAILED, DELETE_FAILED] {
        assert!(!text.contains("secret-token"));
    }
}

#[test]
fn an_empty_service_or_account_is_refused() {
    let store = MemoryStore::default();
    for (service, account) in [("", SERVER), (SERVICE, "")] {
        assert_eq!(
            keychain::set(&store, service, account, "t-1"),
            Err(WRITE_FAILED)
        );
        assert_eq!(keychain::get(&store, service, account), Err(READ_FAILED));
        assert_eq!(
            keychain::delete(&store, service, account),
            Err(DELETE_FAILED)
        );
    }
    assert!(store.keys().is_empty());
}

#[test]
fn the_modules_real_exports_give_fixed_texts_without_the_secret() {
    let service = String::new();
    let account = String::new();
    let secret = "secret-token";
    let got = block_on(Keychain::get(service.clone(), account.clone()));
    let wrote = block_on(Keychain::set(
        service.clone(),
        account.clone(),
        secret.to_owned(),
    ));
    let removed = block_on(Keychain::delete(service, account));
    assert_eq!(got, Err(READ_FAILED.to_owned()));
    assert_eq!(wrote, Err(WRITE_FAILED.to_owned()));
    assert_eq!(removed, Err(DELETE_FAILED.to_owned()));
    for text in [
        got.as_ref().unwrap_err(),
        wrote.as_ref().unwrap_err(),
        removed.as_ref().unwrap_err(),
    ] {
        assert!(!text.contains(secret));
    }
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

/// The system's keychain through the module's real exports: write, read,
/// replace and remove an item, under a service of its own. Skipped, with a
/// line saying so, where there is no keychain; not built off macOS.
#[cfg(target_os = "macos")]
#[test]
fn round_trip_through_the_macos_keychain() {
    if !has_keychain() {
        eprintln!("skipped: this machine has no default keychain");
        return;
    }
    let service = "nsh.keychain.test";
    let account = format!("http://127.0.0.1:{}", std::process::id());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a Tokio runtime");
    assert_eq!(
        runtime.block_on(Keychain::get(service.to_owned(), account.clone())),
        Ok(None)
    );
    runtime
        .block_on(Keychain::set(
            service.to_owned(),
            account.clone(),
            "t-1".to_owned(),
        ))
        .unwrap();
    runtime
        .block_on(Keychain::set(
            service.to_owned(),
            account.clone(),
            "t-2".to_owned(),
        ))
        .unwrap();
    assert_eq!(
        runtime.block_on(Keychain::get(service.to_owned(), account.clone())),
        Ok(Some("t-2".to_owned()))
    );
    runtime
        .block_on(Keychain::delete(service.to_owned(), account.clone()))
        .unwrap();
    assert_eq!(
        runtime.block_on(Keychain::get(service.to_owned(), account.clone())),
        Ok(None)
    );
    runtime
        .block_on(Keychain::delete(service.to_owned(), account))
        .unwrap();
}
