//! The folder the sidebar shows: scanning it, and what a row points at.
//!
//! The tree is a view of the user's real folder, so the scan has to agree with
//! what Finder shows while staying usable in a code checkout: every directory
//! and file is listed, but dotfiles and build output are left out, and an empty
//! directory still appears — otherwise a folder the user just created would look
//! like the operation failed.
//!
//! Rows carry their kind as well as their path: a Markdown file opens in the
//! editor, anything else is a real file the sidebar only shows, and a directory
//! is a place to put new files.

use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use gpui_kit::{SharedString, component::tree::TreeItem};

use crate::document::is_markdown;

/// What a tree row points at.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EntryKind {
    /// A directory that can hold other entries.
    Directory,
    /// A file the editor opens.
    Markdown,
    /// Any other file: an image, a stylesheet, a PDF.
    Other,
}

/// One scanned entry and the rows below it.
pub(crate) struct FolderEntry {
    path: PathBuf,
    kind: EntryKind,
    children: Vec<Self>,
}

/// A scanned folder, ready to become a tree.
pub(crate) struct FolderTree {
    /// The folder that was scanned.
    pub(crate) path: PathBuf,
    /// The root row, already expanded.
    pub(crate) root: TreeItem,
    /// Where each row points, keyed by row id.
    pub(crate) rows: HashMap<SharedString, (PathBuf, EntryKind)>,
}

impl FolderEntry {
    /// Scans `path` and everything under it.
    pub(crate) fn scan(path: PathBuf) -> io::Result<Self> {
        let path = path.canonicalize()?;
        let children = scan_children(&path)?;
        Ok(Self {
            path,
            kind: EntryKind::Directory,
            children,
        })
    }

    /// Turns the scan into one tree and the id-to-path map a click needs.
    pub(crate) fn into_tree(self) -> FolderTree {
        let mut rows = HashMap::new();
        let path = self.path.clone();
        let root = self.into_item(&mut rows).expanded(true);
        FolderTree { path, root, rows }
    }

    fn into_item(self, rows: &mut HashMap<SharedString, (PathBuf, EntryKind)>) -> TreeItem {
        let label = self.path.file_name().unwrap_or(self.path.as_os_str());
        let id: SharedString = self.path.to_string_lossy().into_owned().into();
        rows.insert(id.clone(), (self.path.clone(), self.kind));
        let node = TreeItem::new(id, label.to_string_lossy().into_owned());
        if self.kind == EntryKind::Directory {
            return node
                .children(self.children.into_iter().map(|child| child.into_item(rows)))
                .expanded(false);
        }
        node
    }

    /// The path this entry sits at, for tests.
    #[cfg(test)]
    fn path(&self) -> &Path {
        &self.path
    }

    /// The rows below this entry, for tests.
    #[cfg(test)]
    fn children(&self) -> &[Self] {
        &self.children
    }

    /// This entry's kind, for tests.
    #[cfg(test)]
    fn kind(&self) -> EntryKind {
        self.kind
    }
}

/// Directory names whose contents are never worth showing in a sidebar.
///
/// These are the trees a checkout fills with thousands of generated files; a
/// scan that walked them would take seconds and bury the documents.
const SKIPPED: [&str; 3] = ["node_modules", "target", "dist"];

