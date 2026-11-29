//! Mermaid diagram rendering, with a source fallback.
//!
//! A diagram is a fenced code block whose language is `mermaid`. Rendering it
//! turns the fence body into an SVG, which the shared [`crate::diagram::svg`] channel
//! rasterizes.
//!
//! Rendering is best-effort by design: a diagram that fails to parse or draw
//! must never block editing, so the caller keeps showing the source. That is why
//! the entry point returns `Option` rather than an error to translate.

use gpui_kit::{ImageSource, SvgSize};

use crate::diagram::svg::SvgImageChannel;

/// The language tag that marks a fenced block as a diagram.
pub const MERMAID_LANGUAGE: &str = "mermaid";

/// Whether a fenced code block's language names a Mermaid diagram.
///
/// Mermaid is also written as `mermaid` with surrounding whitespace in some
/// documents, so the comparison trims and ignores case.
pub fn is_mermaid_fence(language: Option<&str>) -> bool {
    language.is_some_and(|value| value.trim().eq_ignore_ascii_case(MERMAID_LANGUAGE))
}

/// Draws `source` as a Mermaid diagram, returning `None` when it cannot.
///
/// Rendering is best-effort by design: a diagram that fails to parse or draw
/// must never block editing, so the caller keeps showing the source. `None` is
/// therefore a legitimate result rather than an error to catch.
pub fn render_diagram(
    channel: &SvgImageChannel,
    source: &str,
    size: impl Into<SvgSize>,
) -> Option<ImageSource> {
    let svg = mermaid_rs_renderer::render(source).ok()?;
    channel.image(&svg, size).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_mermaid_fence_is_recognized_case_and_space_insensitively() {
        assert!(is_mermaid_fence(Some("mermaid")));
        assert!(is_mermaid_fence(Some(" Mermaid ")));
        assert!(!is_mermaid_fence(Some("rust")));
        assert!(!is_mermaid_fence(None));
    }

    #[test]
    fn a_flowchart_renders_to_an_image() {
        let channel = SvgImageChannel::new(Arc::new(()));
        let diagram = render_diagram(&channel, "flowchart LR\nA-->B\n", SvgSize::ScaleFactor(1.0));
        assert!(diagram.is_some(), "a simple flowchart should render");
    }

    #[test]
    fn malformed_mermaid_does_not_render() {
        let channel = SvgImageChannel::new(Arc::new(()));
        assert!(
            render_diagram(&channel, "this is not a diagram", SvgSize::ScaleFactor(1.0)).is_none(),
            "garbage must keep the source visible instead of drawing"
        );
    }
}
