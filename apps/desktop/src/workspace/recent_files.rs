//! The documents opened recently, most recent first.
//!
//! Kept in a small file beside the session so the welcome screen can offer a way
//! back into yesterday's work. The list is bounded and de-duplicated, and an entry
//! whose file has gone is dropped rather than offered and then failing to open.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// How many documents to remember.
pub(crate) const LIMIT: usize = 10;

/// A bounded, most-recent-first list of document paths.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct RecentFiles {
    paths: Vec<PathBuf>,
}

impl RecentFiles {
    /// The remembered paths, most recent first.
    pub(crate) fn paths(&self) -> &[PathBuf] {
        &self.paths
    }

    /// Records `path` as the most recent document.
    ///
    /// Recording a path that is already known moves it to the front rather than
    /// duplicating it: the list is "what I was just working on", not a log.
    pub(crate) fn record(&mut self, path: PathBuf) {
        self.paths.retain(|known| known != &path);
        self.paths.insert(0, path);
        self.paths.truncate(LIMIT);
    }

    /// Drops entries whose file is no longer there.
    ///
    /// A document that was moved or deleted would otherwise stay on the welcome
    /// screen and fail when clicked.
    pub(crate) fn prune_missing(&mut self) {
        self.paths.retain(|path| path.exists());
    }

    /// Reads the list, falling back to empty when the file is missing or corrupt.
    pub(crate) fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    /// Writes the list, creating its folder if needed.
    pub(crate) fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let text = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        fs::write(path, text)
    }
}

/// Where the list lives.
pub(crate) fn recent_files_path() -> Option<PathBuf> {
    let root = crate::app_data::data_root()?;
    Some(crate::app_data::data_path(&root, "recent.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(name: &str) -> PathBuf {
        PathBuf::from("/tmp/notes").join(name)
    }

    #[test]
    fn the_most_recent_document_comes_first() {
        let mut recent = RecentFiles::default();
        recent.record(path("a.md"));
        recent.record(path("b.md"));
        assert_eq!(recent.paths(), [path("b.md"), path("a.md")]);
    }

    #[test]
    fn recording_a_known_document_moves_it_instead_of_duplicating_it() {
        let mut recent = RecentFiles::default();
        recent.record(path("a.md"));
        recent.record(path("b.md"));
        recent.record(path("a.md"));
        assert_eq!(recent.paths(), [path("a.md"), path("b.md")]);
    }

    #[test]
    fn the_list_stops_at_the_limit() {
        let mut recent = RecentFiles::default();
        for index in 0..(LIMIT + 5) {
            recent.record(path(&format!("{index}.md")));
        }
        assert_eq!(recent.paths().len(), LIMIT);
        assert_eq!(recent.paths()[0], path(&format!("{}.md", LIMIT + 4)));
    }

    #[test]
    fn a_document_that_is_gone_is_dropped() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let kept = dir.path().join("kept.md");
        let gone = dir.path().join("gone.md");
        fs::write(&kept, "text").unwrap();

        let mut recent = RecentFiles::default();
        recent.record(gone);
        recent.record(kept.clone());
        recent.prune_missing();
        assert_eq!(recent.paths(), [kept]);
    }

    #[test]
    fn the_list_survives_a_round_trip() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let file = dir.path().join("recent.json");
        let mut recent = RecentFiles::default();
        recent.record(path("a.md"));
        recent.record(path("b.md"));
        recent.save(&file).expect("saves");

        assert_eq!(RecentFiles::load(&file), recent);
    }

    #[test]
    fn a_missing_or_corrupt_file_reads_as_empty() {
        let dir = tempfile::tempdir().expect("a temporary folder");
        let missing = dir.path().join("nope.json");
        assert!(RecentFiles::load(&missing).paths().is_empty());

        let corrupt = dir.path().join("recent.json");
        fs::write(&corrupt, "not json").unwrap();
        assert!(RecentFiles::load(&corrupt).paths().is_empty());
    }
}
