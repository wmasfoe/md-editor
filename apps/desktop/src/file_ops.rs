//! File operations the sidebar performs on the open folder.
//!
//! Everything here is path arithmetic plus one filesystem call, so the rules are
//! testable without a window: what a name may contain, what counts as a
//! conflict, and what a failed removal reports. The UI decides *when* to ask;
//! this module decides *what* is allowed, and says why it refused.
//!
//! Deletion goes to the system Trash rather than unlinking: the tree is a view of
//! the user's real folder, and an operation that cannot be undone from Finder is
//! too sharp an edge for a stray click.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Why an operation did not happen.
#[derive(Debug)]
pub(crate) enum FileOpError {
    /// The typed name cannot be a file name here.
    InvalidName(&'static str),
    /// Something already has that name.
    AlreadyExists(PathBuf),
    /// Nothing is at that path.
    Missing(PathBuf),
    /// The filesystem refused the operation.
    Io(io::Error),
}

impl FileOpError {
    /// A sentence the status line or the dialog can show as-is.
    pub(crate) fn message(&self) -> String {
        match self {
            Self::InvalidName(reason) => (*reason).to_owned(),
            Self::AlreadyExists(path) => format!("{} already exists.", file_name(path)),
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

/// Checks a name the user typed.
///
/// A name is one path component: separators are refused rather than silently
/// creating a nested path, and a leading dot is refused because the tree hides
/// dotfiles — a file the user just created must not vanish from the sidebar.
fn checked_name(name: &str) -> Result<&str, FileOpError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(FileOpError::InvalidName("A name is required."));
    }
    if name == "." || name == ".." {
        return Err(FileOpError::InvalidName("\".\" and \"..\" are not names."));
    }
    if name.contains(['/', '\\', '\0']) {
        return Err(FileOpError::InvalidName(
            "A name cannot contain a path separator.",
        ));
    }
    if name.starts_with('.') {
        return Err(FileOpError::InvalidName(
            "Hidden files are not shown in the tree.",
        ));
    }
    Ok(name)
}

/// The file name a new document gets, defaulting to Markdown.
///
/// A name with no extension becomes `name.md`; anything with an extension is kept
/// as typed, because a folder of notes may legitimately hold a `.txt`.
fn document_name(name: &str) -> String {
    if Path::new(name).extension().is_some() {
        name.to_owned()
    } else {
        format!("{name}.md")
    }
}

/// Refuses `path` when something is already there.
fn available(path: PathBuf) -> Result<PathBuf, FileOpError> {
    if path.exists() {
        return Err(FileOpError::AlreadyExists(path));
    }
    Ok(path)
}

/// Creates an empty document in `dir` and returns its path.
pub(crate) fn create_document(dir: &Path, name: &str) -> Result<PathBuf, FileOpError> {
    let path = available(dir.join(document_name(checked_name(name)?)))?;
    // `create_new` is the atomic form of "only if absent": a second writer that
    // won the race becomes a conflict instead of truncating their file.
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(_) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            Err(FileOpError::AlreadyExists(path))
        }
        Err(error) => Err(FileOpError::Io(error)),
    }
}

/// Creates a directory in `dir` and returns its path.
pub(crate) fn create_directory(dir: &Path, name: &str) -> Result<PathBuf, FileOpError> {
    let path = available(dir.join(checked_name(name)?))?;
    match fs::create_dir(&path) {
        Ok(()) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            Err(FileOpError::AlreadyExists(path))
        }
        Err(error) => Err(FileOpError::Io(error)),
    }
}

