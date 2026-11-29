//! What dropping files onto the window should do.
//!
//! macOS hands the app a list of paths; deciding what they mean is separate from
//! carrying the action out, so the rule lives here and the workspace performs it.
//! A drop is a small gesture with an obvious intent: a document opens, pictures
//! are inserted, and anything else is refused rather than guessed at.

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
            classify(&paths(&["/tmp/a.png", "/tmp/b.JPG"])),
            DropAction::InsertImages(paths(&["/tmp/a.png", "/tmp/b.JPG"]))
        );
    }

    #[test]
    fn a_document_wins_over_pictures_in_the_same_drop() {
        assert_eq!(
            classify(&paths(&["/tmp/a.png", "/tmp/notes.md"])),
            DropAction::OpenDocument(PathBuf::from("/tmp/notes.md"))
        );
    }

    #[test]
    fn only_the_first_document_opens() {
        assert_eq!(
            classify(&paths(&["/tmp/one.md", "/tmp/two.md"])),
            DropAction::OpenDocument(PathBuf::from("/tmp/one.md"))
        );
    }

    #[test]
    fn anything_else_is_refused() {
        assert_eq!(
            classify(&paths(&["/tmp/archive.zip", "/tmp/song.mp3"])),
            DropAction::Ignore
        );
        assert_eq!(classify(&[]), DropAction::Ignore);
    }

    #[test]
    fn image_detection_ignores_case_and_needs_an_extension() {
        assert!(is_image(std::path::Path::new("/tmp/a.PNG")));
        assert!(!is_image(std::path::Path::new("/tmp/png")));
        assert!(!is_image(std::path::Path::new("/tmp/a.pdf")));
    }
}
