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

    /// Renders the document, painting `selection` behind the selected text.
    ///
    /// `selection` is a document-wide byte range. It is split per leaf here
    /// because the decoration API works in leaf-local bytes; a caller that had
    /// to do that itself would need the same span bookkeeping the caret does.
    /// Builds the element and the decorations, without collecting geometry.
    ///
    /// Geometry can only be collected while the element is being **prepainted**;
    /// a scope opened here, during element construction, always yields an empty
    /// map. The host therefore opens the scope around its own prepaint and calls
    /// this to build the tree.
    pub fn render_with_selection(
        &self,
        body_font_size: Pixels,
        context: RenderContext,
        window: &mut Window,
        cx: &mut App,
        selection: Option<Range<usize>>,
    ) -> (impl IntoElement, Decorations) {
        let decorations = self.selection_decorations(selection);
        let element = self.render_blocks(body_font_size, context, window, cx);
        (element, decorations)
    }

    /// Splits a document-wide selection into per-leaf decorations.
    ///
    /// Each leaf gets the part of the selection that falls inside its span,
    /// rebased to leaf-local bytes. An empty selection paints nothing, which is
    /// why a bare caret needs no decoration of its own.
    pub fn selection_decorations(&self, selection: Option<Range<usize>>) -> Decorations {
        let Some(selection) = selection else {
            return HashMap::new();
        };
        if selection.start >= selection.end {
            return HashMap::new();
        }
        let color: gpui_kit::Hsla = gpui_kit::rgba(0x3b82f640).into();
        let mut decorations: Decorations = HashMap::new();
        for leaf in &self.spans {
            let Some(span) = leaf.span.as_ref() else {
                continue;
            };
            let start = selection.start.max(span.start);
            let end = selection.end.min(span.end);
            if start >= end {
                continue;
            }
            decorations.entry(leaf.key).or_default().push((
                self.rendered_offset(leaf.key, start).unwrap_or(0)
                    ..self.rendered_offset(leaf.key, end).unwrap_or(0),
                color,
            ));
        }
        decorations
    }
}
