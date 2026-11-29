//! Undo and redo.
//!
//! History stores source edits, not document snapshots: a long typing run costs
//! one entry per transaction rather than a copy of the document per keystroke.

use std::ops::Range;

use crate::SourceEdit;
use crate::session::EditorSession;
use crate::session::Selection;
use crate::session::command::SessionError;

/// An undo record stores only the changed slice and selection state.
#[derive(Clone, Debug)]
struct HistoryStep {
    range: Range<usize>,
    removed: String,
    inserted: String,
    before_anchor: usize,
    before_head: usize,
    after_anchor: usize,
    after_head: usize,
}

#[derive(Debug)]
pub(super) struct History {
    undos: Vec<HistoryStep>,
    redos: Vec<HistoryStep>,
    limit: usize,
    joined_end: Option<usize>,
}

impl History {
    pub(super) fn new(limit: usize) -> Self {
        Self {
            undos: Vec::new(),
            redos: Vec::new(),
            limit,
            joined_end: None,
        }
    }
    fn continues_at(&self, at: usize) -> bool {
        self.joined_end == Some(at)
    }
    fn push(&mut self, step: HistoryStep, joins_previous: bool, allows_join: bool, ends_at: usize) {
        if self.limit == 0 {
            return;
        }
        if joins_previous && let Some(previous) = self.undos.last_mut() {
            previous.inserted.push_str(&step.inserted);
            previous.after_anchor = step.after_anchor;
            previous.after_head = step.after_head;
        } else {
            if self.undos.len() == self.limit {
                self.undos.remove(0);
            }
            self.undos.push(step);
        }
        self.redos.clear();
        self.joined_end = allows_join.then_some(ends_at);
    }
    fn undo(&mut self) -> Option<HistoryStep> {
        self.joined_end = None;
        let step = self.undos.pop()?;
        if self.redos.len() == self.limit {
            self.redos.remove(0);
        }
        self.redos.push(step.clone());
        Some(step)
    }
    fn redo(&mut self) -> Option<HistoryStep> {
        self.joined_end = None;
        let step = self.redos.pop()?;
        if self.undos.len() == self.limit {
            self.undos.remove(0);
        }
        self.undos.push(step.clone());
        Some(step)
    }
    pub(super) fn clear(&mut self) {
        self.undos.clear();
        self.redos.clear();
        self.joined_end = None;
    }
    pub(super) fn can_undo(&self) -> bool {
        !self.undos.is_empty()
    }
    pub(super) fn can_redo(&self) -> bool {
        !self.redos.is_empty()
    }
    /// Ends the run a new edit could be joined into.
    ///
    /// A caret move is a boundary: typing after it is a separate undo step even
    /// when it continues at the same offset.
    pub(super) fn end_join(&mut self) {
        self.joined_end = None;
    }

    pub(super) fn update_last_selection(&mut self, anchor: usize, head: usize) {
        if let Some(step) = self.undos.last_mut() {
            step.after_anchor = anchor;
            step.after_head = head;
        }
    }
}

/// Maximum number of changed slices retained for undo and redo.
pub(super) const HISTORY_LIMIT: usize = 200;

impl EditorSession {
    /// Whether there is an edit to undo.
    pub fn can_undo(&self) -> bool {
        self.history.can_undo()
    }

    /// Whether there is an undone edit to redo.
    pub fn can_redo(&self) -> bool {
        self.history.can_redo()
    }

    /// Reverts the last edit, returning whether anything changed.
    pub fn undo(&mut self) -> bool {
        if self.readonly {
            return false;
        }
        let Some(step) = self.history.undo() else {
            return false;
        };
        let start = step.range.start;
        let selection_after =
            step.before_anchor.min(step.before_head)..step.before_anchor.max(step.before_head);
        if self
            .apply(SourceEdit {
                range: start..start + step.inserted.len(),
                replacement: step.removed,
                selection_after,
            })
            .is_err()
        {
            return false;
        }
        self.selection = Selection::new(step.before_anchor, step.before_head);
        true
    }

    /// Reapplies the last undone edit, returning whether anything changed.
    pub fn redo(&mut self) -> bool {
        if self.readonly {
            return false;
        }
        let Some(step) = self.history.redo() else {
            return false;
        };
        let start = step.range.start;
        let selection_after =
            step.after_anchor.min(step.after_head)..step.after_anchor.max(step.after_head);
        if self
            .apply(SourceEdit {
                range: start..start + step.removed.len(),
                replacement: step.inserted,
                selection_after,
            })
            .is_err()
        {
            return false;
        }
        self.selection = Selection::new(step.after_anchor, step.after_head);
        true
    }

    /// Applies `edit`, recording its inverse only if it lands. Recording after
    /// validation avoids phantom undo steps and preserves redo on failure.
    pub(super) fn apply_recording(&mut self, edit: SourceEdit) -> Result<(), SessionError> {
        self.apply_recording_joining(edit, false)
    }

    /// Applies an edit. Single-character typing starts a burst that consecutive
    /// insertions at its end can continue, including when the first character
    /// replaced a selection.
    pub(super) fn apply_recording_joining(
        &mut self,
        edit: SourceEdit,
        typing: bool,
    ) -> Result<(), SessionError> {
        if self.readonly {
            return Err(SessionError::ReadOnly);
        }
        let at = edit.range.start;
        let ends_at = edit.selection_after.end;
        let before = HistoryStep {
            range: edit.range.clone(),
            removed: self
                .source()
                .get(edit.range.clone())
                .ok_or(SessionError::Source(crate::EditError::InvalidRange))?
                .to_string(),
            inserted: edit.replacement.clone(),
            before_anchor: self.selection.anchor(),
            before_head: self.selection.head(),
            after_anchor: edit.selection_after.start,
            after_head: edit.selection_after.end,
        };
        let joins = typing && edit.range.is_empty() && self.history.continues_at(at);
        self.apply(edit)?;
        self.history.push(before, joins, typing, ends_at);
        self.history
            .update_last_selection(self.selection.anchor(), self.selection.head());
        Ok(())
    }
}
