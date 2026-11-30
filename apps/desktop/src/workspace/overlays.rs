//! Which surface a dismissal key closes.
//!
//! Escape is the key people press to get out of a dialog. Each overlay also has a
//! Cancel button, but a panel that only a mouse can close reads as stuck. The
//! order is decided here, away from the widgets, so it can be stated and tested
//! rather than inferred from the order of some `if`s.

/// A surface drawn over the document.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Overlay {
    /// The frontmatter editor.
    Frontmatter,
    /// The cross-file search results.
    SearchResults,
    /// The dialog that names a new or renamed entry.
    NamePrompt,
}

/// What is currently open, topmost first.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct OpenOverlays {
    pub(crate) frontmatter: bool,
    pub(crate) search_results: bool,
    pub(crate) name_prompt: bool,
}

/// The overlay a dismissal closes, if any is open.
///
/// Topmost first, matching the paint order: the surface the user can see is the
/// one that goes. The name dialog is last because it is modal — it takes the
/// keyboard, so Escape reaches this code only after the dialog's own field has
/// declined to consume it.
pub(crate) fn next_to_dismiss(open: OpenOverlays) -> Option<Overlay> {
    if open.frontmatter {
        Some(Overlay::Frontmatter)
    } else if open.search_results {
        Some(Overlay::SearchResults)
    } else if open.name_prompt {
        Some(Overlay::NamePrompt)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_open_dismisses_nothing() {
        assert_eq!(next_to_dismiss(OpenOverlays::default()), None);
    }

    #[test]
    fn each_overlay_closes_on_its_own() {
        assert_eq!(
            next_to_dismiss(OpenOverlays {
                frontmatter: true,
                ..Default::default()
            }),
            Some(Overlay::Frontmatter)
        );
        assert_eq!(
            next_to_dismiss(OpenOverlays {
                search_results: true,
                ..Default::default()
            }),
            Some(Overlay::SearchResults)
        );
        assert_eq!(
            next_to_dismiss(OpenOverlays {
                name_prompt: true,
                ..Default::default()
            }),
            Some(Overlay::NamePrompt)
        );
    }

    #[test]
    fn the_topmost_overlay_goes_first() {
        let all = OpenOverlays {
            frontmatter: true,
            search_results: true,
            name_prompt: true,
        };
        assert_eq!(next_to_dismiss(all), Some(Overlay::Frontmatter));

        // With the frontmatter closed, the results are next.
        let rest = OpenOverlays {
            frontmatter: false,
            ..all
        };
        assert_eq!(next_to_dismiss(rest), Some(Overlay::SearchResults));
    }
}
