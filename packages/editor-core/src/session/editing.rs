//! Inserting and deleting in a Markdown document.
//!
//! These commands carry the Markdown-specific rules: typing inside a table cell
//! edits only that cell, and a newline in a list or fence continues the
//! structure it is part of.

use std::ops::Range;

use unicode_segmentation::UnicodeSegmentation;

use crate::SourceEdit;
use crate::session::EditorSession;
use crate::session::command::SessionError;
use crate::session::{next_grapheme, previous_grapheme};
use crate::word::{word_left, word_right};

impl EditorSession {
    /// Deletes the selection, or one character before the caret when collapsed.
    ///
    /// This is one operation, not "extend the selection, then insert nothing":
    /// splitting it would record the extended selection as the undo state, so
    /// undo would restore a selection the user never had.
    pub fn delete_backward(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        if range.is_empty() {
            let pos = range.start;
            let source = self.document.source();
            // The byte before a fenced code body's first character is the
            // opening fence's newline, which is syntax, not text. Deleting it
            // merges the code into the info string (` ```jsconst n = 1; `) and
            // silently destroys the block. Refusing keeps the fence intact and
            // leaves the caret where the user put it.
            if crate::fence::at_code_body_start(source, pos) {
                return Ok(());
            }
            // Check for task checkbox deletion: `- [ ] ` -> `- `
            if source[..pos].ends_with("- [ ] ") || source[..pos].ends_with("- [x] ") {
                return self.apply_recording(SourceEdit {
                    range: pos - 4..pos,
                    replacement: String::new(),
                    selection_after: pos - 4..pos - 4,
                });
            }
            // Smart Backspace between paired delimiters
            let pairs = [
                ("**", "**"),
                ("~~", "~~"),
                ("==", "=="),
                ("`", "`"),
                ("*", "*"),
                ("_", "_"),
                ("(", ")"),
                ("[", "]"),
                ("{", "}"),
                ("\"", "\""),
                ("'", "'"),
                ("<", ">"),
            ];
            for (open, close) in pairs {
                if source[..pos].ends_with(open) && source[pos..].starts_with(close) {
                    let start = pos - open.len();
                    let end = pos + close.len();
                    return self.apply_recording(SourceEdit {
                        range: start..end,
                        replacement: String::new(),
                        selection_after: start..start,
                    });
                }
            }
        }
        let target = if range.is_empty() {
            let previous = previous_grapheme(self.document.source(), range.start);
            previous..range.start
        } else {
            range
        };
        self.apply_recording(SourceEdit {
            range: target.clone(),
            replacement: String::new(),
            selection_after: target.start..target.start,
        })
    }

    /// Deletes backward by one word or deletes the current selection.
    pub fn delete_word_backward(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        let target = if range.is_empty() {
            let previous = word_left(self.document.source(), range.start);
            previous..range.start
        } else {
            range
        };
        self.apply_recording(SourceEdit {
            range: target.clone(),
            replacement: String::new(),
            selection_after: target.start..target.start,
        })
    }

    /// Deletes forward by one word or deletes the current selection.
    pub fn delete_word_forward(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        let target = if range.is_empty() {
            let next = word_right(self.document.source(), range.start);
            range.start..next
        } else {
            range
        };
        self.apply_recording(SourceEdit {
            range: target.clone(),
            replacement: String::new(),
            selection_after: target.start..target.start,
        })
    }

    /// Deletes from caret back to start of current line or deletes the current selection.
    pub fn delete_to_line_start(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        let target = if range.is_empty() {
            let source = self.document.source();
            let start = source[..range.start].rfind('\n').map_or(0, |i| i + 1);
            start..range.start
        } else {
            range
        };
        self.apply_recording(SourceEdit {
            range: target.clone(),
            replacement: String::new(),
            selection_after: target.start..target.start,
        })
    }

    /// Deletes the selection, or one character after the caret when collapsed.
    ///
    /// The mirror of `delete_backward`, and one undo step for the same reason.
    pub fn delete_forward(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        let target = if range.is_empty() {
            let next = next_grapheme(self.document.source(), range.start);
            range.start..next
        } else {
            range
        };
        self.apply_recording(SourceEdit {
            range: target.clone(),
            replacement: String::new(),
            selection_after: target.start..target.start,
        })
    }

