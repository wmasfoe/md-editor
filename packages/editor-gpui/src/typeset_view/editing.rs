//! Editing commands: insert, delete, clipboard and formatting.
//!
//! Every command here ends in `apply`, so a rejected edit is reported rather
//! than silently dropped and the view re-parses exactly once.

use gpui_kit::base::text::editor_host::CaretAffinity;
use gpui_kit::{Context, Window, px};
use inkpoint_editor_core::session::{
    EditorCommand, EditorIntent, next_grapheme, previous_grapheme,
};
use inkpoint_editor_core::{SourceEdit, table_navigation::TableNavigation};
use inkpoint_editor_typeset::caret_bounds_at;

use super::TypesetView;
use super::image_paste::{ImagePaste, PasteTarget};

impl TypesetView {
    pub(super) fn navigate_table(&mut self, backward: bool, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        let Some(target) = self.editor.navigate_table(backward) else {
            return;
        };
        match target {
            TableNavigation::Select(range) => {
                self.editor.set_selection(range.start, range.end);
                cx.notify();
            }
            TableNavigation::AppendRow {
                offset,
                text,
                caret,
            } => {
                if self.editor.is_readonly() {
                    return;
                }
                let result = self.editor.apply_edit(SourceEdit {
                    range: offset..offset,
                    replacement: text,
                    selection_after: caret..caret,
                });
                self.apply(result, cx);
            }
        }
    }

    pub(super) fn insert(&mut self, text: &str, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        if self.source_mode() {
            let result = self.editor.insert_source_text(text);
            self.apply(result, cx);
            return;
        }
        if let Ok(true) = self.editor.try_wrap_pair(text) {
            self.apply(Ok(()), cx);
            return;
        }
        let result = self.editor.dispatch(EditorIntent::Insert(text.to_owned()));
        self.apply(result.map(drop), cx);
    }

    /// Deletes the selection, or one character backwards when collapsed.
    pub(super) fn delete_backward(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        let result = self.editor.delete_backward();
        self.apply(result, cx);
    }

    pub(super) fn copy(&mut self, cx: &mut Context<Self>) {
        self.goal_x = None;
        let text = self.editor.selected_text().to_string();
        if text.is_empty() {
            return;
        }
        cx.write_to_clipboard(gpui_kit::ClipboardItem::new_string(text));
        cx.notify();
    }

    /// Writes the selection to the clipboard and removes it.
    ///
    /// The clipboard is written only after the removal succeeded: writing first
    /// would clobber what the user had copied even when the cut itself was
    /// rejected.
    pub(super) fn cut(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        if self.editor.selected_text().is_empty() {
            return;
        }
        match self.editor.cut_selection() {
            Ok(removed) if !removed.is_empty() => {
                cx.write_to_clipboard(gpui_kit::ClipboardItem::new_string(removed));
                self.apply(Ok(()), cx);
            }
            Ok(_) => {}
            Err(error) => self.apply(Err(error), cx),
        }
    }

    /// Gives images to capable hosts; otherwise inserts available text.
    pub(super) fn paste(&mut self, cx: &mut Context<Self>) {
        let Some(item) = cx.read_from_clipboard() else {
            return;
        };
        if self.composing() {
            self.last_error = Some("Finish the current text composition before inserting.".into());
            cx.notify();
            return;
        }
        let image = self
            .image_paste_enabled
            .then(|| {
                item.entries().iter().find_map(|entry| match entry {
                    gpui_kit::ClipboardEntry::Image(image) => Some(image.clone()),
                    _ => None,
                })
            })
            .flatten();
        if let Some(image) = image {
            if self.editor.is_readonly() {
                self.last_error = Some("The document is read-only.".into());
                cx.notify();
                return;
            }
            cx.emit(ImagePaste {
                image,
                target: PasteTarget {
                    revision: self.editor.revision(),
                    mode_generation: self.mode_generation,
                    selection: self.editor.selection().range(),
                },
            });
        } else if let Some(text) = item.text() {
            if !self.source_mode()
                && let Ok(true) = self.editor.paste_smart_link(&text)
            {
                self.apply(Ok(()), cx);
                return;
            }
            self.insert(&text, cx);
        }
    }

    /// Reverts the last edit.
    pub(super) fn undo(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        if self.editor.is_readonly() {
            self.last_error = Some("The document is read-only.".into());
            cx.notify();
            return;
        }
        if self.editor.undo() {
            self.last_error = None;
            self.reparse(cx);
            cx.notify();
        }
    }

    /// Reapplies the last undone edit.
    pub(super) fn redo(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        if self.editor.is_readonly() {
            self.last_error = Some("The document is read-only.".into());
            cx.notify();
            return;
        }
        if self.editor.redo() {
            self.last_error = None;
            self.reparse(cx);
            cx.notify();
        }
    }

    /// Whether there is an edit to undo.
    pub fn can_undo(&self) -> bool {
        self.editor.can_undo()
    }

