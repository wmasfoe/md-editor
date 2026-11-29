//! Block and inline formatting, plus find-and-replace transactions.

use std::ops::Range;

use crate::SourceEdit;
use crate::session::EditorSession;
use crate::session::Selection;
use crate::session::command::SessionError;
use crate::session::escape_markdown;
use crate::session::{LINK_DESTINATION_SPECIALS, LINK_TEXT_SPECIALS};

impl EditorSession {
    /// Sets the heading level of every line the selection touches.
    pub fn set_heading(&mut self, level: u8) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let selection = self.selection.range();
        let edit = self.document.set_heading(selection, level)?;
        self.apply_recording(edit)
    }

    /// Wraps the selection in `prefix` and `suffix`, e.g. `**` for bold.
    pub fn wrap_selection(&mut self, prefix: &str, suffix: &str) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let selection = self.selection.range();
        let edit = self.document.wrap_selection(selection, prefix, suffix)?;
        self.apply_recording(edit)
    }

    /// Toggles an inline format as one undoable edit, retaining selection direction.
    pub fn toggle_inline_mark(&mut self, format: crate::InlineFormat) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let reversed = self.selection.anchor() > self.selection.head();
        let edit = self
            .document
            .toggle_inline_mark(self.selection.range(), format)?;
        self.apply_recording(edit)?;
        if reversed {
            let range = self.selection.range();
            self.selection = Selection::new(range.end, range.start);
            self.history
                .update_last_selection(self.selection.anchor(), self.selection.head());
        }
        Ok(())
    }

    /// Toggles a line prefix such as `> ` or `- ` on every selected line.
    pub fn toggle_line_prefix(&mut self, prefix: &str) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let selection = self.selection.range();
        let edit = self.document.toggle_line_prefix(selection, prefix)?;
        self.apply_recording(edit)
    }

    /// Replaces a single match range and records it in undo history.
    ///
    /// This is the unguarded form: it trusts `range` to still spell the match.
    /// Callers that cached the range earlier — a find panel does — must use
    /// [`replace_match_guarded`](Self::replace_match_guarded) instead, because
    /// the document may have changed under the cached range.
    pub fn replace_match(
        &mut self,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let edit = crate::replace_single_match(self.source(), range, replacement)
            .ok_or(SessionError::Source(crate::EditError::InvalidRange))?;
        self.apply_recording(edit)
    }

    /// Replaces a match only if the bytes at `range` are still `expected`.
    ///
    /// A cached match range goes stale the moment the user edits before it. The
    /// audit's repro cached `4..7` for `cat`, typed `X` at the document start,
    /// then replaced: the unguarded path wrote over bytes that now spelled
    /// `cat` shifted by one, producing `XoneDOGt two`.
    ///
    /// Refusing is the safe answer. The caller re-runs the search and retries, so
    /// the body is never damaged by a stale range.
    pub fn replace_match_guarded(
        &mut self,
        range: Range<usize>,
        expected: &str,
        replacement: &str,
    ) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if self.source().get(range.clone()) != Some(expected) {
            return Err(SessionError::StaleMatch);
        }
        let edit = crate::replace_single_match(self.source(), range, replacement)
            .ok_or(SessionError::Source(crate::EditError::InvalidRange))?;
        self.apply_recording(edit)
    }

    /// Replaces all matches with `replacement` in one undoable step.
    pub fn replace_all(
        &mut self,
        query: &str,
        replacement: &str,
        options: &crate::FindOptions,
    ) -> Result<usize, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let matches = crate::find_matches(self.source(), query, options);
        if matches.is_empty() {
            return Ok(0);
        }
        let count = matches.len();
        let edit = crate::replace_all_matches(self.source(), &matches, replacement)
            .ok_or(SessionError::Source(crate::EditError::InvalidRange))?;
        self.apply_recording(edit)?;
        Ok(count)
    }

    /// Wraps non-empty selections or handles smart auto-pairing / skip-over when typing brackets.
    pub fn try_wrap_pair(&mut self, text: &str) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if self.selection.is_collapsed() {
            let head = self.selection.head();
            // Skip-over closing brackets
            if matches!(text, ")" | "]" | "}") {
                if self.source().get(head..head + text.len()) == Some(text) {
                    self.set_caret(head + text.len());
                    return Ok(true);
                }
                return Ok(false);
            }
            // Auto-closing brackets
            let pair = match text {
                "(" => Some(("(", ")")),
                "[" => Some(("[", "]")),
                "{" => Some(("{", "}")),
                _ => None,
            };
            if let Some((open, close)) = pair {
                let rest = self.source().get(head..).unwrap_or("");
                let should_pair = rest.is_empty()
                    || rest.starts_with(|c: char| c.is_whitespace() || c.is_ascii_punctuation());
                if should_pair {
                    self.apply_recording(SourceEdit {
                        range: head..head,
                        replacement: format!("{open}{close}"),
                        selection_after: head + open.len()..head + open.len(),
                    })?;
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        let (prefix, suffix) = match text {
            "*" => ("*", "*"),
            "_" => ("_", "_"),
            "`" => ("`", "`"),
            "~" => ("~~", "~~"),
            "[" => ("[", "]"),
            "(" => ("(", ")"),
            "\"" => ("\"", "\""),
            "'" => ("'", "'"),
            "{" => ("{", "}"),
            "<" => ("<", ">"),
            _ => return Ok(false),
        };
        self.wrap_selection(prefix, suffix)?;
        Ok(true)
    }

    /// Pastes `url` as a Markdown link `[selected](url)` if a non-empty selection exists.
    ///
    /// Both halves are escaped. Without it the produced link does not mean what
    /// the user asked for, and the damage is silent — the text is inserted, it
    /// just points somewhere else:
    ///
    /// * a `]` in the selection closes the link text early, so selecting `a]b`
    ///   produced `[a]b](https://…)`, whose link text is `a` and whose `b]` became
    ///   ordinary text;
    /// * a `)` in the URL closes the destination early, so
    ///   `https://example.com/a)` produced `[plain](https://example.com/a))`,
    ///   which parses back as `https://example.com/a` — a different address.
    ///
    /// A backslash escapes both, and it is the only escape that works here:
    /// percent-encoding the destination would change which URL is opened rather
    /// than how it is written down. Measured: `\(`, `\)`, `\<`, `\>` and `\\`
    /// in the destination, and `\[`, `\]`, `\\` in the text, all parse back
    /// exactly.
    pub fn paste_smart_link(&mut self, url: &str) -> Result<bool, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        if self.selection.is_collapsed() || !crate::is_valid_url(url) {
            return Ok(false);
        }
        let selected = self.selected_text().to_string();
        let markdown_link = format!(
            "[{}]({})",
            escape_markdown(&selected, LINK_TEXT_SPECIALS),
            escape_markdown(url.trim(), LINK_DESTINATION_SPECIALS)
        );
        let range = self.selection.range();
        let end = range.start + markdown_link.len();
        self.apply_recording(SourceEdit {
            range,
            replacement: markdown_link,
            selection_after: end..end,
        })?;
        Ok(true)
    }
}
