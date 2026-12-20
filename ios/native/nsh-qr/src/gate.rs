//! What of the camera's reads is handed on. The camera sees the same code in
//! every frame: the gate passes a code once, and again only after a pause or
//! when another code is shown. Pure and clocked by the caller, so a test needs
//! no wait.

/// The text of a code the camera read. It is the person's token in a pairing
/// code: it never prints, and nothing here logs it.
#[derive(Clone, PartialEq, Eq)]
pub struct Read(String);

impl Read {
    /// A code of at most [`MAX_BYTES`] bytes; a longer one is no pairing code.
    pub fn new(text: &str) -> Option<Self> {
        if text.is_empty() || text.len() > MAX_BYTES {
            return None;
        }
        Some(Self(text.to_owned()))
    }

    /// The text, to give to the app and nowhere else.
    pub fn text(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Read {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Read(<redacted>)")
    }
}

/// The most bytes of a code that are handed on: a pairing code is a few hundred.
pub const MAX_BYTES: usize = 4096;

/// How long the same code stays quiet after it was handed on (milliseconds).
pub const QUIET_MS: u64 = 2_000;

/// Hands a code on once, then waits.
#[derive(Debug, Default)]
pub struct Gate {
    last: Option<(Read, u64)>,
}

impl Gate {
    pub fn new() -> Self {
        Self::default()
    }

    /// The code to hand on for a read at `now_ms`, or nothing when it is the code handed on a moment ago.
    pub fn pass(&mut self, text: &str, now_ms: u64) -> Option<Read> {
        let read = Read::new(text)?;
        if let Some((last, at)) = &self.last
            && *last == read
            && now_ms.saturating_sub(*at) < QUIET_MS
        {
            return None;
        }
        self.last = Some((read.clone(), now_ms));
        Some(read)
    }

    /// The camera stopped: the next code is new.
    pub fn reset(&mut self) {
        self.last = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_code_in_every_frame_is_handed_on_once() {
        let mut gate = Gate::new();
        assert!(gate.pass("operad://pair?url=a&token=b", 0).is_some());
        assert!(gate.pass("operad://pair?url=a&token=b", 33).is_none());
        assert!(gate.pass("operad://pair?url=a&token=b", 1_999).is_none());
    }

    #[test]
    fn the_same_code_after_a_pause_is_handed_on_again() {
        let mut gate = Gate::new();
        assert!(gate.pass("a", 0).is_some());
        assert!(gate.pass("a", QUIET_MS).is_some());
    }

    #[test]
    fn another_code_is_handed_on_at_once() {
        let mut gate = Gate::new();
        assert!(gate.pass("a", 0).is_some());
        assert!(gate.pass("b", 1).is_some());
        assert!(gate.pass("a", 2).is_some());
    }

    #[test]
    fn a_stopped_camera_starts_with_a_new_code() {
        let mut gate = Gate::new();
        assert!(gate.pass("a", 0).is_some());
        gate.reset();
        assert!(gate.pass("a", 1).is_some());
    }

    #[test]
    fn an_empty_or_a_huge_text_is_no_code() {
        let mut gate = Gate::new();
        assert!(gate.pass("", 0).is_none());
        assert!(gate.pass(&"x".repeat(MAX_BYTES + 1), 0).is_none());
        assert!(gate.pass(&"x".repeat(MAX_BYTES), 0).is_some());
    }

    #[test]
    fn what_was_read_never_prints() {
        let read = Read::new("operad://pair?url=http%3A%2F%2Fa&token=secret-token").unwrap();
        assert!(!format!("{read:?}").contains("secret-token"));
        assert!(!format!("{read:#?}").contains("secret-token"));
        let mut gate = Gate::new();
        gate.pass("secret-token", 0);
        assert!(!format!("{gate:?}").contains("secret-token"));
    }
}
