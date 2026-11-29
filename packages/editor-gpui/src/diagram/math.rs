//! Math formula rendering, with a source fallback.
//!
//! A formula is a fenced block tagged `math`, or inline text between `$`
//! delimiters. Rendering turns the LaTeX source into an SVG, which the shared
//! [`crate::diagram::svg`] channel rasterizes.
//!
//! Like diagrams, formulas are best-effort: a formula that fails to parse must
//! never block editing, so the caller shows the source instead.
//!
//! The font is the embedded STIX Two Math face. Loading it is not free — it
//! parses an OpenType MATH table — so a long-lived [`MathRenderer`] keeps it
//! across renders rather than reloading per formula.

use std::sync::Arc;

use gpui_kit::{AssetSource, ImageSource, SvgSize};
use latex_rust::MathFont;
use latex_rust::render::svg::{SvgOptions, latex_to_svg};

use crate::diagram::svg::SvgImageChannel;

/// The language tag that marks a fenced block as a formula.
pub const MATH_LANGUAGE: &str = "math";

/// Whether a fenced code block's language names a formula.
pub fn is_math_fence(language: Option<&str>) -> bool {
    language.is_some_and(|value| value.trim().eq_ignore_ascii_case(MATH_LANGUAGE))
}

/// Renders LaTeX formulas through one shared font and SVG channel.
pub struct MathRenderer {
    font: Result<MathFont, String>,
    channel: SvgImageChannel,
}

impl MathRenderer {
    /// Creates a renderer with the embedded STIX Two Math face.
    ///
    /// A font failure is recorded rather than raised: the renderer still
    /// exists so every formula reports its own fallback, instead of the whole
    /// document failing to open.
    pub fn new(asset_source: Arc<dyn AssetSource>) -> Self {
        let font = MathFont::stix_two_math().map_err(|error| error.to_string());
        Self {
            font,
            channel: SvgImageChannel::new(asset_source),
        }
    }

    /// Draws `latex`, returning `None` when it cannot be drawn.
    ///
    /// `None` is a legitimate outcome, not an error the caller must translate:
    /// the caller keeps the fence visible, which is the degradation the product
    /// asks for.
    ///
    /// `display` selects display style, which centers and enlarges the formula;
    /// inline formulas pass `false`.
    pub fn render(
        &self,
        latex: &str,
        display: bool,
        size: impl Into<SvgSize>,
    ) -> Option<ImageSource> {
        let font = self.font.as_ref().ok()?;
        let options = SvgOptions {
            display,
            ..SvgOptions::default()
        };
        let svg = latex_to_svg(latex, font, &options).ok()?;
        self.channel.image(&svg, size).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_math_fence_is_recognized_case_and_space_insensitively() {
        assert!(is_math_fence(Some("math")));
        assert!(is_math_fence(Some(" Math ")));
        assert!(!is_math_fence(Some("latex")));
        assert!(!is_math_fence(None));
    }

    #[test]
    fn a_simple_formula_renders_to_an_image() {
        let renderer = MathRenderer::new(Arc::new(()));
        assert!(
            renderer
                .render(r"\frac{a}{b}", false, SvgSize::ScaleFactor(1.0))
                .is_some(),
            "a fraction should render"
        );
    }

    #[test]
    fn an_unsupported_construct_does_not_render() {
        let renderer = MathRenderer::new(Arc::new(()));
        assert!(
            renderer
                .render(r"\thisIsNotACommand{x}", false, SvgSize::ScaleFactor(1.0))
                .is_none(),
            "an unknown command must keep the source visible instead of drawing"
        );
    }
}
