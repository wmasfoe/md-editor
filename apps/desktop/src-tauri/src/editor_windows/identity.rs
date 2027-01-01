use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
};

use crate::file_identity::{file_id, FileId};

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OpenKind {
    Document,
    Workspace,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Locator {
    pub(crate) path: PathBuf,
    pub(crate) directory: bool,
}

impl Locator {
    pub(crate) fn document(path: PathBuf) -> Self {
        Self {
            path,
            directory: false,
        }
    }

    pub(crate) fn workspace(path: PathBuf) -> Self {
        Self {
            path,
            directory: true,
        }
    }

    pub(crate) fn inspect(&self) -> ResolvedPath {
        // An editor may still own a missing document. Keep its last path but do not
        // match an old hard-link identity once that path has stopped naming the file.
        self.resolve().unwrap_or_else(|_| ResolvedPath {
            path: self.path.clone(),
            id: None,
        })
    }

    pub(crate) fn resolve(&self) -> io::Result<ResolvedPath> {
        if !self.path.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Expected an absolute path",
            ));
        }
        let path = fs::canonicalize(&self.path)?;
        let metadata = fs::metadata(&path)?;
        if (self.directory && !metadata.is_dir()) || (!self.directory && !metadata.is_file()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Unexpected filesystem entry type",
            ));
        }
        Ok(ResolvedPath {
            id: inspect_id(&path, self.directory),
            path,
        })
    }

    pub(crate) fn snapshot(path: PathBuf, kind: OpenKind) -> Result<Self, String> {
        let mut locator = Self {
            path,
            directory: kind == OpenKind::Workspace,
        };
        if !locator.path.is_absolute() {
            return Err("Editor snapshot paths must be absolute".into());
        }
        if let Ok(resolved) = locator.resolve() {
            locator.path = resolved.path;
        }
        Ok(locator)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedPath {
    pub(crate) path: PathBuf,
    id: Option<FileId>,
}

impl ResolvedPath {
    pub(crate) fn same_entry(&self, other: &Self) -> bool {
        self.path == other.path || self.id.is_some_and(|id| Some(id) == other.id)
    }

    /// Require both freshly resolved paths to carry the same filesystem identity.
    pub(crate) fn same_identity(&self, other: &Self) -> bool {
        self.id.is_some() && self.id == other.id
    }
}

#[derive(Clone)]
pub(crate) struct OpenTarget {
    pub(crate) kind: OpenKind,
    pub(crate) locator: Locator,
    pub(crate) resolved: ResolvedPath,
    ancestors: Vec<ResolvedPath>,
}

impl OpenTarget {
    pub(crate) fn resolve(kind: OpenKind, path: PathBuf) -> Result<Self, String> {
        let mut locator = match kind {
            OpenKind::Document => Locator::document(path),
            OpenKind::Workspace => Locator::workspace(path),
        };
        let resolved = locator
            .resolve()
            .map_err(|error| format!("Could not resolve {}: {error}", locator.path.display()))?;
        if resolved.path.to_str().is_none() {
            return Err("This path cannot be represented in the editor".into());
        }
        locator.path.clone_from(&resolved.path);
        let ancestors = if kind == OpenKind::Document {
            resolved
                .path
                .ancestors()
                .skip(1)
                .map(|path| ResolvedPath {
                    id: inspect_id(path, true),
                    path: path.to_path_buf(),
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(Self {
            kind,
            locator,
            resolved,
            ancestors,
        })
    }

    pub(crate) fn workspace_distance(&self, workspace: &ResolvedPath) -> Option<usize> {
        // Ancestor identities also handle aliases with different case on case-insensitive
        // volumes. Counting from the document selects the innermost matching root.
        self.ancestors
            .iter()
            .position(|ancestor| ancestor.same_entry(workspace))
    }
}

fn inspect_id(path: &Path, directory: bool) -> Option<FileId> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        if directory {
            options.custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
        }
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "linux")]
        const O_NONBLOCK: i32 = 0o4000;
        #[cfg(target_os = "macos")]
        const O_NONBLOCK: i32 = 0x0004;
        // A path can be replaced with a FIFO between canonicalization and open.
        options.custom_flags(O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if (directory && metadata.is_dir()) || (!directory && metadata.is_file()) {
        file_id(&file).ok()
    } else {
        None
    }
}