    /// Whether there is an undone edit to redo.
    pub fn can_redo(&self) -> bool {
        self.editor.can_redo()
    }

    /// Selects the whole document.
    pub(super) fn select_all(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        let len = self.editor.source().len();
        self.editor.set_selection(0, len);
        cx.notify();
    }

    pub(super) fn do_move_left(&mut self, shift: bool, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        if !shift && !self.editor.selection().is_collapsed() {
            let start = self.editor.selection().range().start;
            self.editor.set_caret(start);
            self.scroll_caret_into_view();
            cx.notify();
            return;
        }
        let head = self.editor.selection().head();
        self.visual_affinity = CaretAffinity::Downstream;
        let moved = previous_grapheme(self.editor.source(), head);
        let anchor = if shift {
            self.editor.selection().anchor()
        } else {
            moved
        };
        self.editor.set_selection(anchor, moved);
        self.scroll_caret_into_view();
        cx.notify();
    }

    /// Moves the caret right, extending the selection when `shift` is held.
    pub(super) fn do_move_right(&mut self, shift: bool, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        if !shift && !self.editor.selection().is_collapsed() {
            let end = self.editor.selection().range().end;
            self.editor.set_caret(end);
            self.scroll_caret_into_view();
            cx.notify();
            return;
        }
        let head = self.editor.selection().head();
        self.visual_affinity = CaretAffinity::Downstream;
        let moved = next_grapheme(self.editor.source(), head);
        let anchor = if shift {
            self.editor.selection().anchor()
        } else {
            moved
        };
        self.editor.set_selection(anchor, moved);
        self.scroll_caret_into_view();
        cx.notify();
    }

    /// Moves the caret by word left or right, extending the selection when `shift` is held.
    pub(super) fn do_move_word(&mut self, forward: bool, shift: bool, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        let head = self.editor.selection().head();
        let moved = if forward {
            inkpoint_editor_core::word::word_right(self.editor.source(), head)
        } else {
            inkpoint_editor_core::word::word_left(self.editor.source(), head)
        };
        let anchor = if shift {
            self.editor.selection().anchor()
        } else {
            moved
        };
        self.editor.set_selection(anchor, moved);
        self.scroll_caret_into_view();
        cx.notify();
    }

    pub(super) fn delete_word_backward(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        let result = self.editor.delete_word_backward();
        self.apply(result, cx);
    }

    pub(super) fn delete_to_line_start(&mut self, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        let result = self.editor.delete_to_line_start();
        self.apply(result, cx);
    }

    /// Scrolls the container so the caret is inside the visible viewport with a padding margin.
    pub(crate) fn scroll_caret_into_view(&mut self) {
        let head = self.editor.selection().head();
        self.scroll_offset_into_view(head);
    }

