//! When an edit is written back without being asked.
//!
//! Autosave is off by default: a document that silently rewrites itself is a
//! surprise, and the manual flow already has hot-exit behind it. When it is on,
//! the rule is "write after the typing stops" rather than "write on every
//! keystroke", so a burst of edits costs one write instead of one per character.

use std::time::Duration;

/// How long the editor has to be quiet before an autosave write.
///
/// Long enough to cover a pause between words, short enough that closing the
/// window right after typing does not lose the sentence.
pub(crate) const IDLE_DELAY: Duration = Duration::from_secs(2);

/// Whether this state should produce an autosave.
///
/// A document that was never saved has no path to write to, a clean buffer has
/// nothing to write, and an active composition is not finished text — writing
/// then would persist a half-typed word and, on some platforms, race the input
/// method.
pub(crate) fn is_due(enabled: bool, has_path: bool, dirty: bool, composing: bool) -> bool {
    enabled && has_path && dirty && !composing
}

/// What a firing autosave timer should do.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AutosaveStep {
    /// The document still owes this write.
    Write,
    /// Another write is in flight; ask again after another quiet window.
    /// Dropping it here would leave the document dirty with nothing scheduled.
    Rearm,
    /// A newer edit superseded this timer, or the document was closed.
    Cancel,
}

/// Decides a timer's fate against the tab that owns the document.
///
/// `armed` is the generation captured when the timer was set, `current` the same
/// tab's generation now (`None` when that document is no longer open).
pub(crate) fn step(armed: u64, current: Option<u64>, busy: bool) -> AutosaveStep {
    match current {
        Some(current) if current != armed => AutosaveStep::Cancel,
        Some(_) if busy => AutosaveStep::Rearm,
        Some(_) => AutosaveStep::Write,
        None => AutosaveStep::Cancel,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_timer_writes_while_its_document_has_not_been_edited_again() {
        assert_eq!(step(3, Some(3), false), AutosaveStep::Write);
    }

    #[test]
    fn a_newer_edit_cancels_the_older_timer() {
        assert_eq!(step(3, Some(4), false), AutosaveStep::Cancel);
    }

    #[test]
    fn a_closed_document_cancels_its_timer() {
        assert_eq!(step(3, None, false), AutosaveStep::Cancel);
    }

    #[test]
    fn a_busy_window_re_arms_instead_of_losing_the_save() {
        assert_eq!(step(3, Some(3), true), AutosaveStep::Rearm);
    }

    #[test]
    fn autosave_is_off_unless_it_is_turned_on() {
        assert!(!is_due(false, true, true, false), "default is off");
    }

    #[test]
    fn a_saved_and_unchanged_document_is_left_alone() {
        assert!(!is_due(true, true, false, false));
    }

    #[test]
    fn an_untitled_document_has_nowhere_to_write() {
        assert!(!is_due(true, false, true, false));
    }

    #[test]
    fn a_finished_composition_is_needed_before_writing() {
        assert!(!is_due(true, true, true, true), "composing");
    }

    #[test]
    fn a_dirty_saved_document_with_autosave_on_is_due() {
        assert!(is_due(true, true, true, false));
    }
}
