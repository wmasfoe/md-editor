//! The editable surface: document state, caret and selection, and the
//! operations that change the Markdown.
//!
//! gpui-kit renders the document and reports geometry. This module owns what
//! the renderer deliberately leaves to the host: which byte range is selected,
//! where the caret sits, and how a command rewrites the source.
//!
//! Offsets here are UTF-8 byte offsets into the Markdown source, matching both
//! this crate's document model and the leaf geometry gpui-kit reports.
//!
//! The session is split by concern next to this file: `command` is the
//! vocabulary, `selection` the caret pair, `history` undo and redo,
//! `composition` the IME projection, and `editing`, `format`, `list` and
//! `table` the command groups. All of them extend the same `EditorSession`, so
//! a command never copies the document or the selection across a boundary.

mod command;
mod composition;
mod editing;
mod format;
mod history;
mod list;
mod selection;
mod table;

#[cfg(test)]
mod tests;

pub use command::{EditorCommand, EditorDelta, EditorIntent, SessionError};
pub use selection::Selection;

use std::borrow::Cow;
use std::ops::Range;

use unicode_segmentation::UnicodeSegmentation;

use self::history::{HISTORY_LIMIT, History};
use crate::text::normalize_offset;
use crate::{MarkdownDocument, SourceEdit};

pub fn previous_grapheme(source: &str, offset: usize) -> usize {
    let offset = normalize_offset(source, offset, false);
    source[..offset]
        .grapheme_indices(true)
        .next_back()
        .map_or(0, |(i, _)| i)
}

pub fn next_grapheme(source: &str, offset: usize) -> usize {
    let offset = normalize_offset(source, offset, true);
    source[offset..]
        .graphemes(true)
        .next()
        .map_or(source.len(), |g| offset + g.len())
}

/// Escapes `text` so every character in `specials` is taken literally.
///
/// Borrows when nothing needs escaping, so the common case (an ordinary URL)
/// does not allocate.
fn escape_markdown<'a>(text: &'a str, specials: &[char]) -> Cow<'a, str> {
    if !text.contains(specials) {
        return Cow::Borrowed(text);
    }
    let mut escaped = String::with_capacity(text.len() + 4);
    for ch in text.chars() {
        if specials.contains(&ch) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    Cow::Owned(escaped)
}

/// Characters that would end or restructure the *text* of a link.
///
/// Only `\`, `[` and `]`. A `]` closes the text early and a `[` opens a second
/// one; a `\` has to be doubled or it would escape whatever follows. Everything
/// else is legal there, and escaping more would put backslashes into the visible
/// text for no reason.
const LINK_TEXT_SPECIALS: &[char] = &['\\', '[', ']'];

/// Characters that would end, restructure, or *re-decode* the destination.
///
/// `)` ends the destination, `(` starts a nested one, `<` and `>` would make it
/// look angle-bracketed, and `\` has to be doubled or it would escape the next
/// character.
///
/// `&` belongs here for a different reason: an unescaped `&` starts a character
/// reference, so the parser rewrites the destination. Measured:
/// `https://example.com/?a=1&amp;b=2` parsed back as `...?a=1&b=2`, `...?q=x&lt;y`
/// as `...?q=x<y`, and `...?q=&#65;` as `...?q=A` — three different URLs than the
/// one the user copied. Escaping the `&` makes all three round-trip.
const LINK_DESTINATION_SPECIALS: &[char] = &['\\', '(', ')', '<', '>', '&'];

/// An editable Markdown document with a caret and selection.
pub struct EditorSession {
    document: MarkdownDocument,
    selection: Selection,
    revision: u64,
    readonly: bool,
    history: History,
    composition: Option<Composition>,
    parsed_blocks: Option<Vec<crate::SourceBlock>>,
}

#[derive(Clone, Debug)]
pub(super) struct Composition {
    pub(super) range: Range<usize>,
    pub(super) text: String,
    pub(super) selected: Range<usize>,
}

impl EditorSession {
    /// Opens `source` with a caret at the start.
    pub fn new(source: impl Into<String>) -> Self {
        Self {
            document: MarkdownDocument::new(source),
            selection: Selection::caret(0),
            revision: 0,
            readonly: false,
            history: History::new(HISTORY_LIMIT),
            composition: None,
            parsed_blocks: None,
        }
    }

    /// The current Markdown source.
    pub fn source(&self) -> &str {
        self.document.source()
    }

    /// A revision counter that changes on every applied edit.
    ///
    /// Hosts use it to detect that an async result (an AI suggestion, an image
    /// insert) no longer matches the document it was computed against.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// The current selection.
    pub fn selection(&self) -> &Selection {
        &self.selection
    }

    /// Whether the document rejects edits.
    pub fn is_readonly(&self) -> bool {
        self.readonly
    }

    /// Sets whether the document rejects edits.
    pub fn set_readonly(&mut self, readonly: bool) {
        self.readonly = readonly;
    }

