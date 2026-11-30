//! The GPUI view: a laid-out Markdown document that accepts input.
//!
//! The source session owns editing and history. The view joins it to shaped
//! block geometry and converts the operating system's UTF-16 text input and
//! candidate window requests to and from UTF-8.
//!
//! The conversion is not cosmetic. macOS drives IME through these calls, so an
//! offset that is wrong by one byte in the middle of a CJK character shows up as
//! a caret in the wrong place or a composing region that swallows text.
//!
//! This file owns the view's state and its public API. The behaviour sits next
//! to it, split by responsibility: `keymap` maps keystrokes, `editing` runs
//! commands, `cursor` places the caret, `pointer` hit-tests the mouse, `render`
//! paints and `input` registers the platform text-input target. All of them
//! work on the same `TypesetView` entity, so no command has to copy state
//! across a module boundary.

mod cursor;
mod editing;
mod find;
mod image_paste;
mod ime;
mod input;
mod keymap;
mod links;
mod pointer;
mod render;
mod source_mode;
mod table_handles;
mod typography;

#[cfg(test)]
mod tests;

pub use image_paste::{ImagePaste, PasteTarget};
pub use keymap::{Copy, Cut, Paste, ToggleSourceMode};
pub use links::{LinkAction, LinkActivated};
pub use typography::TypesetTypography;

use std::{ops::Range, path::PathBuf};

use gpui_kit::base::text::editor_host::CaretAffinity;
use gpui_kit::{Context, FocusHandle, Pixels, Point, SharedString, Window};
use inkpoint_editor_core::session::{EditorSession, SessionError};
use inkpoint_editor_typeset::{LeafIndex, TypesetDocument};

use self::cursor::PendingVerticalMove;
use self::pointer::DragMode;

/// A GPUI element that renders and edits Markdown.
pub struct TypesetView {
    typography: TypesetTypography,
    /// Folder of the active document, for resolving relative image references.
    document_directory: Option<PathBuf>,
    native_layout: crate::native_layout::NativeLayoutState,
    pending_vertical: Option<PendingVerticalMove>,
    reveal_caret: Option<usize>,
    visual_affinity: CaretAffinity,
    find: find::FindState,
    editor: EditorSession,
    document: TypesetDocument,
    source_mode: bool,
    /// Incremented on every presentation switch.
    ///
    /// A suggestion computed in one mode must not become acceptable in another:
    /// the same byte offsets mean different things once the projection changes,
    /// and the audit found a pending suggestion still insertable after
    /// `Cmd+/`. Revision alone cannot catch this because a mode switch does not
    /// edit the source.
    mode_generation: u64,
    geometry: LeafIndex,
    focus: FocusHandle,
    /// The leaf the caret is in, as reported by the last frame's geometry.
    caret_leaf: Option<u64>,
    /// Revision associated with the parsed tree. Preedit uses a temporary tree.
    document_revision: Option<u64>,
    image_paste_enabled: bool,
    /// Whether HTML blocks are drawn as styled text instead of source.
    html_preview: bool,
    /// Draws `mermaid` and `math` fences. Kept across re-parses because it owns
    /// a font database and a parsed math face.
    diagrams: std::sync::Arc<crate::diagram::DiagramRenderer>,
    /// Why the last command was rejected, when it was.
    last_error: Option<String>,
    /// A table handle being dragged, when one is.
    table_drag: Option<pointer::TableDrag>,
    /// Where a mouse drag started, while the button is held.
    drag_anchor: Option<usize>,
    drag_mode: DragMode,
    drag_start_point: Option<Point<Pixels>>,
    /// Sticky horizontal column for vertical arrow navigation.
    goal_x: Option<Pixels>,
    /// Why the last parse failed, when it did.
    ///
    /// Kept rather than swallowed: a document that will not parse still opens
    /// for editing, but the host has to be able to say so instead of showing an
    /// empty page with no explanation.
    parse_error: Option<SharedString>,
    /// The revision a parse is currently being prepared for, if one is.
    ///
    /// A result whose revision no longer matches is dropped: it describes text the
    /// user has already typed over.
    pending_parse: Option<u64>,
    /// Every table's cells, cached per parse.
    ///
    /// Handles need this on the pointer-move path, which runs many times per
    /// second; re-parsing the Markdown there would make hovering a table cost
    /// as much as typing into it.
    table_slots: Vec<Vec<inkpoint_editor_core::table_edit::TableCellSlot>>,
    /// Row and column handles for the current frame.
    table_handles: table_handles::TableHandleState,
    /// Where a table row or column drag would land, while one is in flight.
    drop_band: Option<inkpoint_editor_typeset::DropBand>,
}
impl TypesetView {
    /// Opens `source` in a new view.
    pub fn new(window: &mut Window, cx: &mut Context<Self>, source: impl Into<String>) -> Self {
        let editor = EditorSession::new(source);
        // Preserve the source and current geometry even when the parser
        // cannot structure the file.
        let diagrams = std::sync::Arc::new(crate::diagram::DiagramRenderer::new(
            cx.asset_source().clone(),
        ));
        // A freshly opened document is the one parse nobody is typing through, so
        // it is the one that must not happen on the main thread: 268 ms of frozen
        // window at 800 blocks, 1.3 s at 2,000. The literal source is drawn first
        // and the styled tree replaces it when the worker is done.
        let document = TypesetDocument::plain_source(editor.source());
        let parse_error = None;
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        let find = find::FindState::new(window, cx);
        // Not the revision: the tree in hand is the literal source, not the
        // typeset one, so the first parse still has to happen.
        let document_revision = None;
        let table_slots = document.table_cells().to_vec();
        Self {
            find,
            typography: TypesetTypography::default(),
            document_directory: None,
            native_layout: crate::native_layout::NativeLayoutState::new(
                crate::native_layout::NativeLayoutConfig::default(),
            ),
            pending_vertical: None,
            reveal_caret: None,
            visual_affinity: CaretAffinity::Downstream,
            editor,
            document,
            source_mode: false,
            mode_generation: 0,
            geometry: LeafIndex::default(),
            focus,
            caret_leaf: None,
            document_revision,
            image_paste_enabled: false,
            html_preview: false,
            diagrams,
            last_error: None,
            table_drag: None,
            drag_anchor: None,
            drag_mode: DragMode::Char,
            drag_start_point: None,
            goal_x: None,
            parse_error,
            pending_parse: None,
            table_slots,
            table_handles: table_handles::TableHandleState::default(),
            drop_band: None,
        }
    }

