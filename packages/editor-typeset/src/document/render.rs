//! Turning the projected tree into elements.

use std::collections::HashMap;
use std::ops::Range;

use gpui_kit::base::text::editor_host::{BlockNode, FlowPosition, RenderContext};
use gpui_kit::{App, IntoElement, Pixels, SharedString, Window, div, prelude::*};

use super::TypesetDocument;
use crate::Decorations;

impl TypesetDocument {
    /// Renders the document's blocks without collecting geometry.
    ///
    /// Use this when the caller owns the geometry collection — for example a
    /// host element that collects during its own prepaint. Collection scopes
    /// are isolated, so wrapping a call that already collects yields nothing.
    pub fn render_blocks(
        &self,
        body_font_size: Pixels,
        context: RenderContext,
        window: &mut Window,
        cx: &mut App,
    ) -> impl IntoElement {
        let context = context.with_body_font_size(body_font_size);
        let count = self.blocks.len();
        let references: Vec<&BlockNode> = self.blocks.iter().collect();
        div().flex().flex_col().children(
            self.blocks
                .iter()
                .enumerate()
                .map(|(index, block)| {
                    let flow = FlowPosition::at(&references, index, index + 1 == count);
                    block
                        .render_with_id(
                            SharedString::from(format!("block-{index}")),
                            flow,
                            &context,
                            window,
                            cx,
                        )
                        .into_any_element()
                })
                .collect::<Vec<_>>(),
        )
    }

    /// Splits document-wide source ranges into per-leaf decorations.
    ///
    /// Each leaf gets the part of each range that falls inside its span, rebased
    /// to leaf-local bytes. Ranges are pushed in the order given, so a caller that
    /// wants one to sit on top passes it last.
    pub fn decorations_for(&self, ranges: &[(Range<usize>, gpui_kit::Hsla)]) -> Decorations {
        let mut decorations: Decorations = HashMap::new();
        for (range, color) in ranges {
            if range.start >= range.end {
                continue;
            }
            for leaf in &self.spans {
                let Some(span) = leaf.span.as_ref() else {
                    continue;
                };
                let start = range.start.max(span.start);
                let end = range.end.min(span.end);
                if start >= end {
                    continue;
                }
                decorations.entry(leaf.key).or_default().push((
                    self.rendered_offset(leaf.key, start).unwrap_or(0)
                        ..self.rendered_offset(leaf.key, end).unwrap_or(0),
                    *color,
                ));
            }
        }
        decorations
    }

    /// Splits a document-wide selection into per-leaf decorations.
    ///
    /// An empty selection paints nothing, which is why a bare caret needs no
    /// decoration of its own.
    pub fn selection_decorations(
        &self,
        selection: Option<Range<usize>>,
        color: gpui_kit::Hsla,
    ) -> Decorations {
        match selection {
            Some(selection) if selection.start < selection.end => {
                self.decorations_for(&[(selection, color)])
            }
            _ => HashMap::new(),
        }
    }

    /// Highlights search matches: every match quietly, the one in front strongly.
    ///
    /// The current match is pushed last so it paints over the quieter wash where
    /// the two overlap.
    pub fn find_decorations(
        &self,
        matches: &[Range<usize>],
        current: Option<&Range<usize>>,
        quiet: gpui_kit::Hsla,
        loud: gpui_kit::Hsla,
    ) -> Decorations {
        let mut ranges: Vec<(Range<usize>, gpui_kit::Hsla)> =
            matches.iter().map(|range| (range.clone(), quiet)).collect();
        if let Some(current) = current {
            ranges.push((current.clone(), loud));
        }
        self.decorations_for(&ranges)
    }
}
