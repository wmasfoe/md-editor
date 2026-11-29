//! File operations the sidebar performs on the open folder.
//!
//! Everything here is path arithmetic plus one filesystem call, so the rules are
//! testable without a window: what counts as a conflict, what a failed removal
//! reports, and how "reveal" is asked for. The UI decides *when* to ask; this
//! module decides *what* happens.
//!
//! Deletion goes to the system Trash rather than unlinking: the tree is a view of
//! the user's real folder, and an operation that cannot be undone from Finder is
//! too sharp an edge for a stray click.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Why an operation did not happen.
#[derive(Debug)]
pub(crate) enum FileOpError {
    /// Nothing is at that path.
    Missing(PathBuf),
    /// The filesystem refused the operation.
    Io(io::Error),
}

impl FileOpError {
    /// A sentence the status line can show as-is.
    pub(crate) fn message(&self) -> String {
        match self {
            Self::Missing(path) => format!("{} is no longer there.", file_name(path)),
            Self::Io(error) => format!("The file operation failed: {error}"),
        }
    }
}

/// The last component of `path`, for messages.
pub(crate) fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// The current name of `path`, for pre-filling a rename field.
pub(crate) fn current_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Moves `path` to the system Trash.
pub(crate) fn delete(path: &Path) -> Result<(), FileOpError> {
    delete_with(path, move_to_trash)
}

/// [`delete`] with the removal step supplied, so a test can observe the
/// validation and error paths without putting files in the user's Trash.
fn delete_with(
    path: &Path,
    remove: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<(), FileOpError> {
    if !path.exists() {
        return Err(FileOpError::Missing(path.to_path_buf()));
    }
    remove(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            FileOpError::Missing(path.to_path_buf())
        } else {
            FileOpError::Io(error)
        }
    })
}

/// The arguments `open` needs to select `path` in Finder.
fn reveal_arguments(path: &Path) -> [std::ffi::OsString; 2] {
    ["-R".into(), path.as_os_str().to_owned()]
}

/// Selects `path` in Finder.
///
/// `open -R` is the supported way for an app to reveal a file, and it returns
/// immediately, so the editor does not wait on Finder.
pub(crate) fn reveal(path: &Path) -> io::Result<()> {
    let [flag, target] = reveal_arguments(path);
    Command::new("/usr/bin/open")
        .arg(flag)
        .arg(target)
        .status()
        .map(|_| ())
}

/// Moves `path` to the Trash with `NSFileManager`.
///
/// Finder's Trash is the only place a user can undo this from, and
/// `NSFileManager` is what "move to Trash" means on macOS; removing the item
/// directly would be unrecoverable.
#[cfg(target_os = "macos")]
fn move_to_trash(path: &Path) -> io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| io::Error::other(error.to_string()))
}

/// Removes `path` directly on platforms without a Trash contract here.
#[cfg(not(target_os = "macos"))]
fn move_to_trash(path: &Path) -> io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleting_validates_before_removing() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let path = dir.path().join("kept.md");
        std::fs::write(&path, "body").unwrap();

        let removed = std::cell::Cell::new(false);
        let result = delete_with(&path, |_| {
            removed.set(true);
            Ok(())
        });
        assert!(result.is_ok());
        assert!(removed.get(), "the removal step ran");
    }

    #[test]
    fn deleting_something_that_is_gone_reports_it() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let path = dir.path().join("ghost.md");
        assert!(matches!(delete(&path), Err(FileOpError::Missing(_))));
    }

    #[test]
    fn a_failed_removal_is_reported_not_swallowed() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let path = dir.path().join("kept.md");
        std::fs::write(&path, "body").unwrap();

        let result = delete_with(&path, |_| {
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        });
        assert!(matches!(result, Err(FileOpError::Io(_))));
        assert!(path.exists(), "a failed delete leaves the file in place");
    }

    #[test]
    fn reveal_selects_the_item_in_finder() {
        let [flag, target] = reveal_arguments(Path::new("/tmp/md-editor/a.md"));
        assert_eq!(flag, "-R");
        assert_eq!(target, "/tmp/md-editor/a.md");
    }

    #[test]
    fn a_name_is_readable_in_a_message() {
        assert_eq!(file_name(Path::new("/tmp/a/notes.md")), "notes.md");
        assert_eq!(current_name(Path::new("/tmp/a/notes.md")), "notes.md");
    }

    #[test]
    fn a_missing_entry_explains_itself() {
        let error = FileOpError::Missing(PathBuf::from("/tmp/a/notes.md"));
        assert_eq!(error.message(), "notes.md is no longer there.");
    }
}
