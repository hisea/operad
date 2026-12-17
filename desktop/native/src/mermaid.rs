//! Mermaid source to SVG with merman in its resvg-safe mode: no
//! `<foreignObject>`, no animation, no web fonts, so Native Shell's resvg
//! draws it (the choice of `desktop/research/mermaid/`). Bad input gives a
//! short fixed text, never a crash, and the input, the time and the output
//! are bounded.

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

/// The stack of the thread that draws: deeply nested input recurses deep, and
/// a stack overflow would end the app, not only the drawing.
const DRAW_STACK_BYTES: usize = 256 * 1024 * 1024;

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
/// is left to finish on its own, its result dropped.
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
    let (sender, receiver) = mpsc::sync_channel(1);
    let owned = source.to_owned();
    thread::Builder::new()
        .name("mermaid".into())
        .stack_size(DRAW_STACK_BYTES)
        .spawn(move || {
            // The receiver is gone when the drawing took too long.
            let _ = sender.send(draw(owned));
        })
        .map_err(|_| NOT_DRAWN)?;
    match receiver.recv_timeout(limits.time) {
        Ok(Some(svg)) if svg.len() <= limits.svg_bytes => Ok(svg),
        Ok(Some(_)) => Err(TOO_LARGE),
        Ok(None) | Err(RecvTimeoutError::Disconnected) => Err(NOT_DRAWN),
        Err(RecvTimeoutError::Timeout) => Err(TOO_SLOW),
    }
}
