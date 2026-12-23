//! The app's icon and the running app itself, for Native Shell apps. nsh sets
//! the icon once, from `nsh.json`, and has no call that changes it: on macOS the
//! running app is given a picture, on iOS the system is asked for one of the
//! app's alternate icons. nsh does not tell where the bundle's Resources are
//! either. TSX imports the module as `nsh-appicon`; its TypeScript declarations
//! are generated from these signatures into `.nsh/types/nsh-appicon.d.ts`.

pub mod alternate;
pub mod bundle;
pub mod cookies;
pub mod icon;

use nsh_core::prelude::*;
use tokio::sync::oneshot;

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

    /// macOS: from now on the app keeps no cookie a server sets on the
    /// system's shared HTTP session, which nsh's updater asks with, so none is
    /// sent back. Rejects with a fixed text elsewhere.
    pub async fn refuse_cookies() -> Result<(), String> {
        cookies::refuse().map_err(String::from)
    }
}

/// The app's icon: the Dock's and the app switcher's on macOS, the home screen's on iOS.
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

    /// iOS: the name of the alternate icon the system shows, `null` for the
    /// app's own. Rejects with a fixed text elsewhere.
    pub async fn chosen() -> Result<Option<String>, String> {
        run_on_main_thread(alternate::chosen)
            .await
            .unwrap_or(Err(alternate::UNAVAILABLE))
            .map_err(String::from)
    }

    /// iOS: makes the alternate icon `name` the app's, `null` its own. Resolves
    /// when the system has changed it; rejects with a fixed text when the system
    /// refuses, and the icon shown stays then. iOS tells the person itself.
    pub async fn choose(name: Option<String>) -> Result<(), String> {
        let (answer, told) = oneshot::channel();
        run_on_main_thread(move || {
            alternate::choose(
                name.as_deref(),
                Box::new(move |result| {
                    let _ = answer.send(result);
                }),
            );
        })
        .await
        .map_err(|_| String::from(alternate::UNAVAILABLE))?;
        told.await
            .unwrap_or(Err(alternate::UNAVAILABLE))
            .map_err(String::from)
    }
}
