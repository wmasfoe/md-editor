use gpui_kit::{Context, SharedString};
use inkpoint_editor_typeset::{BlockDecorator, TypesetDocument};

use crate::diagram::DiagramRenderer;

use super::TypesetView;

/// Builds the rendered block tree used by either editing mode.
pub(super) fn parse_document(
    source: &str,
    source_mode: bool,
    html_preview: bool,
    diagrams: &DiagramRenderer,
) -> (TypesetDocument, Option<SharedString>) {
    parse_document_owned(source.to_owned(), source_mode, html_preview, diagrams)
}

/// The same parse, for a source the caller can give away.
///
/// Taking the string by value is what lets this run on a worker thread: a parse
/// that borrowed its input would have to hand it back before the caller could drop
/// it, and the point of moving the work off the main thread is that the main thread
/// does not wait for it.
pub(super) fn parse_document_owned(
    source: String,
    source_mode: bool,
    html_preview: bool,
    diagrams: &DiagramRenderer,
) -> (TypesetDocument, Option<SharedString>) {
    if source_mode {
        return (TypesetDocument::plain_source(source), None);
    }

    match TypesetDocument::parse_for_editing_with_preview(
        source.as_str(),
        Some(diagrams as &dyn BlockDecorator),
        html_preview,
    ) {
        Ok(document) => (document, None),
        Err(error) => (TypesetDocument::plain_source(source), Some(error)),
    }
}

impl TypesetView {
    /// Whether this view displays raw Markdown source.
    pub fn source_mode(&self) -> bool {
        self.source_mode
    }

    /// Switches between rendered Markdown and literal source in the same session.
    pub fn set_source_mode(&mut self, source_mode: bool, cx: &mut Context<Self>) {
        if self.source_mode == source_mode || self.composing() {
            return;
        }
        // Remember where the reader is before the projection changes. The caret
        // may be scrolled far off-screen; restoring *it* would yank the viewport
        // back to the document start, which is the audited defect (VIEW-01).
        let reading_position = self.native_layout.top_source_offset();
        self.source_mode = source_mode;
        // A mode switch invalidates every in-flight suggestion and paste target.
        self.mode_generation = self.mode_generation.wrapping_add(1);
        // Rebuilding the whole tree for a new mode is the same cost as opening the
        // document, so it goes to a worker; the literal source stands in until it
        // lands, which is what source mode shows anyway.
        //
        // The revision is deliberately left as it was: the worker reports back with
        // the revision it parsed, and `reparse` has to stay a no-op for the frame in
        // which the literal source is on screen — otherwise the render path would
        // see a "current" revision next to a tree that is not the typeset one.
        let revision = self.editor.revision();
        self.refresh_find(cx);
        self.typeset_in_background(revision, cx);
        if let Some(offset) = reading_position {
            self.native_layout.restore_top_offset(offset);
            cx.notify();
            return;
        }
        let offset = self.editor.selection().head();
        if let Some(block_index) = self.block_index_for_offset(offset) {
            self.native_layout.reveal_after_layout(block_index);
            cx.notify();
            return;
        }
        self.scroll_offset_into_view(offset);
        cx.notify();
    }

    /// Flips the view's presentation while keeping the source and selection intact.
    pub fn toggle_source_mode(&mut self, cx: &mut Context<Self>) {
        self.set_source_mode(!self.source_mode, cx);
    }
}
