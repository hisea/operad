//! The camera of operad's pairing page for Native Shell iOS apps. TSX asks
//! `Scanner.prepare()` for the camera, and puts the native
//! component `operad.qr-scanner` in the page's frame: its prop `active`
//! starts and stops the camera, its event `scan` gives `{ text }` of a QR
//! code, and its event `state` says `"ready"` or `"denied"`. What was read is
//! never logged.

pub mod access;
pub mod gate;
#[cfg(target_os = "ios")]
mod ios;

use nsh_core::prelude::*;

#[native_module("nsh-qr")]
fn native(registry: &mut Registry) {
    registry.module::<Scanner>();
}

/// The camera, before the page shows it.
#[module]
pub struct Scanner;

#[module]
impl Scanner {
    /// Gets the camera ready for the page: asks the person once when they were not asked yet. Resolves `"ready"` when
    /// the camera can show, `"denied"` when the person (or a profile) does not let the app use it, and
    /// `"unavailable"` when there is none (the simulator, a device without one) or the app does not say why it wants one.
    pub async fn prepare() -> String {
        #[cfg(target_os = "ios")]
        {
            ios::prepare().await.to_owned()
        }
        #[cfg(not(target_os = "ios"))]
        {
            access::Access::Unavailable.word().to_owned()
        }
    }
}

#[cfg(target_os = "ios")]
#[native_components(ios)]
fn components(components: &nsh_platform_ios::Components) {
    ios::register(components);
}
