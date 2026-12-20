//! Whether the camera can show, from what the system says. Pure: the system's
//! answers are numbers and flags the caller reads, so a test needs no camera.

/// `AVAuthorizationStatus`.
pub const NOT_DETERMINED: isize = 0;
pub const RESTRICTED: isize = 1;
pub const DENIED: isize = 2;
pub const AUTHORIZED: isize = 3;

/// What the page can do with the camera.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Allowed: the camera can start.
    Ready,
    /// The person was not asked yet: asking starts the camera when they allow it.
    Ask,
    /// The person (or a profile) does not let the app use the camera.
    Denied,
    /// No camera to use here (a simulator, a device without one), or the app cannot say why it wants one.
    Unavailable,
}

/// The camera's access: `described` is whether the app's Info.plist says why it wants the camera (without it the
/// system ends the app that asks), `has_camera` whether a video device is there, `status` the authorization.
pub fn access(described: bool, has_camera: bool, status: isize) -> Access {
    if !described || !has_camera {
        return Access::Unavailable;
    }
    match status {
        AUTHORIZED => Access::Ready,
        NOT_DETERMINED => Access::Ask,
        _ => Access::Denied,
    }
}

impl Access {
    /// The word `Scanner.prepare()` resolves with.
    pub fn word(self) -> &'static str {
        match self {
            Access::Ready | Access::Ask => "ready",
            Access::Denied => "denied",
            Access::Unavailable => "unavailable",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_description_there_is_no_camera_to_ask_for() {
        assert_eq!(access(false, true, AUTHORIZED), Access::Unavailable);
    }

    #[test]
    fn without_a_camera_there_is_none() {
        assert_eq!(access(true, false, AUTHORIZED), Access::Unavailable);
        assert_eq!(access(true, false, NOT_DETERMINED), Access::Unavailable);
    }

    #[test]
    fn the_permission_decides_when_there_is_a_camera() {
        assert_eq!(access(true, true, AUTHORIZED), Access::Ready);
        assert_eq!(access(true, true, NOT_DETERMINED), Access::Ask);
        assert_eq!(access(true, true, DENIED), Access::Denied);
        assert_eq!(access(true, true, RESTRICTED), Access::Denied);
        assert_eq!(access(true, true, 99), Access::Denied);
    }

    #[test]
    fn the_words_the_page_reads() {
        assert_eq!(Access::Ready.word(), "ready");
        assert_eq!(Access::Ask.word(), "ready");
        assert_eq!(Access::Denied.word(), "denied");
        assert_eq!(Access::Unavailable.word(), "unavailable");
    }
}
