//! What dropping files onto the window should do, and how to say it.
//!
//! macOS hands the app a list of paths; deciding what they mean is separate from
//! carrying the action out, so the rule lives here and the workspace performs it.
//! A drop is a small gesture with an obvious intent: a document opens, pictures
//! are inserted, and anything else is refused rather than guessed at.
//!
//! The same classification answers the question the *hover* asks — "what will
//! happen if I let go here?" — so the banner shown while the files are in flight
//! cannot disagree with what the drop then does.

use std::path::PathBuf;

/// What a drop asked for.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DropAction {
    /// A document to open.
    OpenDocument(PathBuf),
    /// Pictures to copy into the assets folder and insert at the caret.
    InsertImages(Vec<PathBuf>),
    /// Nothing the editor can act on.
    Ignore,
}

/// Image extensions the editor can hand to the renderer.
const IMAGE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];

/// Whether `path` looks like an image this editor can insert.
pub(crate) fn is_image(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|extension| IMAGE_EXTENSIONS.contains(&extension.as_str()))
}

/// Classifies the paths the system reported for one drop.
///
/// A document in the list wins over pictures: opening the file the user dropped
/// onto the window is the intent that must not be lost, and the ordinary case is
/// a single document anyway. Several documents open the first one, because the
/// window shows one document at a time in front and opening five would leave the
/// user guessing which.
pub(crate) fn classify(paths: &[PathBuf]) -> DropAction {
    if let Some(document) = paths.iter().find(|path| crate::document::is_markdown(path)) {
        return DropAction::OpenDocument(document.clone());
    }
    let images: Vec<PathBuf> = paths
        .iter()
        .filter(|path| is_image(path))
        .cloned()
        .collect();
    if images.is_empty() {
        return DropAction::Ignore;
    }
    DropAction::InsertImages(images)
}

/// What the banner says while files are held over the window.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct DropHint {
    /// The line the banner shows.
    pub(crate) label: String,
    /// Whether letting go here does something.
    pub(crate) accepts: bool,
}

/// The banner for a drag of `paths` over the window.
///
/// Named after the file rather than after the action: "Open notes.md" tells the
/// user which document the window is about to switch to, which a bare "Open"
/// does not. Refusals name what would have worked, because a banner that only says
/// "no" leaves the user guessing what to drag instead.
pub(crate) fn hint(paths: &[PathBuf]) -> DropHint {
    match classify(paths) {
        DropAction::OpenDocument(path) => DropHint {
            label: format!("Open {}", name(&path)),
            accepts: true,
        },
        DropAction::InsertImages(images) => {
            let label = match images.as_slice() {
                [one] => format!("Insert {}", name(one)),
                many => format!("Insert {} pictures", many.len()),
            };
            DropHint {
                label,
                accepts: true,
            }
        }
        DropAction::Ignore => DropHint {
            label: "Drop a Markdown document or a picture".to_owned(),
            accepts: false,
        },
    }
}

/// A path's file name, or the whole path when it has none.
fn name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn a_dropped_document_opens() {
        assert_eq!(
            classify(&paths(&["/tmp/notes.md"])),
            DropAction::OpenDocument(PathBuf::from("/tmp/notes.md"))
        );
    }

    #[test]
    fn dropped_pictures_are_inserted() {
        assert_eq!(
            classify(&paths(&["/tmp/a.png", "/tmp/b.jpg"])),
            DropAction::InsertImages(paths(&["/tmp/a.png", "/tmp/b.jpg"]))
        );
    }

    #[test]
    fn a_document_wins_over_pictures() {
        assert_eq!(
            classify(&paths(&["/tmp/a.png", "/tmp/notes.md"])),
            DropAction::OpenDocument(PathBuf::from("/tmp/notes.md"))
        );
    }

    #[test]
    fn anything_else_is_ignored() {
        assert_eq!(classify(&paths(&["/tmp/archive.zip"])), DropAction::Ignore);
        assert_eq!(classify(&[]), DropAction::Ignore);
    }

    #[test]
    fn a_document_banner_names_the_file() {
        assert_eq!(
            hint(&paths(&["/tmp/notes.md"])),
            DropHint {
                label: "Open notes.md".to_owned(),
                accepts: true,
            }
        );
    }

    #[test]
    fn a_picture_banner_names_one_file_or_counts_several() {
        assert_eq!(hint(&paths(&["/tmp/a.png"])).label, "Insert a.png");
        assert_eq!(
            hint(&paths(&["/tmp/a.png", "/tmp/b.png"])).label,
            "Insert 2 pictures"
        );
    }

    #[test]
    fn a_refusal_says_what_would_work() {
        let hint = hint(&paths(&["/tmp/archive.zip"]));
        assert!(!hint.accepts);
        assert_eq!(hint.label, "Drop a Markdown document or a picture");
    }
}