/// Lists `root`: directories first, then files, each by path.
fn scan_children(root: &Path) -> io::Result<Vec<FolderEntry>> {
    let mut directories = Vec::new();
    let mut files = Vec::new();

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.as_encoded_bytes().starts_with(b".") || SKIPPED.iter().any(|part| name == *part) {
            continue;
        }

        let kind = entry.file_type()?;
        let path = entry.path();
        // Use entry types so symlinks never escape the selected root or form loops.
        if kind.is_dir() {
            let children = scan_children(&path)?;
            directories.push(FolderEntry {
                path,
                kind: EntryKind::Directory,
                children,
            });
        } else if kind.is_file() {
            files.push(FolderEntry {
                kind: if is_markdown(&path) {
                    EntryKind::Markdown
                } else {
                    EntryKind::Other
                },
                path,
                children: Vec::new(),
            });
        }
    }

    directories.sort_by(|left, right| left.path.cmp(&right.path));
    files.sort_by(|left, right| left.path.cmp(&right.path));
    directories.extend(files);
    Ok(directories)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(dir.path().join("assets")).unwrap();
        fs::create_dir(dir.path().join("empty")).unwrap();
        fs::create_dir(dir.path().join("node_modules")).unwrap();
        fs::create_dir(dir.path().join("target")).unwrap();
        fs::write(dir.path().join("a.md"), "# a").unwrap();
        fs::write(dir.path().join("b.png"), "png").unwrap();
        fs::write(dir.path().join(".hidden.md"), "# hidden").unwrap();
        fs::write(dir.path().join("notes.txt"), "text").unwrap();
        dir
    }

    fn scan(dir: &Path) -> FolderEntry {
        FolderEntry::scan(dir.to_path_buf()).expect("scans")
    }

    #[test]
    fn directories_come_before_files() {
        let dir = fixture();
        let entry = scan(dir.path());
        let kinds: Vec<EntryKind> = entry.children().iter().map(|child| child.kind()).collect();
        let first_file = kinds.iter().position(|kind| *kind != EntryKind::Directory);
        assert_eq!(first_file, Some(2), "assets and empty come first");
        assert!(
            kinds[first_file.unwrap()..]
                .iter()
                .all(|kind| *kind != EntryKind::Directory),
            "no directory after a file"
        );
    }

    #[test]
    fn every_visible_file_is_listed_with_its_kind() {
        let dir = fixture();
        let entry = scan(dir.path());
        let files: Vec<(String, EntryKind)> = entry
            .children()
            .iter()
            .filter(|child| child.kind() != EntryKind::Directory)
            .map(|child| {
                (
                    child
                        .path()
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                    child.kind(),
                )
            })
            .collect();
        assert_eq!(
            files,
            vec![
                ("a.md".to_owned(), EntryKind::Markdown),
                ("b.png".to_owned(), EntryKind::Other),
                ("notes.txt".to_owned(), EntryKind::Other),
            ]
        );
    }

    #[test]
    fn an_empty_directory_still_appears() {
        let dir = fixture();
        let entry = scan(dir.path());
        assert!(
            entry
                .children()
                .iter()
                .any(|child| child.path().ends_with("empty")),
            "a folder the user just made must not vanish"
        );
    }

    #[test]
    fn dotfiles_and_build_output_are_left_out() {
        let dir = fixture();
        let entry = scan(dir.path());
        let names: Vec<String> = entry
            .children()
            .iter()
            .map(|child| {
                child
                    .path()
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        for skipped in [".hidden.md", "node_modules", "target"] {
            assert!(!names.contains(&skipped.to_owned()), "{skipped} was listed");
        }
    }

    #[test]
    fn the_tree_maps_every_row_to_its_path_and_kind() {
        let dir = fixture();
        let tree = scan(dir.path()).into_tree();
        assert_eq!(tree.rows.len(), 6, "root, assets, empty, a, b, notes");

        let (path, kind) = tree
            .rows
            .values()
            .find(|(path, _)| path.ends_with("a.md"))
            .expect("the document is mapped");
        assert_eq!(path.file_name().unwrap(), "a.md");
        assert_eq!(*kind, EntryKind::Markdown);

        let (_, kind) = tree
            .rows
            .values()
            .find(|(path, _)| path.ends_with("b.png"))
            .expect("the image is mapped");
        assert_eq!(*kind, EntryKind::Other);

        assert_eq!(
            tree.root.children.len(),
            5,
            "assets, empty, a.md, b.png, notes.txt"
        );
    }
}
