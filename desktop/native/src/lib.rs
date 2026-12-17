//! The desktop app's own Native Shell module: what nsh lacks. TSX imports it
//! as `operad-desktop-native`; its TypeScript declarations are generated from
//! these signatures into `.nsh/types/operad-desktop-native.d.ts`.

pub mod keychain;
pub mod mermaid;

use nsh_core::prelude::*;

/// What the module exports to TSX.
#[native_module("operad-desktop-native")]
fn native(registry: &mut Registry) {
    registry.module::<Keychain>().module::<Mermaid>();
}

/// The token of each server, kept in the system's keychain (the macOS
/// Keychain, the Windows Credential Manager) under the service
/// `io.operad.desktop` and the server's address, as the earlier app kept it.
#[module]
pub struct Keychain;

#[module]
impl Keychain {
    /// The token kept for `server`, or null when there is none. Rejects with a
    /// fixed text when the keychain cannot be read.
    pub async fn get(server: String) -> Result<Option<String>, String> {
        blocking(move || keychain::get(&keychain::SystemKeychain, &server))
            .await
            .unwrap_or(Err(keychain::READ_FAILED))
            .map_err(String::from)
    }

    /// Keeps `token` for `server`, replacing the one kept before. Rejects with
    /// a fixed text when the keychain cannot be written.
    pub async fn set(server: String, token: String) -> Result<(), String> {
        blocking(move || keychain::set(&keychain::SystemKeychain, &server, &token))
            .await
            .unwrap_or(Err(keychain::WRITE_FAILED))
            .map_err(String::from)
    }

    /// Removes the token kept for `server`; nothing kept is not an error.
    /// Rejects with a fixed text when the keychain cannot be written.
    pub async fn delete(server: String) -> Result<(), String> {
        blocking(move || keychain::delete(&keychain::SystemKeychain, &server))
            .await
            .unwrap_or(Err(keychain::DELETE_FAILED))
            .map_err(String::from)
    }
}

/// Mermaid diagrams drawn as SVG that Native Shell's `Image` draws.
#[module]
pub struct Mermaid;

#[module]
impl Mermaid {
    /// The SVG of the mermaid `source`. Rejects with a short fixed text when
    /// the source is too long, cannot be drawn, takes too long or gives too
    /// large a picture.
    pub async fn render(source: String) -> Result<String, String> {
        blocking(move || mermaid::render(&source))
            .await
            .unwrap_or(Err(mermaid::NOT_DRAWN))
            .map_err(String::from)
    }
}
