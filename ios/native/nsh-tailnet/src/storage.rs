//! The node's state directory under the app's persistent data directory.
//!
//! On iOS, marks the directory excluded from iCloud/iTunes backup and protects
//! the directory and existing files with
//! `NSFileProtectionCompleteUntilFirstUserAuthentication` so node keys are
//! never backed up to another device and stay encrypted until first unlock.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Folder name inside the app's data directory (matches Swift's `TailnetStateDirectory.name`).
pub const STATE_DIR_NAME: &str = "tailscale";

/// Resolves `<base>/tailscale` from the engine's `data_dir` or a temp fallback.
pub fn resolve_state_dir(data_dir: Option<PathBuf>) -> PathBuf {
    let base = data_dir.unwrap_or_else(|| std::env::temp_dir().join("nsh-tailnet"));
    base.join(STATE_DIR_NAME)
}

/// Creates the state directory with `0700` permissions and applies iOS backup
/// exclusion and first-unlock data protection.
pub fn prepare_state_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(target_os = "ios")]
    {
        ios_protect_and_exclude(dir)?;
    }
    Ok(())
}

/// Removes the state directory and all files in it; missing directory is not an error.
pub fn remove_state_dir(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

#[cfg(target_os = "ios")]
fn ios_protect_and_exclude(dir: &Path) -> io::Result<()> {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{
        NSDictionary, NSFileManager, NSFileProtectionCompleteUntilFirstUserAuthentication,
        NSFileProtectionKey, NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey,
    };

    fn protect_path(path: &Path) -> io::Result<()> {
        let Some(path_str) = path.to_str() else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "state path is not valid UTF-8",
            ));
        };
        let fm = NSFileManager::defaultManager();
        let ns_path = NSString::from_str(path_str);
        // SAFETY: NSFileProtectionKey and NSFileProtectionCompleteUntilFirstUserAuthentication
        // are constant Foundation strings, valid for setAttributes:ofItemAtPath:error:.
        unsafe {
            let key = NSFileProtectionKey;
            let value: &AnyObject =
                &*(NSFileProtectionCompleteUntilFirstUserAuthentication as *const NSString
                    as *const AnyObject);
            let attrs = NSDictionary::from_slices(&[key], &[value]);
            fm.setAttributes_ofItemAtPath_error(&attrs, &ns_path)
                .map_err(|err| io::Error::other(err.localizedDescription().to_string()))?;
        }
        Ok(())
    }

    fn protect_recursive(path: &Path) -> io::Result<()> {
        protect_path(path)?;
        if path.is_dir() {
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                protect_recursive(&entry.path())?;
            }
        }
        Ok(())
    }

    protect_recursive(dir)?;

    let Some(dir_str) = dir.to_str() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "state directory path is not valid UTF-8",
        ));
    };
    let ns_path = NSString::from_str(dir_str);
    let url = NSURL::fileURLWithPath_isDirectory(&ns_path, true);
    let yes = NSNumber::new_bool(true);
    // SAFETY: NSURLIsExcludedFromBackupKey accepts an NSNumber boolean.
    unsafe {
        let key = NSURLIsExcludedFromBackupKey;
        url.setResourceValue_forKey_error(Some(&yes), key)
            .map_err(|err| io::Error::other(err.localizedDescription().to_string()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_under_the_nsh_tailnet_fallback_and_cleans_up() {
        assert_eq!(
            resolve_state_dir(None),
            std::env::temp_dir().join("nsh-tailnet").join("tailscale")
        );
    }

    #[test]
    fn resolves_under_data_dir_and_cleans_up() {
        let base = std::env::temp_dir().join(format!("nsh-tailnet-test-{}", std::process::id()));
        let dir = resolve_state_dir(Some(base.clone()));
        assert_eq!(dir, base.join("tailscale"));

        prepare_state_dir(&dir).expect("create state dir");
        assert!(dir.is_dir());
        fs::write(dir.join("tailscaled.state"), b"{}").expect("write dummy state");

        remove_state_dir(&dir).expect("remove state dir");
        assert!(!dir.exists());
        // Removing a missing dir is a no-op.
        remove_state_dir(&dir).expect("idempotent remove");

        let _ = fs::remove_dir_all(&base);
    }
}
