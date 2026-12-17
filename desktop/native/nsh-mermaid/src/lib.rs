//! Mermaid diagrams as SVG for Native Shell apps. TSX imports the module as
//! `nsh-mermaid`; its TypeScript declarations are generated from these
//! signatures into `.nsh/types/nsh-mermaid.d.ts`.

pub mod mermaid;

use nsh_core::prelude::*;

/// What the module exports to TSX.
#[native_module("nsh-mermaid")]
fn native(registry: &mut Registry) {
    registry.module::<Mermaid>();
}

/// Mermaid diagrams drawn as SVG that Native Shell's `Image` draws.
#[module]
pub struct Mermaid;

#[module]
impl Mermaid {
    /// The SVG of the mermaid `source`. Rejects with a short fixed text when
    /// the source is too long, cannot be drawn, takes too long or gives too
    /// large a picture.
    pub async fn render(source: String) -> Result<String, String> {
        blocking(move || mermaid::render(&source))
            .await
            .unwrap_or(Err(mermaid::NOT_DRAWN))
            .map_err(String::from)
    }
}
