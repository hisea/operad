//! The running app's icon for Native Shell apps on macOS. nsh sets it once,
//! from `nsh.json`, and has no call that changes it. TSX imports the module as
//! `nsh-appicon`; its TypeScript declarations are generated from these
//! signatures into `.nsh/types/nsh-appicon.d.ts`.

pub mod icon;

use nsh_core::prelude::*;

/// What the module exports to TSX.
#[native_module("nsh-appicon")]
fn native(registry: &mut Registry) {
    registry.module::<AppIcon>();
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
