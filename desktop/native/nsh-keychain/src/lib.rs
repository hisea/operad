//! The system keychain for Native Shell apps: a secret by the caller's
//! service and account. TSX imports the module as `nsh-keychain`; its
//! TypeScript declarations are generated from these signatures into
//! `.nsh/types/nsh-keychain.d.ts`.

pub mod keychain;

use nsh_core::prelude::*;

/// What the module exports to TSX.
#[native_module("nsh-keychain")]
fn native(registry: &mut Registry) {
    registry.module::<Keychain>();
}

/// Secrets kept in the system's keychain (the macOS Keychain, the iOS keychain,
/// the Windows Credential Manager) under a service and an account the caller
/// chooses.
#[module]
pub struct Keychain;

#[module]
impl Keychain {
    /// The secret kept for `service` and `account`, or null when there is
    /// none. Rejects with a fixed text when the keychain cannot be read.
    pub async fn get(service: String, account: String) -> Result<Option<String>, String> {
        blocking(move || keychain::get(&keychain::SystemKeychain, &service, &account))
            .await
            .unwrap_or(Err(keychain::READ_FAILED))
            .map_err(String::from)
    }

    /// Keeps `secret` for `service` and `account`, replacing the one kept
    /// before. Rejects with a fixed text when the keychain cannot be written.
    pub async fn set(service: String, account: String, secret: String) -> Result<(), String> {
        blocking(move || keychain::set(&keychain::SystemKeychain, &service, &account, &secret))
            .await
            .unwrap_or(Err(keychain::WRITE_FAILED))
            .map_err(String::from)
    }

    /// Removes the secret kept for `service` and `account`; nothing kept is
    /// not an error. Rejects with a fixed text when the keychain cannot be
    /// written.
    pub async fn delete(service: String, account: String) -> Result<(), String> {
        blocking(move || keychain::delete(&keychain::SystemKeychain, &service, &account))
            .await
            .unwrap_or(Err(keychain::DELETE_FAILED))
            .map_err(String::from)
    }
}
