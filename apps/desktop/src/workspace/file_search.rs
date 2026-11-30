//! Finding text across the folder that is open.
//!
//! The search walks the same tree the sidebar shows and applies the same skips, so
//! what it finds and what the user can see agree. Two bounds keep it usable on a
//! real checkout: generated folders are never entered, and a file too large to be
//! a document is not read at all.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Directory names whose contents are never searched.
const SKIPPED: [&str; 3] = ["node_modules", "target", "dist"];

/// Files larger than this are not searched.
///
/// A Markdown document that big is not a document anyone is writing; reading it
/// would cost seconds for a result the user will never scroll to.
pub(crate) const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// How many matches one search reports at most.
///
/// A phrase in a big folder can match thousands of times; the first screenful is
/// what a reader acts on, and an unbounded list would cost more than it gives.
pub(crate) const MAX_HITS: usize = 200;

/// One match, located well enough to jump to it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Hit {
    pub(crate) path: PathBuf,
    /// One-based line number, as the editor counts lines.
    pub(crate) line: usize,
    /// The line's text, trimmed, for the result list.
    pub(crate) preview: String,
}

/// Every Markdown document under `root`, skipping generated folders.
pub(crate) fn documents(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    collect(root, &mut found);
    found
}

fn collect(directory: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        // An unreadable directory is a folder the search cannot see; skipping it is
        // better than failing the whole search.
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.as_encoded_bytes().starts_with(b".")
            || SKIPPED.iter().any(|skipped| name == *skipped)
        {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        // Symlinks are not followed: they can escape the folder or form a loop.
        if kind.is_dir() {
            collect(&path, found);
        } else if kind.is_file() && crate::document::is_markdown(&path) {
            found.push(path);
        }
    }
}

/// Matches of `query` under `root`, in path then line order.
///
/// Case-insensitive, because a writer looking for a phrase rarely remembers its
/// capitalisation. An empty query matches nothing rather than every line.
pub(crate) fn search(root: &Path, query: &str, limit: usize) -> Vec<Hit> {
    if query.trim().is_empty() || limit == 0 {
        return Vec::new();
    }
    let needle = query.to_lowercase();
    let mut hits = Vec::new();
    let mut paths = documents(root);
    paths.sort();
    for path in paths {
        if hits.len() >= limit {
            break;
        }
        let Some(text) = read_document(&path) else {
            continue;
        };
        for (index, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(Hit {
                    path: path.clone(),
                    line: index + 1,
                    preview: line.trim().to_owned(),
                });
                if hits.len() >= limit {
                    break;
                }
            }
        }
    }
    hits
}

/// Reads a document, or `None` when it is too large or not read as text.
fn read_document(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() > MAX_FILE_BYTES {
        return None;
    }
    match fs::read_to_string(path) {
        Ok(text) => Some(text),
        // A file that is not UTF-8 is not a document this editor can show.
        Err(error) if error.kind() == io::ErrorKind::InvalidData => None,
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("a temporary folder");
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::create_dir(dir.path().join("node_modules")).unwrap();
        fs::write(dir.path().join("a.md"), "alpha\nbeta\nALPHA again\n").unwrap();
        fs::write(dir.path().join("sub/b.md"), "gamma\nalpha here\n").unwrap();
        fs::write(dir.path().join("notes.txt"), "alpha\n").unwrap();
        fs::write(dir.path().join("node_modules/skip.md"), "alpha\n").unwrap();
        dir
    }

    #[test]
    fn documents_are_markdown_under_the_root_and_nothing_generated() {
        let dir = fixture();
        let mut found: Vec<String> = documents(dir.path())
            .into_iter()
            .map(|path| {
                path.strip_prefix(dir.path())
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        found.sort();
        assert_eq!(found, ["a.md", "sub/b.md"]);
    }

    #[test]
    fn matches_report_the_file_and_the_one_based_line() {
        let dir = fixture();
        let hits = search(dir.path(), "alpha", 10);
        let summary: Vec<(String, usize)> = hits
            .iter()
            .map(|hit| {
                (
                    hit.path.file_name().unwrap().to_string_lossy().into_owned(),
                    hit.line,
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                ("a.md".to_owned(), 1),
                ("a.md".to_owned(), 3),
                ("b.md".to_owned(), 2),
            ],
            "both files, in path order, with the matching lines"
        );
        assert_eq!(hits[2].preview, "alpha here");
    }

    #[test]
    fn matching_ignores_case_and_an_empty_query_matches_nothing() {
        let dir = fixture();
        assert_eq!(search(dir.path(), "ALPHA", 10).len(), 3);
        assert!(search(dir.path(), "   ", 10).is_empty());
    }

    #[test]
    fn the_result_count_is_bounded() {
        let dir = fixture();
        assert_eq!(search(dir.path(), "alpha", 2).len(), 2);
    }

    #[test]
    fn a_file_too_large_to_be_a_document_is_skipped() {
        let dir = fixture();
        let big = dir.path().join("big.md");
        let padding = "x".repeat((MAX_FILE_BYTES + 1) as usize);
        fs::write(&big, format!("alpha\n{padding}\n")).unwrap();

        let hits = search(dir.path(), "alpha", 10);
        assert!(
            hits.iter().all(|hit| hit.path != big),
            "the oversized file was not read"
        );
    }

    #[test]
    fn a_file_that_is_not_utf8_is_skipped() {
        let dir = fixture();
        fs::write(dir.path().join("binary.md"), [0xff, 0xfe, 0x00]).unwrap();
        let hits = search(dir.path(), "alpha", 10);
        assert_eq!(hits.len(), 3, "the binary file contributed nothing");
    }

    #[test]
    fn an_unreadable_directory_does_not_fail_the_search() {
        let dir = fixture();
        let mut found = Vec::new();
        collect(&dir.path().join("does-not-exist"), &mut found);
        assert!(found.is_empty());
    }
}
