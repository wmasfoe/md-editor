//! The command and error vocabulary the session speaks.
//!
//! A host names an intent; the session decides what it means. Keeping the
//! vocabulary here is what lets a menu, a keystroke and a test reach the same
//! behaviour.

use std::ops::Range;

use crate::EditError;

/// Why an edit did not apply.
///
/// The source-level failures come from [`inkpoint_editor_core`]; a read-only
/// document is this crate's own rule, so it stays here rather than widening the
/// core contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionError {
    /// The document rejects edits.
    ReadOnly,
    /// The edit could not be applied to the source.
    Source(EditError),
    /// A cached match range no longer holds the bytes it was found at.
    ///
    /// Separate from `Source(InvalidRange)` because it is not a caller bug: the
    /// document legitimately changed since the match was found, and the right
    /// response is to re-run the search rather than report a malformed edit.
    StaleMatch,
}

/// A renderer-independent user editing intent.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EditorIntent {
    Insert(String),
    DeleteBackward,
    DeleteForward,
    Replace { range: Range<usize>, text: String },
}

/// The committed source change caused by a dispatched intent.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorDelta {
    pub replaced: Range<usize>,
    pub inserted: String,
    pub selection: Range<usize>,
    pub revision: u64,
}

impl From<EditError> for SessionError {
    fn from(error: EditError) -> Self {
        Self::Source(error)
    }
}

impl std::fmt::Display for SessionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ReadOnly => formatter.write_str("The document is read-only."),
            Self::Source(error) => error.fmt(formatter),
            Self::StaleMatch => formatter
                .write_str("The document changed since this match was found; search again."),
        }
    }
}

impl std::error::Error for SessionError {}

/// A formatting command a host menu or shortcut can invoke.
///
/// These are the operations a Markdown editor exposes on its toolbar. Keeping
/// them here rather than in the view means the menu, the shortcuts and any
/// future surface all name the same set.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EditorCommand {
    /// Wrap the selection in `**`.
    ToggleBold,
    /// Wrap the selection in `*`.
    ToggleItalic,
    /// Wrap the selection in backticks.
    ToggleInlineCode,
    /// Wrap the selection in `~~`.
    ToggleStrikethrough,
    /// Toggle a `> ` prefix on every selected line.
    ToggleQuote,
    /// Toggle a `- ` prefix on every selected line.
    ToggleBulletList,
    /// Toggle a `1. ` prefix on every selected line.
    ToggleOrderedList,
    /// Toggle a `- [ ] ` prefix on every selected line.
    ToggleTaskList,
    /// Set every selected line to a heading of this level (1-6).
    Heading(u8),
    /// Insert a table body row above the caret's row.
    TableInsertRowAbove,
    /// Insert a table body row below the caret's row.
    TableInsertRowBelow,
    /// Delete the caret's body row.
    TableDeleteRow,
    /// Insert a column to the left of the caret's column.
    TableInsertColumnLeft,
    /// Insert a column to the right of the caret's column.
    TableInsertColumnRight,
    /// Delete the caret's column.
    TableDeleteColumn,
    TableMoveRowUp,
    TableMoveRowDown,
    TableMoveColumnLeft,
    TableMoveColumnRight,
    TableSoftBreak,
    /// Set the caret column's alignment.
    TableSetAlignment(crate::table_edit::TableAlignment),
}