    /// Typesets the freshly installed document off the main thread.
    ///
    /// The constructor draws the literal source because a parse costs hundreds of
    /// milliseconds and it cannot spawn from inside `new`. The host calls this once
    /// the view exists, which is the earliest point a worker can report back.
    pub fn typeset_now(&mut self, cx: &mut Context<Self>) {
        let revision = self.editor.revision();
        if self.document_revision == Some(revision) && !self.typeset_pending() {
            return;
        }
        self.document_revision = Some(revision);
        self.typeset_in_background(revision, cx);
    }

    /// Enables image paste events when the host can persist clipboard images.
    pub fn set_image_paste_enabled(&mut self, enabled: bool) {
        self.image_paste_enabled = enabled;
    }

    /// Sets the folder that relative image references resolve against.
    ///
    /// The host calls this when it installs a document. Passing `None` (an
    /// unsaved document) leaves relative references to the default resolver,
    /// because there is no folder to be relative to.
    pub fn set_document_directory(&mut self, directory: Option<PathBuf>, cx: &mut Context<Self>) {
        if self.document_directory != directory {
            self.document_directory = directory;
            cx.notify();
        }
    }

    /// Applies typography without changing the document or editing state.
    pub fn set_typography(&mut self, typography: TypesetTypography, cx: &mut Context<Self>) {
        if self.typography != typography {
            self.typography = typography;
            cx.notify();
        }
    }
    pub fn markdown(&self) -> &str {
        self.editor.source()
    }

    /// A revision counter that changes on every edit.
    pub fn revision(&self) -> u64 {
        self.editor.revision()
    }

    /// Counter that changes on every presentation switch.
    ///
    /// Callers capture it with [`revision`](Self::revision) when starting an
    /// async request and pass it back to
    /// [`insert_if_unchanged`](Self::insert_if_unchanged), so a reply computed
    /// in one mode is refused in the other.
    pub fn mode_generation(&self) -> u64 {
        self.mode_generation
    }

