use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::file_commands::{
    path_utils::strip_verbatim_prefix,
    workspace_access::{open_for_inspection, opened_path},
};
use crate::file_identity::{file_id, FileId};

/// Record both the selected entry and the file it resolves to. Ancestor identities
/// let a directory mutation cover descendants addressed through another alias.
#[derive(Debug, Deserialize, Serialize)]
pub(in crate::file_commands) struct Route {
    pub(super) names: Vec<PathBuf>,
    pub(super) ancestors: Vec<(PathBuf, FileId)>,
    pub(super) identity: Option<FileId>,
    pub(in crate::file_commands) is_dir: bool,
    #[serde(skip)]
    pins: Vec<File>,
}

/// An IPC protection can arrive before its native registration or outlive its
/// current route. Keep the requested name even when its alias cannot be opened.
pub(in crate::file_commands) struct ProtectedPath<'a> {
    requested: &'a Path,
    captured: Option<Route>,
}

impl<'a> ProtectedPath<'a> {
    pub(in crate::file_commands) fn capture(requested: &'a Path) -> io::Result<Self> {
        if !requested.is_absolute() || requested.file_name().is_none() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            requested,
            captured: Route::inspect(requested).ok(),
        })
    }

    pub(in crate::file_commands) fn overlaps(&self, target: &Route, descendants: bool) -> bool {
        target.overlaps_name(self.requested, descendants)
            || self
                .captured
                .as_ref()
                .is_some_and(|captured| target.overlaps(captured, descendants))
    }

    pub(in crate::file_commands) fn overlaps_current(&self, target: &Route) -> bool {
        self.overlaps(target, false)
            || Route::inspect(self.requested).is_ok_and(|current| target.overlaps(&current, false))
    }
}

impl PartialEq for Route {
    fn eq(&self, other: &Self) -> bool {
        self.names == other.names
            && self.ancestors == other.ancestors
            && self.identity == other.identity
            && self.is_dir == other.is_dir
    }
}

impl Route {
    pub(in crate::file_commands) fn inspect(path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let selected = resolve_parent(parent)?.join(name);
        let opened = match fs::symlink_metadata(path) {
            Ok(_) => Some(open_for_inspection(path)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let mut names = vec![strip_verbatim_prefix(&selected)];
        let mut pins = Vec::new();
        let (identity, is_dir) = if let Some(file) = opened {
            let metadata = file.metadata()?;
            if !metadata.is_file() && !metadata.is_dir() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let resolved = strip_verbatim_prefix(&opened_path(&file)?);
            if !names.contains(&resolved) {
                names.push(resolved);
            }
            let id = file_id(&file)?;
            retain_identity(&mut pins, file);
            (Some(id), metadata.is_dir())
        } else {
            (None, false)
        };
        let mut ancestors = Vec::new();
        for name in &names {
            for parent in name.ancestors().skip(1) {
                // The same resolved ancestor can occur in both chains.
                if !ancestors.iter().any(|(seen, _)| seen == parent) {
                    if let Some(directory) = open_directory(parent)? {
                        ancestors.push((parent.to_path_buf(), file_id(&directory)?));
                        retain_identity(&mut pins, directory);
                    }
                }
            }
        }
        Ok(Self {
            names,
            ancestors,
            identity,
            is_dir,
            pins,
        })
    }

    pub(super) fn take_pins(&mut self) -> Vec<File> {
        std::mem::take(&mut self.pins)
    }

    pub(in crate::file_commands) fn still_current(&self, path: &Path) -> io::Result<()> {
        if Self::inspect(path)? == *self {
            return Ok(());
        }
        Err(io::Error::other("target-identity-changed"))
    }

    pub(in crate::file_commands) fn is_present(&self) -> bool {
        self.identity.is_some()
    }

    pub(in crate::file_commands) fn same_identity(&self, other: &Self) -> bool {
        self.identity.is_some() && self.identity == other.identity
    }

    pub(super) fn overlaps(&self, protected: &Self, descendants: bool) -> bool {
        (self.identity.is_some() && self.identity == protected.identity)
            || protected
                .names
                .iter()
                .any(|name| self.overlaps_name(name, descendants))
            || (descendants
                && protected
                    .ancestors
                    .iter()
                    .any(|(_, id)| self.identity == Some(*id)))
    }

    pub(super) fn overlaps_name(&self, protected: &Path, descendants: bool) -> bool {
        let protected = name_key(&strip_verbatim_prefix(protected));
        self.names.iter().any(|target| {
            let key = name_key(target);
            key == protected || (descendants && Path::new(&protected).starts_with(Path::new(&key)))
        })
    }

    /// The selected directory entry, excluding the referent of a symbolic link.
    pub(super) fn same_entry(&self, other: &Self) -> bool {
        self.names
            .first()
            .zip(other.names.first())
            .is_some_and(|(left, right)| name_key(left) == name_key(right))
    }
}

// Windows can require the target handle to be closed for an atomic replacement.
// NTFS file identities already include a sequence number when an index is reused.
fn retain_identity(pins: &mut Vec<File>, file: File) {
    #[cfg(unix)]
    pins.push(file);
    #[cfg(windows)]
    let _ = (pins, file);
}

fn resolve_parent(path: &Path) -> io::Result<PathBuf> {
    if let Some(directory) = open_directory(path)? {
        return opened_path(&directory);
    }
    let name = path.file_name().ok_or(io::ErrorKind::NotFound)?;
    let parent = path.parent().ok_or(io::ErrorKind::NotFound)?;
    Ok(resolve_parent(parent)?.join(name))
}

fn open_directory(path: &Path) -> io::Result<Option<File>> {
    match open_for_inspection(path) {
        Ok(directory) if directory.metadata()?.is_dir() => Ok(Some(directory)),
        Ok(_) => Err(io::ErrorKind::InvalidInput.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => match fs::symlink_metadata(path) {
            // A dangling link is unsafe to treat as a creatable directory.
            Ok(_) => Err(error),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        },
        Err(error) => Err(error),
    }
}

pub(super) fn name_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(any(target_os = "macos", windows))]
    return text.to_lowercase();
    #[cfg(not(any(target_os = "macos", windows)))]
    text.into_owned()
}