    /// Replaces the whole document, keeping the caret inside the new source.
    ///
    /// Used when a file is opened or reloaded from disk. The caret is clamped
    /// rather than preserved by meaning, because the two documents share no
    /// offsets.
    pub fn replace_source(&mut self, source: impl Into<String>) {
        self.document = MarkdownDocument::new(source);
        let len = self.document.source().len();
        self.selection = Selection::caret(normalize_offset(
            self.document.source(),
            self.selection.head().min(len),
            false,
        ));
        self.composition = None;
        self.parsed_blocks = None;
        self.revision = self.revision.wrapping_add(1);
        // The history belongs to the document that was open. Keeping it would
        // let undo restore the previous file's text into this one.
        self.history.clear();
    }

    /// Replaces the whole document as one undoable step.
    ///
    /// Used when the content changes but the *document identity* does not: a
    /// draft restore is the case that matters. `replace_source` is the wrong
    /// tool there because it clears history, which is correct for opening a
    /// different file and destructive for restoring a draft: the audit found
    /// `Cmd+Z` unable to recover edits the user had just made.
    ///
    /// Recording the replacement as a single whole-document edit keeps both
    /// texts reachable: undo returns to what was on screen before the restore,
    /// redo returns to the draft.
    pub fn replace_source_undoable(
        &mut self,
        source: impl Into<String>,
        caret: Option<usize>,
    ) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let replacement = source.into();
        if replacement == self.document.source() {
            // Nothing to record; still honour the requested caret.
            if let Some(caret) = caret {
                self.set_caret(caret);
            }
            return Ok(());
        }
        let len = replacement.len();
        let caret = caret
            .map(|caret| normalize_offset(&replacement, caret.min(len), false))
            .unwrap_or_else(|| {
                normalize_offset(&replacement, self.selection.head().min(len), false)
            });
        let edit = SourceEdit {
            range: 0..self.document.source().len(),
            replacement,
            selection_after: caret..caret,
        };
        self.apply_recording(edit)
    }

    /// Moves the caret to `offset`, clamped to the source length.
    pub fn set_caret(&mut self, offset: usize) {
        self.set_selection(offset, offset);
    }

    /// Sets the selection, clamped to the source length.
    pub fn set_selection(&mut self, anchor: usize, head: usize) {
        let source = self.document.source();
        let selection = Selection::new(
            normalize_offset(source, anchor, false),
            normalize_offset(source, head, false),
        );
        if selection != self.selection {
            self.selection = selection;
            self.history.end_join();
        }
    }

    /// Applies an editing intent and reports the committed source delta.
    pub fn dispatch(&mut self, intent: EditorIntent) -> Result<Option<EditorDelta>, SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let (range, replacement, typing) = match intent {
            EditorIntent::Insert(text) => {
                let range = self.selection.range();
                if let Some(text) = self.with_trailing_paragraph_break(&range, &text) {
                    (range, text, false)
                } else {
                    let typing = text.graphemes(true).count() == 1;
                    (
                        range.clone(),
                        self.normalize_table_cell_text(&range, &text),
                        typing,
                    )
                }
            }
            EditorIntent::DeleteBackward => {
                let range = self.selection.range();
                let target = if range.is_empty() {
                    previous_grapheme(self.source(), range.start)..range.start
                } else {
                    range
                };
                (target, String::new(), false)
            }
            EditorIntent::DeleteForward => {
                let range = self.selection.range();
                let target = if range.is_empty() {
                    range.start..next_grapheme(self.source(), range.start)
                } else {
                    range
                };
                (target, String::new(), false)
            }
            EditorIntent::Replace { range, text } => (range, text, false),
        };
        if range.is_empty() && replacement.is_empty() {
            return Ok(None);
        }
        let replaced = range.clone();
        let inserted = replacement.clone();
        let caret = range.start + replacement.len();
        self.apply_recording_joining(
            SourceEdit {
                range,
                replacement,
                selection_after: caret..caret,
            },
            typing,
        )?;
        Ok(Some(EditorDelta {
            replaced,
            inserted,
            selection: caret..caret,
            revision: self.revision,
        }))
    }

    /// Applies `edit` and records it in history.
    pub fn apply_edit(&mut self, edit: SourceEdit) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        self.apply_recording(edit)
    }

    /// Applies `edit` and moves the caret to the edit's own selection.
    pub(super) fn apply(&mut self, edit: SourceEdit) -> Result<(), SessionError> {
        let selection_after = edit.selection_after.clone();
        self.document = self.document.apply(&edit)?;
        self.selection = Selection::new(
            normalize_offset(self.document.source(), selection_after.start, false),
            normalize_offset(self.document.source(), selection_after.end, false),
        );
        self.revision = self.revision.wrapping_add(1);
        self.parsed_blocks = None;
        Ok(())
    }

    /// The selected text, or an empty string for a bare caret.
    pub fn selected_text(&self) -> &str {
        let range = self.selection.range();
        self.document.source().get(range).unwrap_or_default()
    }
}
