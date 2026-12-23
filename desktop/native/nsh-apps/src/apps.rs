//! `NSWorkspace`'s register of apps, and `NSOpenPanel` limited to app bundles.

use std::path::Path;

/// Not macOS, or not on its main thread.
pub const UNAVAILABLE: &str = "apps cannot be chosen here";
/// What was chosen has no bundle identifier, so it cannot be opened by one.
pub const NOT_AN_APP: &str = "what was chosen is not an app";

/// An app: its bundle identifier and its name.
pub type App = (String, String);

/// What the panel says once it is closed.
pub type Done = Box<dyn FnOnce(Result<Option<App>, &'static str>)>;

/// The name the Finder shows, without the `.app` it keeps when it is set to show every extension.
pub fn app_name(shown: &str) -> &str {
    shown.strip_suffix(".app").unwrap_or(shown)
}

/// Those of `ids` an app of this Mac has, in the order given.
#[cfg(target_os = "macos")]
pub fn installed(ids: Vec<String>) -> Vec<String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::NSString;

    let workspace = NSWorkspace::sharedWorkspace();
    ids.into_iter()
        .filter(|id| {
            workspace
                .URLForApplicationWithBundleIdentifier(&NSString::from_str(id))
                .is_some()
        })
        .collect()
}

/// The app at `path`: its identifier, and its name as the Finder shows it, without `.app`.
#[cfg(target_os = "macos")]
pub fn app_at(path: &Path) -> Result<App, &'static str> {
    use objc2_foundation::{NSBundle, NSFileManager, NSString};

    let path = NSString::from_str(path.to_str().ok_or(NOT_AN_APP)?);
    let id = NSBundle::bundleWithPath(&path)
        .and_then(|bundle| bundle.bundleIdentifier())
        .ok_or(NOT_AN_APP)?
        .to_string();
    let shown = NSFileManager::defaultManager()
        .displayNameAtPath(&path)
        .to_string();
    Ok((id, app_name(&shown).to_string()))
}

/// Shows the panel, at /Applications. `done` is told once. Main thread.
#[cfg(target_os = "macos")]
pub fn choose(done: Done) {
    use std::cell::Cell;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponse, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSArray, NSString, NSURL};
    use objc2_uniform_type_identifiers::UTTypeApplicationBundle;

    let Some(main_thread) = MainThreadMarker::new() else {
        return done(Err(UNAVAILABLE));
    };
    let panel = NSOpenPanel::openPanel(main_thread);
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(false);
    panel.setAllowsMultipleSelection(false);
    // SAFETY: a constant of the system's framework, there from macOS 11 on.
    let apps = unsafe { UTTypeApplicationBundle };
    panel.setAllowedContentTypes(&NSArray::from_slice(&[apps]));
    panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(
        "/Applications",
    ))));
    let done = Cell::new(Some(done));
    let chosen = panel.clone();
    let handler = RcBlock::new(move |response: NSModalResponse| {
        let Some(done) = done.take() else { return };
        if response != NSModalResponseOK {
            return done(Ok(None));
        }
        let path = chosen.URL().and_then(|url| url.path());
        done(match path {
            Some(path) => app_at(Path::new(&path.to_string())).map(Some),
            None => Err(NOT_AN_APP),
        });
    });
    panel.beginWithCompletionHandler(&handler);
}

#[cfg(not(target_os = "macos"))]
pub fn installed(_ids: Vec<String>) -> Vec<String> {
    Vec::new()
}

#[cfg(not(target_os = "macos"))]
pub fn app_at(_path: &Path) -> Result<App, &'static str> {
    Err(UNAVAILABLE)
}

#[cfg(not(target_os = "macos"))]
pub fn choose(done: Done) {
    done(Err(UNAVAILABLE));
}