/// Renames `path` inside its own folder, returning the new path.
///
/// Renaming to the current name is a no-op rather than an error: a user who
/// confirms without editing the field should not see a failure.
pub(crate) fn rename(path: &Path, name: &str) -> Result<PathBuf, FileOpError> {
    let name = checked_name(name)?;
    let target = path.with_file_name(name);
    if target == path {
        return Ok(target);
    }
    let target = available(target)?;
    match fs::rename(path, &target) {
        Ok(()) => Ok(target),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Err(FileOpError::Missing(path.to_path_buf()))
        }
        Err(error) => Err(FileOpError::Io(error)),
    }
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
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> tempfile::TempDir {
        tempfile::tempdir().expect("a temporary folder")
    }

    #[test]
    fn a_new_document_defaults_to_markdown() {
        let dir = workspace();
        let path = create_document(dir.path(), "notes").expect("creates");
        assert_eq!(path.file_name().unwrap(), "notes.md");
        assert_eq!(fs::read_to_string(&path).unwrap(), "");
    }

    #[test]
    fn a_new_document_keeps_an_explicit_extension() {
        let dir = workspace();
        let path = create_document(dir.path(), "notes.txt").expect("creates");
        assert_eq!(path.file_name().unwrap(), "notes.txt");
    }

    #[test]
    fn a_second_document_with_the_same_name_is_refused() {
        let dir = workspace();
        let first = create_document(dir.path(), "notes").expect("creates");
        match create_document(dir.path(), "notes") {
            Err(FileOpError::AlreadyExists(path)) => assert_eq!(path, first),
            other => panic!("expected a conflict, got {other:?}"),
        }
    }

    #[test]
    fn a_name_has_to_be_one_visible_component() {
        let dir = workspace();
        for name in ["", "   ", ".", "..", "a/b", "a\\b", ".hidden"] {
            match create_document(dir.path(), name) {
                Err(FileOpError::InvalidName(_)) => {}
                other => panic!("{name:?} should be refused, got {other:?}"),
            }
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn trimming_leaves_a_usable_name() {
        let dir = workspace();
        let path = create_document(dir.path(), "  spaced  ").expect("creates");
        assert_eq!(path.file_name().unwrap(), "spaced.md");
    }

    #[test]
    fn a_new_directory_is_created_empty() {
        let dir = workspace();
        let path = create_directory(dir.path(), "assets").expect("creates");
        assert!(path.is_dir());
        assert_eq!(fs::read_dir(&path).unwrap().count(), 0);
    }

    #[test]
    fn a_directory_does_not_overwrite_a_directory() {
        let dir = workspace();
        create_directory(dir.path(), "assets").expect("creates");
        assert!(matches!(
            create_directory(dir.path(), "assets"),
            Err(FileOpError::AlreadyExists(_))
        ));
    }

    #[test]
    fn a_document_does_not_overwrite_a_directory_of_its_own_name() {
        let dir = workspace();
        // `notes` is free as a folder name while `notes.md` is not.
        create_document(dir.path(), "notes").expect("creates notes.md");
        create_directory(dir.path(), "notes").expect("creates the folder");
        assert!(matches!(
            create_document(dir.path(), "notes.md"),
            Err(FileOpError::AlreadyExists(_))
        ));
    }

    #[test]
    fn renaming_keeps_the_content_and_the_folder() {
        let dir = workspace();
        let path = create_document(dir.path(), "before").expect("creates");
        fs::write(&path, "body").unwrap();

        let renamed = rename(&path, "after.txt").expect("renames");
        assert_eq!(renamed.parent(), path.parent());
        assert_eq!(renamed.file_name().unwrap(), "after.txt");
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(&renamed).unwrap(), "body");
    }

    #[test]
    fn renaming_onto_an_existing_name_is_refused() {
        let dir = workspace();
        let path = create_document(dir.path(), "one").expect("creates");
        create_document(dir.path(), "two").expect("creates");
        match rename(&path, "two.md") {
            Err(FileOpError::AlreadyExists(_)) => {}
            other => panic!("expected a conflict, got {other:?}"),
        }
        assert!(path.exists(), "the original is untouched");
    }

    #[test]
    fn renaming_to_the_same_name_changes_nothing() {
        let dir = workspace();
        let path = create_document(dir.path(), "same").expect("creates");
        let same = rename(&path, "same.md").expect("no-op");
        assert_eq!(same, path);
        assert!(path.exists());
    }

    #[test]
    fn renaming_something_that_is_gone_reports_it() {
        let dir = workspace();
        let path = dir.path().join("ghost.md");
        assert!(matches!(
            rename(&path, "other.md"),
            Err(FileOpError::Missing(_))
        ));
    }

    #[test]
    fn deleting_validates_before_removing() {
        let dir = workspace();
        let path = create_document(dir.path(), "kept").expect("creates");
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
        let dir = workspace();
        let path = dir.path().join("ghost.md");
        assert!(matches!(delete(&path), Err(FileOpError::Missing(_))));
    }

    #[test]
    fn a_failed_removal_is_reported_not_swallowed() {
        let dir = workspace();
        let path = create_document(dir.path(), "kept").expect("creates");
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
    fn names_are_readable_in_a_message() {
        assert_eq!(file_name(Path::new("/tmp/a/notes.md")), "notes.md");
        assert_eq!(current_name(Path::new("/tmp/a/notes.md")), "notes.md");
        assert_eq!(
            FileOpError::AlreadyExists(PathBuf::from("/tmp/a/notes.md")).message(),
            "notes.md already exists."
        );
        assert_eq!(
            FileOpError::Missing(PathBuf::from("/tmp/a/notes.md")).message(),
            "notes.md is no longer there."
        );
    }
}
