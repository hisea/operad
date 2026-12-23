//! The system's shared cookie storage, which every `NSURLSession` with a default configuration uses, nsh's own
//! among them.

/// Not macOS.
pub const UNAVAILABLE: &str = "cookies cannot be refused here";

/// From now on no cookie a server sets is kept, so none is sent back.
#[cfg(target_os = "macos")]
pub fn refuse() -> Result<(), &'static str> {
    refuse_in(&objc2_foundation::NSHTTPCookieStorage::sharedHTTPCookieStorage());
    Ok(())
}

#[cfg(target_os = "macos")]
fn refuse_in(storage: &objc2_foundation::NSHTTPCookieStorage) {
    storage.setCookieAcceptPolicy(objc2_foundation::NSHTTPCookieAcceptPolicy::Never);
}

#[cfg(not(target_os = "macos"))]
pub fn refuse() -> Result<(), &'static str> {
    Err(UNAVAILABLE)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2_foundation::{NSHTTPCookieAcceptPolicy, NSURLSessionConfiguration};

    use super::*;

    #[test]
    fn a_storage_that_refuses_cookies_accepts_none() {
        // A storage in memory: the test changes nothing of the machine's.
        let storage = NSURLSessionConfiguration::ephemeralSessionConfiguration()
            .HTTPCookieStorage()
            .expect("an ephemeral session has a cookie storage");
        assert_ne!(storage.cookieAcceptPolicy(), NSHTTPCookieAcceptPolicy::Never);
        refuse_in(&storage);
        assert_eq!(storage.cookieAcceptPolicy(), NSHTTPCookieAcceptPolicy::Never);
    }
}
