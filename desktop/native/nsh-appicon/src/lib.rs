//! The running app itself, for Native Shell apps on macOS: its icon, which nsh
//! sets once from `nsh.json` and has no call to change, and where its bundle's
//! Resources are, which nsh does not tell. TSX imports the module as
//! `nsh-appicon`; its TypeScript declarations are generated from these
//! signatures into `.nsh/types/nsh-appicon.d.ts`.

pub mod bundle;
pub mod icon;

use nsh_core::prelude::*;

/// What the module exports to TSX.
#[native_module("nsh-appicon")]
fn native(registry: &mut Registry) {
    registry.module::<AppIcon>();
    registry.module::<AppBundle>();
}

/// The bundle the app runs from.
#[module]
pub struct AppBundle;

#[module]
impl AppBundle {
    /// The `Contents/Resources` folder of the app's bundle, or an empty text
    /// when the app does not run from one (`nsh run`).
    pub async fn resources() -> String {
        std::env::current_exe()
            .ok()
            .and_then(|program| bundle::resources_of(&program))
            .and_then(|folder| folder.to_str().map(String::from))
            .unwrap_or_default()
    }
}

/// The icon the Dock and the app switcher show while the app runs.
#[module]
pub struct AppIcon;

#[module]
impl AppIcon {
    /// Shows `image` (the bytes of a PNG) as the app's icon until the app
    /// quits. Rejects with a fixed text when it is not an image, or where the
    /// system has no such icon; the icon shown stays then.
    pub async fn set(image: Vec<u8>) -> Result<(), String> {
        run_on_main_thread(move || icon::set(&image))
            .await
            .unwrap_or(Err(icon::UNAVAILABLE))
            .map_err(String::from)
    }
}
