//! Link activation: what a modifier-click asks the host to open.

use super::TypesetView;

/// What a click on a link asked for.
///
/// The editor decides *what* the target is; the host decides what to do about
/// it. A fragment resolves inside the editor and never reaches the host, so this
/// only carries destinations that need host capabilities.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkAction {
    /// Open a whitelisted external URL.
    External(String),
    /// Open a local resource or document, resolved against the active document.
    Local(String),
    /// The click landed in a link but the target must not be opened.
    /// Carries the destination so the host can report it without opening.
    Refused(String),
}

/// Emitted when a modifier-click asks to open a link's target.
#[derive(Clone, Debug)]
pub struct LinkActivated {
    pub action: LinkAction,
}

impl gpui_kit::EventEmitter<LinkActivated> for TypesetView {}

/// Whether a link target belongs to the system opener rather than this document.
///
/// A bare fragment (`#heading`, or just `#`) addresses the document being edited, so
/// handing it to `App::open_url` sends a non-URL to LaunchServices — measured as a
/// modal `应用程序无法打开。-50` on every anchor click. Everything else keeps going to
/// the system opener as before.
pub(super) fn opens_externally(target: &str) -> bool {
    !target.is_empty() && !target.starts_with('#')
}

#[cfg(test)]
mod link_open_tests {
    use super::opens_externally;

    #[test]
    fn a_bare_fragment_is_never_handed_to_the_system() {
        for target in ["#123", "#", "#中文标题"] {
            assert!(
                !opens_externally(target),
                "{target:?} addresses this document"
            );
        }
        assert!(!opens_externally(""), "an empty target is not openable");
    }

    #[test]
    fn real_targets_still_go_to_the_system() {
        for target in [
            "https://example.com/a",
            "mailto:a@b.c",
            "./notes.md",
            "/abs/path.md",
        ] {
            assert!(opens_externally(target), "{target:?} leaves the editor");
        }
    }
}