    /// Why the last parse failed, when it did.
    ///
    /// `None` once the source parses again.
    pub fn parse_error(&self) -> Option<&SharedString> {
        self.parse_error.as_ref()
    }

    /// Whether an IME is composing, in which case the host must not save.
    pub fn composing(&self) -> bool {
        self.editor.composition_target().is_some()
    }

    /// Replaces the document from disk.
    pub fn replace_markdown(&mut self, source: impl Into<String>, cx: &mut Context<Self>) {
        self.goal_x = None;
        self.reset_drag();
        {
            self.reveal_caret = None;
        }
        self.editor.replace_source(source);
        self.last_error = None;
        self.reparse(cx);
        cx.notify();
    }

    /// Replaces the document as one undoable step, optionally placing the caret.
    ///
    /// For content swaps that keep the same document open — restoring a draft is
    /// the case this exists for. [`replace_markdown`](Self::replace_markdown) is
    /// for opening a different file, where clearing history is correct; using it
    /// for a draft restore made the user's unsaved edits unrecoverable (DRAFT-01).
    pub fn replace_markdown_undoable(
        &mut self,
        source: impl Into<String>,
        caret: Option<usize>,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        self.goal_x = None;
        self.reset_drag();
        self.reveal_caret = None;
        let result =
            self.editor
                .replace_source_undoable(source, caret)
                .map_err(|error| match error {
                    SessionError::ReadOnly => "The editor is read-only.",
                    SessionError::Source(_) => "The draft could not be applied to the document.",
                    SessionError::StaleMatch => {
                        "The document changed while the draft was being restored."
                    }
                });
        if result.is_ok() {
            self.last_error = None;
            self.reparse(cx);
            cx.notify();
        }
        result
    }

    /// Whether HTML blocks are drawn as styled text.
    pub fn html_preview(&self) -> bool {
        self.html_preview
    }

    /// Shows HTML blocks as styled text, or as their source.
    ///
    /// Only the presentation changes: the document is re-parsed from the same
    /// bytes, so nothing the user wrote is touched.
    pub fn set_html_preview(&mut self, preview: bool, cx: &mut Context<Self>) {
        if self.html_preview == preview {
            return;
        }
        self.html_preview = preview;
        self.document_revision = None;
        self.reparse(cx);
        cx.notify();
    }

    /// Sets whether the view rejects edits.
    pub fn set_readonly(&mut self, readonly: bool, cx: &mut Context<Self>) {
        if readonly && self.composing() {
            self.editor.cancel_composition();
            self.reparse(cx);
        }
        self.editor.set_readonly(readonly);
        self.last_error = None;
        cx.notify();
    }

    /// Moves the caret to `offset`, clamped to the source.
    pub fn set_caret(&mut self, offset: usize, cx: &mut Context<Self>) {
        self.goal_x = None;
        self.editor.set_caret(offset);
        self.scroll_offset_into_view(offset);
        cx.notify();
    }

