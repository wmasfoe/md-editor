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

#[cfg(test)]
mod tests {
    use super::*;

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
