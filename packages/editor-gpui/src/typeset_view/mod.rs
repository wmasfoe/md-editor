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
    diagrams: crate::diagram::DiagramRenderer,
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
        let diagrams = crate::diagram::DiagramRenderer::new(cx.asset_source().clone());
        let (document, parse_error) =
            source_mode::parse_document(editor.source(), false, false, &diagrams);
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        let find = find::FindState::new(window, cx);
        let document_revision = Some(editor.revision());
        // The revision is already known, so `reparse` will short-circuit on the
        // first call. Table handles need their cells now, or a freshly opened
        // document would grow handles only after its first edit.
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
            table_slots,
            table_handles: table_handles::TableHandleState::default(),
            drop_band: None,
        }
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
        (self.document, self.parse_error) = source_mode::parse_document(
            self.editor.source(),
            self.source_mode,
            self.html_preview,
            &self.diagrams,
        );
        // The projection already parsed the source, and it reports its tables'
        // cells. Re-parsing here would double the cost of every keystroke: on a
        // 1,000-block document that second parse alone was 13 ms of a 30 ms
        // budget. Source mode renders literal lines, so it reports none.
        self.table_slots = self.document.table_cells().to_vec();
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