    /// Removes the selection and returns what was removed.
    ///
    /// One operation, like `delete_backward`: cutting must be one undo step and
    /// must not leave the caret in a state the user never chose.
    pub fn cut_selection(&mut self) -> Result<String, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        if range.is_empty() {
            return Ok(String::new());
        }
        let removed = self
            .document
            .source()
            .get(range.clone())
            .unwrap_or_default()
            .to_string();
        self.apply_recording(SourceEdit {
            range: range.clone(),
            replacement: String::new(),
            selection_after: range.start..range.start,
        })?;
        Ok(removed)
    }

    /// Inserts composition text, continuing the current undo step.
    ///
    /// An IME replaces the composing region on every keystroke, so treating each
    /// replacement as its own step makes undo replay composition stages instead
    /// of removing the character the user actually committed.
    pub fn insert_composing(&mut self, text: &str) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        self.begin_composition(self.selection.range());
        self.update_composition(text, text.len()..text.len());
        self.commit_composition();
        Ok(())
    }

    /// Inserts `text` at the caret, replacing the selection.
    pub fn insert(&mut self, text: &str) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let range = self.selection.range();
        // Input below a document-final table must start a paragraph, not extend
        // the last cell. Checked before cell normalisation: once the break is
        // there the text is outside the table and must not be folded as if it
        // were inside a cell.
        if let Some(text) = self.with_trailing_paragraph_break(&range, text) {
            return self.insert_at_selection(text);
        }
        let text = self.normalize_table_cell_text(&range, text);
        self.insert_at_selection(text)
    }

    /// Prepends the paragraph break when the caret sits below a final table.
    ///
    /// Returns `None` when the caret is not in that position, so the caller keeps
    /// its ordinary path. One combined edit means one undo step for the whole
    /// action, not a stray empty paragraph the user has to clean up separately.
    pub(super) fn with_trailing_paragraph_break(
        &mut self,
        range: &Range<usize>,
        text: &str,
    ) -> Option<String> {
        if !range.is_empty() {
            return None;
        }
        let edit = crate::table_navigation::trailing_paragraph_break(self.source(), range.start)?;
        Some(format!("{}{text}", edit.replacement))
    }

    /// Replaces the selection with literal source text, including table syntax.
    pub fn insert_source_text(&mut self, text: &str) -> Result<(), SessionError> {
        self.insert_at_selection(text.to_owned())
    }

    pub(super) fn insert_at_selection(&mut self, text: String) -> Result<(), SessionError> {
        let range = self.selection.range();
        let caret = range.start + text.len();
        let typing = text.graphemes(true).count() == 1;
        let edit = SourceEdit {
            range,
            replacement: text,
            selection_after: caret..caret,
        };
        self.apply_recording_joining(edit, typing)
    }

    /// Normalises text pasted or typed into a table cell.
    ///
    /// Two things must not reach the source verbatim, because both would break
    /// the row's structure instead of editing the cell:
    ///
    /// * `|` ends a column, so it is escaped as `\|`.
    /// * A real newline ends a row, so it is folded to a space. The audit's
    ///   repro pasted `first\nsecond` into a header cell and got `first` as a
    ///   paragraph above the table plus `second` as the new first column.
    ///
    /// Newline folding only applies when the text actually contains one. Doing
    /// it unconditionally would also trim ordinary typing, so a pasted single
    /// space or a trailing space while typing would silently vanish.
    pub(super) fn normalize_table_cell_text(&mut self, range: &Range<usize>, text: &str) -> String {
        let has_pipe = text.contains('|');
        let has_newline = text.contains(['\n', '\r']);
        if !has_pipe && !has_newline {
            return text.to_owned();
        }
        if !self.selection_is_inside_table_cell(range) {
            return text.to_owned();
        }
        // Newlines fold first: an escaped pipe inside a line stays escaped.
        let folded = if has_newline {
            text.replace("\r\n", " ").replace(['\r', '\n'], " ")
        } else {
            text.to_owned()
        };
        let mut escaped = String::with_capacity(folded.len() + folded.matches('|').count());
        let mut preceding_slashes = 0usize;
        for ch in folded.chars() {
            if ch == '|' && preceding_slashes.is_multiple_of(2) {
                escaped.push('\\');
            }
            escaped.push(ch);
            if ch == '\\' {
                preceding_slashes += 1;
            } else {
                preceding_slashes = 0;
            }
        }
        // A folded multi-line paste is a block of text, not a prefix of one, so
        // surrounding whitespace is meaningless. Typing keeps its whitespace.
        if has_newline {
            escaped.trim().to_owned()
        } else {
            escaped
        }
    }

    /// Whether `range` lies inside a table cell's content.
    pub(super) fn selection_is_inside_table_cell(&mut self, range: &Range<usize>) -> bool {
        if self.parsed_blocks.is_none() {
            self.parsed_blocks = self.document.blocks().ok();
        }
        self.parsed_blocks.as_ref().is_some_and(|blocks| {
            fn find(blocks: &[crate::SourceBlock], range: &Range<usize>) -> bool {
                blocks.iter().any(|block| {
                    (block.kind == crate::BlockKind::TableCell
                        && range.start >= block.content_range.start
                        && range.end <= block.content_range.end)
                        || find(&block.children, range)
                })
            }
            find(blocks, range)
        })
    }

    /// Inserts a newline, continuing or exiting a parsed list item or blockquote when appropriate,
    /// or navigating / appending table rows when inside a table cell.
    pub fn insert_newline(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if self.selection.is_collapsed() {
            let head = self.selection.head();
            if let Some(edit) = crate::table_navigation::exit_table(self.source(), head) {
                return self.apply_recording(edit);
            }
            if let Some(target) =
                crate::table_navigation::navigate_table_vertical(self.source(), head, true)
            {
                match target {
                    crate::table_navigation::TableNavigation::Select(range) => {
                        self.set_selection(range.start, range.end);
                        return Ok(());
                    }
                    crate::table_navigation::TableNavigation::AppendRow {
                        offset,
                        text,
                        caret,
                    } => {
                        self.apply_recording(SourceEdit {
                            range: offset..offset,
                            replacement: text,
                            selection_after: caret..caret,
                        })?;
                        return Ok(());
                    }
                }
            }
            if self.selection_in_block(|kind| matches!(kind, crate::BlockKind::Code { .. })) {
                let source = self.source();
                let line_start = source[..head].rfind('\n').map_or(0, |index| index + 1);
                let indent_len = source[line_start..]
                    .bytes()
                    .take_while(|byte| matches!(byte, b' ' | b'\t'))
                    .count();
                let indent = &source[line_start..line_start + indent_len];
                return self
                    .replace_selection_with_break(format!("{}{indent}", self.line_ending()));
            }
            if let Some(edit) = crate::list_newline::list_newline(&self.document, head) {
                return self.apply_recording(edit);
            }
            if let Some(edit) =
                crate::list_newline::blockquote_newline(&self.document, head, self.line_ending())
            {
                return self.apply_recording(edit);
            }
        } else if self.selection_in_block(|kind| {
            matches!(
                kind,
                crate::BlockKind::ListItem { .. }
                    | crate::BlockKind::Blockquote
                    | crate::BlockKind::Code { .. }
                    | crate::BlockKind::TableCell
            )
        }) {
            return self.insert_source_newline();
        }
        let ending = self.line_ending();
        let count = if self.break_at_empty_line() { 1 } else { 2 };
        self.replace_selection_with_break(ending.repeat(count))
    }

    /// Inserts a Markdown hard line break without continuing a structural prefix.
    pub fn insert_soft_break(&mut self) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let head = self.selection.head();
        if let Some(edit) = crate::table_navigation::soft_break_in_table(self.source(), head) {
            return self.apply_recording(edit);
        }
        if self.break_at_empty_line()
            || self.selection_in_block(|kind| matches!(kind, crate::BlockKind::Code { .. }))
        {
            return self.insert_source_newline();
        }
        self.replace_selection_with_break(format!("  {}", self.line_ending()))
    }

    /// Inserts one literal line ending in source mode.
    pub fn insert_source_newline(&mut self) -> Result<(), SessionError> {
        self.replace_selection_with_break(self.line_ending().to_owned())
    }

    pub(super) fn selection_in_block(
        &mut self,
        matches_kind: impl Fn(&crate::BlockKind) -> bool,
    ) -> bool {
        fn contains_selection(
            blocks: &[crate::SourceBlock],
            range: &Range<usize>,
            matches_kind: &impl Fn(&crate::BlockKind) -> bool,
        ) -> bool {
            blocks.iter().any(|block| {
                block.range.contains(&range.start)
                    && range.end <= block.range.end
                    && (matches_kind(&block.kind)
                        || contains_selection(&block.children, range, matches_kind))
            })
        }

        if self.parsed_blocks.is_none() {
            self.parsed_blocks = self.document.blocks().ok();
        }
        self.parsed_blocks.as_ref().is_some_and(|blocks| {
            contains_selection(blocks, &self.selection.range(), &matches_kind)
        })
    }

    pub(super) fn line_ending(&self) -> &'static str {
        let source = self.source();
        let range = self.selection.range();
        let newline = source[range.end..]
            .find('\n')
            .map(|index| range.end + index)
            .or_else(|| source[..range.start].rfind('\n'));
        if newline.is_some_and(|index| source[..index].ends_with('\r')) {
            "\r\n"
        } else {
            "\n"
        }
    }

    pub(super) fn break_at_empty_line(&self) -> bool {
        let source = self.source();
        let range = self.selection.range();
        let before = source[..range.start]
            .rsplit('\n')
            .next()
            .unwrap_or_default();
        let after = source[range.end..].split('\n').next().unwrap_or_default();
        before.trim().is_empty() && after.trim().is_empty()
    }

    pub(super) fn replace_selection_with_break(
        &mut self,
        replacement: String,
    ) -> Result<(), SessionError> {
        let range = self.selection.range();
        let caret = range.start + replacement.len();
        self.apply_recording(SourceEdit {
            range,
            replacement,
            selection_after: caret..caret,
        })
    }
}
