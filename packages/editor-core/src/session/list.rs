//! List structure: indentation, list markers and task checkboxes.

use crate::SourceEdit;
use crate::session::EditorSession;
use crate::session::command::SessionError;

impl EditorSession {
    /// Indents or outdents the selected lines.
    ///
    /// With a collapsed caret this indents the *line*, not the caret position.
    /// The historical contract is a two-space line indent with the caret kept on
    /// the same text, which is what a prose writer expects from Tab; inserting a
    /// literal tab at the caret (the audited behaviour) changes the meaning of
    /// the line instead of its nesting.
    ///
    /// A list item is indented through the list rules first, so nested-list
    /// semantics keep priority over the plain two-space indent.
    pub fn indent_selection(&mut self, forward: bool) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if self.selection.is_collapsed() {
            if self.indent_list(forward)? {
                return Ok(true);
            }
            return self.indent_current_line(forward);
        }
        let range = self.selection.range();
        let source = self.source();
        let start = source[..range.start].rfind('\n').map_or(0, |i| i + 1);
        let end = source[range.end..]
            .find('\n')
            .map_or(source.len(), |i| range.end + i);
        let slice = &source[start..end];
        let mut replacement = String::new();
        let mut lines = slice.split('\n').peekable();
        while let Some(line) = lines.next() {
            if forward {
                replacement.push_str("  ");
                replacement.push_str(line);
            } else {
                let spaces = line.bytes().take_while(|&b| b == b' ').take(2).count();
                replacement.push_str(&line[spaces..]);
            }
            if lines.peek().is_some() {
                replacement.push('\n');
            }
        }
        let new_end = start + replacement.len();
        self.apply_recording(SourceEdit {
            range: start..end,
            replacement,
            selection_after: start..new_end,
        })?;
        Ok(true)
    }

    /// Adds two leading spaces to the caret's line, or removes up to two.
    ///
    /// Keeps the caret on the same character by shifting it with the edit, which
    /// is the whole point of a line indent: the user is still typing where they
    /// were, one nesting level deeper.
    pub(super) fn indent_current_line(&mut self, forward: bool) -> Result<bool, SessionError> {
        let source = self.source();
        let head = self.selection.head();
        let Some(before) = source.get(..head) else {
            return Ok(false);
        };
        let line_start = before.rfind('\n').map_or(0, |index| index + 1);

        if forward {
            let edit = SourceEdit {
                range: line_start..line_start,
                replacement: "  ".to_owned(),
                selection_after: head + 2..head + 2,
            };
            self.apply_recording(edit)?;
            return Ok(true);
        }

        // Outdent removes at most two spaces that are actually there.
        let spaces = source[line_start..]
            .bytes()
            .take_while(|byte| *byte == b' ')
            .take(2)
            .count();
        if spaces == 0 {
            return Ok(false);
        }
        let removed = spaces.min(head.saturating_sub(line_start));
        let edit = SourceEdit {
            range: line_start..line_start + spaces,
            replacement: String::new(),
            selection_after: head.saturating_sub(removed)..head.saturating_sub(removed),
        };
        self.apply_recording(edit)?;
        Ok(true)
    }

    /// Checks if the current line touches a Markdown list item.
    pub fn is_in_list(&self) -> bool {
        let source = self.source();
        let caret = self.selection.head();
        if !source.is_char_boundary(caret) {
            return false;
        }
        let before = match source.get(..caret) {
            Some(b) => b,
            None => return false,
        };
        let start = before.rfind('\n').map_or(0, |i| i + 1);
        let end = source[caret..]
            .find('\n')
            .map_or(source.len(), |i| caret + i);
        let line = &source[start..end];
        let indent = line
            .bytes()
            .take_while(|b| matches!(b, b' ' | b'\t'))
            .count();
        let rest = &line[indent..];
        if rest.starts_with(['-', '+', '*']) {
            return rest
                .as_bytes()
                .get(1)
                .is_some_and(|&b| b == b' ' || b == b'\t');
        }
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && digits <= 9 && matches!(rest.as_bytes().get(digits), Some(b'.' | b')')) {
            return rest
                .as_bytes()
                .get(digits + 1)
                .is_some_and(|&b| b == b' ' || b == b'\t');
        }
        false
    }

    /// Indents or outdents a list item under cursor.
    pub fn indent_list(&mut self, forward: bool) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if let Some(edit) =
            crate::list_newline::indent_list(&self.document, self.selection.head(), forward)
        {
            self.apply_recording(edit)?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    /// Outdents the current line by removing up to 2 spaces of indentation, or outdents a list.
    pub fn outdent_current(&mut self) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if let Ok(true) = self.indent_list(false) {
            return Ok(true);
        }
        let source = self.source();
        let head = self.selection.head();
        let before = match source.get(..head) {
            Some(b) => b,
            None => return Ok(false),
        };
        let start = before.rfind('\n').map_or(0, |i| i + 1);
        let line = &source[start..];
        let spaces = line.bytes().take_while(|&b| b == b' ').take(2).count();
        if spaces > 0 {
            self.apply_recording(SourceEdit {
                range: start..start + spaces,
                replacement: String::new(),
                selection_after: (head.saturating_sub(spaces))..(head.saturating_sub(spaces)),
            })?;
            return Ok(true);
        }
        Ok(false)
    }

    /// Toggles a task checkbox `[ ]` <-> `[x]` at or near `offset`.
    pub fn toggle_task_checkbox(&mut self, offset: usize) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if let Some(edit) = crate::list_newline::toggle_task_checkbox(&self.document, offset) {
            self.apply_recording(edit)?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
}
