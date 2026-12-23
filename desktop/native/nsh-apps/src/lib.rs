//! The apps of this Mac, for Native Shell apps. nsh opens a path with its
//! default app only: it cannot say whether an app is installed, and its file
//! picker gives no path, so no app can be told from what was picked. TSX
//! imports the module as `nsh-apps`; its TypeScript declarations are generated
//! from these signatures into `.nsh/types/nsh-apps.d.ts`.

pub mod apps;

use nsh_core::prelude::*;
use tokio::sync::oneshot;

/// What the module exports to TSX.
#[native_module("nsh-apps")]
fn native(registry: &mut Registry) {
    registry.module::<Apps>();
}

/// The apps of this Mac.
#[module]
pub struct Apps;

#[module]
impl Apps {
    /// Those of `ids` (bundle identifiers) that an app of this Mac has, in the
    /// order given. The system's own register answers: no folder is searched.
    pub async fn installed(ids: Vec<String>) -> Vec<String> {
        apps::installed(ids)
    }

    /// Shows the system's panel for choosing an app. The app chosen as its
    /// bundle identifier and its name, or an empty list when the person chose
    /// none. Rejects with a fixed text when it has no identifier, or where
    /// there is no such panel.
    pub async fn choose() -> Result<Vec<String>, String> {
        let (answer, told) = oneshot::channel();
        run_on_main_thread(move || {
            apps::choose(Box::new(move |result| {
                let _ = answer.send(result);
            }));
        })
        .await
        .map_err(|_| String::from(apps::UNAVAILABLE))?;
        let chosen = told.await.unwrap_or(Err(apps::UNAVAILABLE))?;
        Ok(chosen.map(|(id, name)| vec![id, name]).unwrap_or_default())
    }
}