    /// Scrolls the container so `offset` is inside the visible viewport.
    pub(crate) fn scroll_offset_into_view(&mut self, offset: usize) {
        {
            let layout = &self.native_layout;
            let Some(block_index) = self.block_index_for_offset(offset) else {
                return;
            };
            let viewport = layout.viewport_bounds();
            let Some(block_bounds) = layout.block_bounds(block_index) else {
                layout.reveal_block(block_index);
                return;
            };
            if viewport.size.height <= px(0.)
                || block_bounds.bottom() <= viewport.top()
                || block_bounds.top() >= viewport.bottom()
            {
                layout.reveal_block(block_index);
                return;
            }
            let Some((leaf, local)) = self.document.leaf_at(offset).and_then(|key| {
                Some((
                    self.geometry.get(key)?,
                    self.document.rendered_offset(key, offset)?,
                ))
            }) else {
                return;
            };
            let caret = caret_bounds_at(leaf, self.layout_caret(local.min(leaf.len())));
            let margin = px(20.);
            let top_limit = viewport.top() + margin;
            let bottom_limit = viewport.bottom() - margin;
            let adjustment = if caret.top() < top_limit {
                top_limit - caret.top()
            } else if caret.bottom() > bottom_limit {
                bottom_limit - caret.bottom()
            } else {
                px(0.)
            };
            if adjustment != px(0.) {
                layout.scroll_by(-adjustment);
            }
        }
    }
}
impl TypesetView {
    /// Runs a host command.
    ///
    /// Commands for separate source and preview panes are no-ops here because
    /// this view edits the rendered document in place.
    pub fn execute_command(
        &mut self,
        command: EditorCommand,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.composing() {
            self.last_error = Some("Finish the current text composition before formatting.".into());
            cx.notify();
            return;
        }
        let result: Result<(), String> = match command {
            EditorCommand::ToggleBold => self
                .editor
                .toggle_inline_mark(inkpoint_editor_core::InlineFormat::Bold)
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleItalic => self
                .editor
                .toggle_inline_mark(inkpoint_editor_core::InlineFormat::Italic)
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleInlineCode => self
                .editor
                .toggle_inline_mark(inkpoint_editor_core::InlineFormat::Code)
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleStrikethrough => self
                .editor
                .toggle_inline_mark(inkpoint_editor_core::InlineFormat::Strikethrough)
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleQuote => self
                .editor
                .toggle_line_prefix("> ")
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleBulletList => self
                .editor
                .toggle_line_prefix("- ")
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleOrderedList => self
                .editor
                .toggle_line_prefix("1. ")
                .map_err(|error| error.to_string()),
            EditorCommand::ToggleTaskList => self
                .editor
                .toggle_line_prefix("- [ ] ")
                .map_err(|error| error.to_string()),
            EditorCommand::Heading(level) => self
                .editor
                .set_heading(level)
                .map_err(|error| error.to_string()),
            // Table structure commands come from the core, so a row handle, a
            // column handle and a menu item all produce identical bytes. The
            // core returns `None` when the request is not representable (no
            // table, last column, header row), which is reported rather than
            // applied as a partial edit.
            EditorCommand::TableMoveRowUp => self.apply_table_edit(
                |source, caret| inkpoint_editor_core::table_edit::move_row(source, caret, true),
                "This row cannot move up.",
            ),
            EditorCommand::TableMoveRowDown => self.apply_table_edit(
                |source, caret| inkpoint_editor_core::table_edit::move_row(source, caret, false),
                "This row cannot move down.",
            ),
            EditorCommand::TableMoveColumnLeft => self.apply_table_edit(
                |source, caret| inkpoint_editor_core::table_edit::move_column(source, caret, true),
                "This column cannot move left.",
            ),
            EditorCommand::TableMoveColumnRight => self.apply_table_edit(
                |source, caret| inkpoint_editor_core::table_edit::move_column(source, caret, false),
                "This column cannot move right.",
            ),
            EditorCommand::TableSoftBreak => self.apply_table_edit(
                inkpoint_editor_core::table_edit::soft_break_in_cell,
                "Put the caret inside a table cell to break the line.",
            ),
            EditorCommand::TableInsertRowAbove => self.apply_table_edit(
                inkpoint_editor_core::table_edit::insert_row_above,
                "No table row to insert above here.",
            ),
            EditorCommand::TableInsertRowBelow => self.apply_table_edit(
                inkpoint_editor_core::table_edit::insert_row_below,
                "No table row to insert below here.",
            ),
            EditorCommand::TableDeleteRow => self.apply_table_edit(
                inkpoint_editor_core::table_edit::delete_row,
                "This row cannot be deleted.",
            ),
            EditorCommand::TableInsertColumnLeft => self.apply_table_edit(
                inkpoint_editor_core::table_edit::insert_column_left,
                "No table column to insert left of here.",
            ),
            EditorCommand::TableInsertColumnRight => self.apply_table_edit(
                inkpoint_editor_core::table_edit::insert_column_right,
                "No table column to insert right of here.",
            ),
            EditorCommand::TableDeleteColumn => self.apply_table_edit(
                inkpoint_editor_core::table_edit::delete_column,
                "This column cannot be deleted.",
            ),
            EditorCommand::TableSetAlignment(alignment) => {
                let source = self.editor.source().to_owned();
                let caret = self.editor.selection().head();
                match inkpoint_editor_core::table_edit::set_column_alignment(
                    &source, caret, alignment,
                ) {
                    Some(edit) => self
                        .editor
                        .apply_edit(edit)
                        .map_err(|error| error.to_string()),
                    None => Err("No table column to align here.".to_owned()),
                }
            }
        };
        // A rejected command is kept rather than dropped: a read-only document, a
        // range the source cannot take, or a table command the source cannot
        // represent would otherwise fail silently, and the user would see a menu
        // click do nothing. Re-parsing only on success keeps a rejected command
        // from rebuilding the tree for nothing.
        match result {
            Ok(()) => {
                self.last_error = None;
                self.reparse(cx);
            }
            Err(message) => self.last_error = Some(message),
        }
        cx.notify();
    }

    /// Applies a core table command against the live source and caret.
    ///
    /// `command` receives the current source and caret and returns either an
    /// edit or `None` when the request is not representable. `refusal` is the
    /// message for that case, so a menu item that does nothing explains itself.
    pub(super) fn apply_table_edit(
        &mut self,
        command: impl Fn(&str, usize) -> Option<inkpoint_editor_core::SourceEdit>,
        refusal: &str,
    ) -> Result<(), String> {
        let source = self.editor.source().to_owned();
        let caret = self.editor.selection().head();
        match command(&source, caret) {
            Some(edit) => self
                .editor
                .apply_edit(edit)
                .map_err(|error| error.to_string()),
            // A refusal is an error with an explanation, not a silent success:
            // otherwise the caller's success arm clears the message and the menu
            // item appears to do nothing at all.
            None => Err(refusal.to_owned()),
        }
    }
}