    /// Focuses the view.
    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.focus.focus(window, cx);
    }

    fn reparse(&mut self, cx: &mut Context<Self>) {
        // Every successful edit ends with a re-parse, so this is the one place
        // that can clear a stale rejection.
        self.last_error = None;
        let revision = self.editor.revision();
        if self.document_revision == Some(revision) {
            return;
        }
        self.document_revision = Some(revision);
        // Matches were found in the text as it was before this edit, so their
        // ranges point into whatever is there now. Every successful edit lands
        // here, which makes it the one place that keeps the washes on real text.
        self.refresh_find(cx);
        self.typeset(cx);
    }

    /// Builds the block tree for the current source.
    ///
    /// A keystroke re-typesets the whole document — measured at 7 ms for 50 blocks,
    /// 28 ms for 200, 172 ms for 800 and 726 ms for 2,000 — and it has to be
    /// finished before the next frame, because the caret, the selection and the
    /// hit test all read the tree that was just built. So the editing path stays
    /// synchronous, and only the parses that are *not* on the typing path go to a
    /// worker: opening a document and switching between source and rendered mode.
    fn typeset(&mut self, cx: &mut Context<Self>) {
        (self.document, self.parse_error) = source_mode::parse_document(
            self.editor.source(),
            self.source_mode,
            self.html_preview,
            &self.diagrams,
        );
        self.table_slots = self.document.table_cells().to_vec();
        cx.notify();
    }

    /// Typesets off the main thread, showing the literal source until it lands.
    ///
    /// Used where the result is not needed to place a caret: a freshly opened
    /// document and a mode switch both rebuild the tree from scratch, and a
    /// document of a few hundred blocks otherwise freezes the window for a moment
    /// before the first frame. The literal source is a real rendering of the same
    /// bytes, so nothing is lost while the styled version is prepared — it just
    /// shows the Markdown as written for a frame or two.
    fn typeset_in_background(&mut self, revision: u64, cx: &mut Context<Self>) {
        let source = self.editor.source().to_owned();
        let source_mode = self.source_mode;
        let html_preview = self.html_preview;
        let diagrams = self.diagrams.clone();
        self.pending_parse = Some(revision);
        // Literal lines now, so the first frame has something true to draw.
        self.document = TypesetDocument::plain_source(source.clone());
        self.parse_error = None;
        self.table_slots.clear();
        cx.spawn(async move |view, cx| {
            let parsed = cx
                .background_executor()
                .spawn(async move {
                    source_mode::parse_document_owned(source, source_mode, html_preview, &diagrams)
                })
                .await;
            let _ = view.update(cx, |this, cx| {
                if this.pending_parse != Some(revision) {
                    return;
                }
                this.pending_parse = None;
                (this.document, this.parse_error) = parsed;
                this.table_slots = this.document.table_cells().to_vec();
                // The layout caches on the revision, and it already accepted this
                // one while the literal source was on screen. Clearing it is what
                // makes the new tree actually get laid out.
                this.document_revision = Some(revision);
                this.native_layout.invalidate();
                cx.notify();
            });
        })
        .detach();
    }

    /// Whether a background typeset is still running.
    ///
    /// The visible consequence is that the document arrives a frame or two after it
    /// was opened; tests read it to wait for the styled tree.
    pub fn typeset_pending(&self) -> bool {
        self.pending_parse.is_some()
    }

    /// Applies an edit, then re-parses and notifies.
    ///
    /// A rejected edit is recorded rather than dropped: typing into a read-only
    /// document or past a boundary would otherwise do nothing with no
    /// explanation, which reads as a broken key.
    fn apply(&mut self, edit: Result<(), SessionError>, cx: &mut Context<Self>) {
        self.goal_x = None;
        match edit {
            Ok(()) => {
                self.last_error = None;
                self.reparse(cx);
                self.scroll_caret_into_view();
                cx.notify();
            }
            Err(error) => {
                self.last_error = Some(error.to_string());
                cx.notify();
            }
        }
    }

    fn block_index_for_offset(&self, offset: usize) -> Option<usize> {
        let ranges = self.document.block_ranges();
        ranges
            .iter()
            .position(|range| {
                range
                    .as_ref()
                    .is_some_and(|range| range.start <= offset && offset <= range.end)
            })
            .or_else(|| {
                ranges
                    .iter()
                    .rposition(|range| range.as_ref().is_some_and(|range| range.start <= offset))
            })
    }
}

impl TypesetView {
    /// The selection as byte offsets, for the host's snapshot protocol.
    pub fn selected_range(&self) -> Range<usize> {
        self.editor.selection().range()
    }

    /// Sets the selection range in byte offsets.
    pub fn set_selected_range(&mut self, range: Range<usize>, cx: &mut Context<Self>) {
        self.goal_x = None;
        let len = self.markdown().len();
        let start = range.start.min(len);
        let end = range.end.min(len);
        self.editor.set_selection(start, end);
        self.scroll_offset_into_view(end);
        cx.notify();
    }

    /// The leaf key the caret is in, when the last frame laid it out.
    pub fn caret_leaf(&self) -> Option<u64> {
        self.caret_leaf
    }
}

impl TypesetView {
    /// Why the last command was rejected, when it was.
    pub fn last_error(&self) -> Option<&str> {
        self.last_error.as_deref()
    }
}
