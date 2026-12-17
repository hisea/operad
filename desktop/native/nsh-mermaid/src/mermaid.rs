//! Mermaid source to SVG with merman in its resvg-safe mode: no
//! `<foreignObject>`, no animation, no web fonts, so resvg draws it. Bad input
//! gives a short fixed text, never a crash, and the input, the time, the
//! output and the drawings in flight are bounded.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

/// The error texts.
pub const TOO_LONG: &str = "the diagram is too long to draw";
pub const NOT_DRAWN: &str = "the diagram could not be drawn";
pub const TOO_SLOW: &str = "the diagram took too long to draw";
pub const TOO_LARGE: &str = "the diagram is too large to draw";

/// The bounds of one drawing.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The longest source, in bytes.
    pub source_bytes: usize,
    /// The largest SVG, in bytes: Native Shell draws a document of up to 16 MiB.
    pub svg_bytes: usize,
    /// How long a drawing may take.
    pub time: Duration,
}

/// The bounds the app uses.
pub const LIMITS: Limits = Limits {
    source_bytes: 64 * 1024,
    svg_bytes: 16 * 1024 * 1024,
    time: Duration::from_secs(5),
};

/// The most drawings that may run at once. A drawing that timed out keeps its
/// place until its thread finishes, so a new drawing past the cap is refused
/// with [`TOO_SLOW`].
pub const MAX_IN_FLIGHT: usize = 4;

static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// A place among the drawings in flight, freed when the drawing's thread ends.
struct Slot;

impl Slot {
    fn acquire() -> Option<Slot> {
        let mut current = IN_FLIGHT.load(Ordering::Acquire);
        loop {
            if current >= MAX_IN_FLIGHT {
                return None;
            }
            match IN_FLIGHT.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Slot),
                Err(actual) => current = actual,
            }
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        IN_FLIGHT.fetch_sub(1, Ordering::Release);
    }
}

/// The SVG of `source`, within [`LIMITS`].
pub fn render(source: &str) -> Result<String, &'static str> {
    render_with(source, &LIMITS, draw)
}

/// merman's resvg-safe SVG of `source`, or `None` when it cannot draw it.
pub fn draw(source: String) -> Option<String> {
    let renderer = merman::Renderer::builder()
        .with_svg_pipeline(merman::svg::SvgPipeline::resvg_safe())
        .build()
        .ok()?;
    let output = renderer.render_svg(&source).ok()?;
    Some(output.svg().to_string())
}

/// The SVG `draw` makes of `source`, within `limits`. `draw` runs on a thread
/// of its own, so a panic in it is a [`NOT_DRAWN`] and not a crash; when it
/// takes longer than `limits.time` the answer is [`TOO_SLOW`] and the thread
/// is left to finish on its own, its result dropped. The thread keeps its
/// place among the [`MAX_IN_FLIGHT`] drawings until it ends; past the cap a
/// new drawing is [`TOO_SLOW`] at once.
pub fn render_with<F>(source: &str, limits: &Limits, draw: F) -> Result<String, &'static str>
where
    F: FnOnce(String) -> Option<String> + Send + 'static,
{
    if source.len() > limits.source_bytes {
        return Err(TOO_LONG);
    }
    if source.trim().is_empty() {
        return Err(NOT_DRAWN);
    }
    let Some(slot) = Slot::acquire() else {
        return Err(TOO_SLOW);
    };
    let (sender, receiver) = mpsc::sync_channel(1);
    let owned = source.to_owned();
    thread::Builder::new()
        .name("mermaid".into())
        .spawn(move || {
            let result = draw(owned);
            drop(slot);
            // The receiver is gone when the drawing took too long.
            let _ = sender.send(result);
        })
        .map_err(|_| NOT_DRAWN)?;
    match receiver.recv_timeout(limits.time) {
        Ok(Some(svg)) if svg.len() <= limits.svg_bytes => Ok(svg),
        Ok(Some(_)) => Err(TOO_LARGE),
        Ok(None) | Err(RecvTimeoutError::Disconnected) => Err(NOT_DRAWN),
        Err(RecvTimeoutError::Timeout) => Err(TOO_SLOW),
    }
}
