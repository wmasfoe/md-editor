//! The right-click menu on a folder-tree row.
//!
//! The same operations exist in the File menu, but they act on the *selected* row,
//! which is not the row under the pointer: reaching for the menu bar also moves the
//! pointer away from the thing you meant. Offering them where the row is makes the
//! target unambiguous.
//!
//! Which operations a row can take is decided by [`actions_for`], a plain function
//! over the entry's kind, so the rule is stated once and can be checked without a
//! window.

use crate::folder::EntryKind;

/// An operation the context menu offers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EntryAction {
    /// Open the document in a tab.
    Open,
    /// Create a document in this row's folder.
    NewDocument,
    /// Create a folder in this row's folder.
    NewFolder,
    /// Rename the entry.
    Rename,
    /// Show the entry in Finder.
    Reveal,
    /// Move the entry to the Trash.
    Trash,
}

/// The operations offered for an entry of this kind.
///
/// A document can be opened and nothing else is unusual about it; a folder cannot
/// be opened as a document but is where new entries go; any other file is not the
/// editor's to change, so it is only shown and removed. Rename and Trash are
/// refused on the folder root: it is the tree's anchor, and the workspace has no
/// operation for replacing it.
pub(crate) fn actions_for(kind: EntryKind, is_root: bool) -> Vec<EntryAction> {
    let mut actions = Vec::new();
    if kind == EntryKind::Markdown {
        actions.push(EntryAction::Open);
    }
    // Every row can be the place a new entry goes, including a file: its folder is.
    actions.push(EntryAction::NewDocument);
    actions.push(EntryAction::NewFolder);
    if !is_root {
        actions.push(EntryAction::Rename);
    }
    actions.push(EntryAction::Reveal);
    if !is_root {
        actions.push(EntryAction::Trash);
    }
    actions
}

/// The label for an action.
pub(crate) fn label(action: EntryAction) -> &'static str {
    match action {
        EntryAction::Open => "Open",
        EntryAction::NewDocument => "New Document Here…",
        EntryAction::NewFolder => "New Folder Here…",
        EntryAction::Rename => "Rename…",
        EntryAction::Reveal => "Reveal in Finder",
        EntryAction::Trash => "Move to Trash",
    }
}

/// Whether a separator belongs before this action.
///
/// The menu reads as three groups: what the row is for, where new things go, and
/// what happens to the row itself. Separators come from that grouping rather than
/// from counting items, so a row that cannot be opened still starts a clean group.
pub(crate) fn separator_before(action: EntryAction) -> bool {
    matches!(action, EntryAction::NewDocument | EntryAction::Reveal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_can_be_opened_and_managed() {
        assert_eq!(
            actions_for(EntryKind::Markdown, false),
            vec![
                EntryAction::Open,
                EntryAction::NewDocument,
                EntryAction::NewFolder,
                EntryAction::Rename,
                EntryAction::Reveal,
                EntryAction::Trash,
            ]
        );
    }

    #[test]
    fn a_folder_offers_no_open() {
        let actions = actions_for(EntryKind::Directory, false);
        assert!(!actions.contains(&EntryAction::Open));
        assert!(actions.contains(&EntryAction::NewDocument));
        assert!(actions.contains(&EntryAction::Trash));
    }

    #[test]
    fn any_other_file_is_only_shown_and_removed() {
        let actions = actions_for(EntryKind::Other, false);
        assert!(!actions.contains(&EntryAction::Open), "not ours to edit");
        assert!(actions.contains(&EntryAction::Reveal));
        assert!(actions.contains(&EntryAction::Trash));
    }

    #[test]
    fn the_root_cannot_be_renamed_or_trashed() {
        for kind in [EntryKind::Directory, EntryKind::Markdown, EntryKind::Other] {
            let actions = actions_for(kind, true);
            assert!(!actions.contains(&EntryAction::Rename), "{kind:?} root");
            assert!(!actions.contains(&EntryAction::Trash), "{kind:?} root");
        }
    }

    #[test]
    fn every_action_has_a_label_and_no_two_share_one() {
        let all = [
            EntryAction::Open,
            EntryAction::NewDocument,
            EntryAction::NewFolder,
            EntryAction::Rename,
            EntryAction::Reveal,
            EntryAction::Trash,
        ];
        let labels: Vec<&str> = all.iter().map(|action| label(*action)).collect();
        assert!(labels.iter().all(|label| !label.is_empty()));
        let mut unique = labels.clone();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), labels.len(), "labels are distinct");
    }

    #[test]
    fn separators_open_the_groups_they_belong_to() {
        assert!(separator_before(EntryAction::NewDocument));
        assert!(separator_before(EntryAction::Reveal));
        assert!(!separator_before(EntryAction::Open));
        assert!(!separator_before(EntryAction::Rename));
    }
}
