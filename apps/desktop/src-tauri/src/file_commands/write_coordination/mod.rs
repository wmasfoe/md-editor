//! Coordinates document writes and destructive tree operations across app processes.

mod protection;
mod route;

use std::{
    collections::BTreeMap,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

use crate::file_identity::{file_id, FileId};
use crate::{
    document_sync::content_version,
    file_lock::{self as os_lock, open_lock},
};
#[allow(unused_imports)]
pub(crate) use protection::{
    __cmd__set_document_protection, __tauri_command_name_set_document_protection,
    set_document_protection,
};
use route::name_key;
pub(super) use route::{ProtectedPath, Route};

pub(super) struct Affected<'a> {
    pub(super) route: &'a Route,
    pub(super) descendants: bool,
}

pub(super) struct WriteGuard {
    root: PathBuf,
    locks: BTreeMap<String, File>,
    #[cfg(unix)]
    staged: Vec<File>,
}

impl WriteGuard {
    /// Order the complete set before taking any blocking lock. An operation on a
    /// directory takes the same keys exclusively that its descendants take shared.
    pub(super) fn acquire(targets: &[&Route]) -> io::Result<Self> {
        let root = coordination_root()?;
        let mut keys = BTreeMap::new();
        for route in targets {
            for (name, id) in &route.ancestors {
                keys.entry(path_key(name)).or_insert(false);
                keys.entry(identity_key(*id, true)).or_insert(false);
            }
            for name in &route.names {
                keys.insert(path_key(name), true);
            }
            if let Some(id) = route.identity {
                keys.insert(identity_key(id, route.is_dir), true);
            }
        }
        let mut locks = BTreeMap::new();
        for (key, exclusive) in keys {
            let file = open_lock(&root.join(&key), exclusive, true)?;
            locks.insert(key, file);
        }
        Ok(Self {
            root,
            locks,
            #[cfg(unix)]
            staged: Vec::new(),
        })
    }

    pub(super) fn protect_check(
        &self,
        targets: &[Affected<'_>],
        protected: &[ProtectedPath<'_>],
        owned_source: Option<(&str, &Route)>,
    ) -> io::Result<()> {
        if targets.iter().any(|target| {
            protected
                .iter()
                .any(|entry| entry.overlaps(target.route, target.descendants))
        }) {
            return Err(protection::protected_error());
        }
        protection::check_registry(&self.root, targets, owned_source)
    }

    /// Retain the new inode's lock through post-publish verification and rollback.
    /// It is acquired nonblocking since the existing locks are already held.
    pub(super) fn hold_staged_file(&mut self, file: &File) -> io::Result<()> {
        let key = identity_key(file_id(file)?, false);
        if let std::collections::btree_map::Entry::Vacant(entry) = self.locks.entry(key) {
            let lock = open_lock(&self.root.join(entry.key()), true, false)?;
            entry.insert(lock);
        }
        #[cfg(unix)]
        self.staged.push(file.try_clone()?);
        Ok(())
    }
}

fn path_key(path: &Path) -> String {
    lock_key("path", name_key(path).as_bytes())
}

fn identity_key(id: FileId, is_dir: bool) -> String {
    let kind = if is_dir { "dir" } else { "file" };
    lock_key(kind, format!("{}:{}", id.0, id.1).as_bytes())
}

fn lock_key(kind: &str, value: &[u8]) -> String {
    // Cap the number of permanent lock files. A collision serializes writes; the
    // full path/identity continues to decide whether either write is permitted.
    let hash = content_version(value);
    let suffix = hash
        .rsplit(':')
        .next()
        .expect("content version includes a hash");
    format!("{kind}-{}", &suffix[..6])
}

fn coordination_root() -> io::Result<PathBuf> {
    #[cfg(not(test))]
    let root = dirs::data_local_dir()
        .ok_or_else(|| io::Error::other("No user data directory for file coordination"))?
        .join("dev.md-editor.app")
        .join("file-coordination-v1");
    #[cfg(test)]
    let root = std::env::var_os("INKPOINT_COORDINATION_TEST_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::temp_dir().join(format!("inkpoint-coordination-{}", std::process::id()))
        });

    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&root)?;
    if !fs::symlink_metadata(&root)?.is_dir() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(root)
}

#[cfg(test)]
mod tests;
