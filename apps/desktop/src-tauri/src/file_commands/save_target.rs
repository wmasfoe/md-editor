//! Identity protection for the main window's ordered save command.

mod atomic_entry;

use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use serde::Deserialize;

use crate::{
    document_sync::content_version,
    save_runtime::{SaveCommitResult, SaveWarning},
};

use super::{
    document::{temporary_save_path, write_save_temporary},
    path_utils::{path_to_string, strip_verbatim_prefix},
    workspace_access::{open_for_inspection, opened_path},
};
use atomic_entry::AtomicEntry;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrderedSaveContext {
    batch_id: u64,
    document_generation: u64,
    pub(super) source_path: Option<PathBuf>,
    protected_paths: Vec<PathBuf>,
    previous_confirmed_sequence: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FileId(u64, u64);

#[cfg(unix)]
fn file_id(file: &File) -> io::Result<FileId> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok(FileId(metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
fn file_id(file: &File) -> io::Result<FileId> {
    use std::{
        mem::MaybeUninit,
        os::windows::io::{AsRawHandle, RawHandle},
    };
    #[repr(C)]
    struct FileInformation {
        attributes: u32,
        times: [u32; 6],
        volume: u32,
        size: [u32; 2],
        link_count: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: RawHandle, info: *mut FileInformation) -> i32;
    }
    let mut info = MaybeUninit::uninit();
    // SAFETY: the handle is live and info points to storage for BY_HANDLE_FILE_INFORMATION.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the API initialized the complete structure on success.
    let info = unsafe { info.assume_init() };
    Ok(FileId(
        u64::from(info.volume),
        (u64::from(info.index_high) << 32) | u64::from(info.index_low),
    ))
}

struct Entry {
    path: PathBuf,
    parent: File,
    parent_id: FileId,
    file: Option<File>,
    file_id: Option<FileId>,
}

impl Entry {
    fn inspect(path: &Path, reject_leaf_link: bool) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let parent = open_for_inspection(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        if !parent.metadata()?.is_dir() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let parent_path = opened_path(&parent)?;
        let path = parent_path.join(name);
        let parent_id = file_id(&parent)?;
        let file = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() || (!reject_leaf_link && metadata.is_symlink()) => {
                let file = open_for_inspection(&path)?;
                if !file.metadata()?.is_file()
                    || (reject_leaf_link
                        && (fs::symlink_metadata(&path)?.is_symlink()
                            || opened_path(&file)?.parent() != Some(&parent_path)))
                {
                    return Err(io::ErrorKind::InvalidInput.into());
                }
                Some(file)
            }
            Ok(_) => return Err(io::ErrorKind::InvalidInput.into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let file_id = file.as_ref().map(file_id).transpose()?;
        // Use the opened file's spelling for an existing entry (including case-insensitive filesystems).
        let path = if reject_leaf_link {
            file.as_ref().map(opened_path).transpose()?.unwrap_or(path)
        } else {
            path
        };
        Ok(Self {
            path,
            parent,
            parent_id,
            file,
            file_id,
        })
    }

    fn same_entry(&self, other: &Self) -> bool {
        self.path == other.path
            && self.parent_id == other.parent_id
            && self.file_id == other.file_id
    }
}

struct CapturedEntry<'a> {
    requested: &'a Path,
    path: PathBuf,
    parent_id: FileId,
    file_id: Option<FileId>,
}

impl<'a> CapturedEntry<'a> {
    fn capture(requested: &'a Path) -> io::Result<Self> {
        let entry = Entry::inspect(requested, false)?;
        Ok(Self {
            requested,
            path: entry.path,
            parent_id: entry.parent_id,
            file_id: entry.file_id,
        })
    }

    fn still_current(&self) -> bool {
        Entry::inspect(self.requested, false).is_ok_and(|entry| {
            self.path == entry.path
                && self.parent_id == entry.parent_id
                && self.file_id == entry.file_id
        })
    }

    fn can_alias(&self, target: &Entry) -> bool {
        self.path == target.path
            || self.file_id.is_some_and(|id| target.file_id == Some(id))
            // Two absent names in the same directory cannot be distinguished on every volume.
            || (self.file_id.is_none() && target.file_id.is_none() && self.parent_id == target.parent_id)
    }
}

pub(super) struct SaveProtection<'a> {
    source: Option<CapturedEntry<'a>>,
    protected: Vec<CapturedEntry<'a>>,
}

impl<'a> SaveProtection<'a> {
    /// Before opening the dialog, record the identities of the source and protected names.
    pub(super) fn capture(context: &'a OrderedSaveContext) -> io::Result<Self> {
        Ok(Self {
            source: context
                .source_path
                .as_deref()
                .map(CapturedEntry::capture)
                .transpose()?,
            protected: context
                .protected_paths
                .iter()
                .map(|path| CapturedEntry::capture(path))
                .collect::<io::Result<_>>()?,
        })
    }

    fn validate(&self, target: &Entry) -> Result<(), SaveCommitResult> {
        if self.protected.iter().any(|locked| locked.can_alias(target)) {
            return Err(rejected("save-target-locked"));
        }
        if self
            .source
            .as_ref()
            .is_some_and(|source| !source.still_current())
            || self.protected.iter().any(|locked| !locked.still_current())
        {
            return Err(rejected("save-target-identity-changed"));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) struct ConfirmedSave {
    sequence: u64,
    batch_id: u64,
    generation: u64,
    path: PathBuf,
    parent_id: FileId,
    file_id: FileId,
    _file: File,
    requested_version: Option<String>,
    version: String,
}

impl ConfirmedSave {
    fn version_for<'a>(
        &'a self,
        sequence: u64,
        context: &OrderedSaveContext,
        target: &Entry,
        expected: &str,
    ) -> Result<Option<&'a str>, SaveCommitResult> {
        if self.batch_id != context.batch_id
            || self.generation != context.document_generation
            || self.path != target.path
            || (self.requested_version.as_deref() != Some(expected) && self.version != expected)
        {
            return Ok(None);
        }
        if Some(self.sequence) != context.previous_confirmed_sequence
            || self.sequence.checked_add(1) != Some(sequence)
        {
            return Err(rejected("save-predecessor-unconfirmed"));
        }
        if self.parent_id != target.parent_id || Some(self.file_id) != target.file_id {
            return Err(rejected("save-target-identity-changed"));
        }
        Ok(Some(&self.version))
    }
}

pub(super) fn commit_ordered_save(
    destination: (&Path, Option<&str>, bool),
    bytes: &[u8],
    protection: &SaveProtection<'_>,
    chain: (&OrderedSaveContext, u64, &mut Option<ConfirmedSave>),
    sync: impl FnOnce(&File) -> io::Result<()>,
    allow: impl FnOnce(&Path) -> Result<(), String>,
) -> SaveCommitResult {
    let (path, expected, extension_added) = destination;
    let (context, sequence, previous) = chain;
    let earlier = previous.take();
    let result = (|| {
        // Resolve a leaf alias for lock comparison, but publish only to the selected entry.
        protection.validate(
            &Entry::inspect(path, false).map_err(|_| rejected("save-target-unverifiable"))?,
        )?;
        let mut target =
            Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?;
        protection.validate(&target)?;
        if extension_added && target.file.is_some() {
            // The picker did not confirm replacement of the different, suffixed name.
            return Err(rejected("save-target-extension-collision"));
        }
        #[cfg(windows)]
        let _ancestors = atomic_entry::pin_ancestors(target.path.parent().unwrap())
            .map_err(|_| rejected("save-target-unverifiable"))?;
        if !target.same_entry(
            &Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?,
        ) {
            return Err(rejected("save-target-identity-changed"));
        }
        let baseline = match (expected, earlier.as_ref()) {
            (Some(expected), Some(earlier)) => earlier
                .version_for(sequence, context, &target, expected)?
                .or(Some(expected)),
            _ => expected,
        };
        let temporary_path =
            temporary_save_path(&target.path).map_err(|error_code| SaveCommitResult::Failed {
                phase: "temp-write",
                error_code,
            })?;
        let mut temporary = AtomicEntry::create(&target.parent, &temporary_path)
            .map_err(|error| io_failure("temp-write", "temp-create-failed", error))?;
        write_save_temporary(&mut temporary.file, bytes, sync)?;
        let written_identity =
            file_id(&temporary.file).map_err(|_| rejected("save-target-unverifiable"))?;
        let written_file = temporary
            .file
            .try_clone()
            .map_err(|_| rejected("save-target-unverifiable"))?;

        let recheck_target = || {
            let latest =
                Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?;
            protection.validate(&latest)?;
            if !latest.same_entry(&target)
                || opened_path(&target.parent).ok().as_deref() != target.path.parent()
            {
                return Err(rejected("save-target-identity-changed"));
            }
            Ok(latest)
        };
        if let Some(expected) = baseline {
            let latest = recheck_target()?;
            // Read the verified handle so route changes cannot redirect the version check.
            let reason = match latest.file {
                None => Some("target-missing"),
                Some(mut file) => {
                    let mut current = Vec::new();
                    (file.read_to_end(&mut current).is_err()
                        || content_version(&current) != expected)
                        .then_some("target-changed")
                }
            };
            if let Some(reason) = reason {
                return Err(SaveCommitResult::Conflict {
                    file_path: path_to_string(&strip_verbatim_prefix(&target.path)),
                    reason,
                });
            }
        }
        // Hashing a large file can take time. Check the entry again at the publish boundary.
        recheck_target()?;
        drop(earlier);
        // Windows cannot replace some existing entries while a reader still holds them open.
        // The directory remains pinned and rename operates on the checked entry name.
        let replace = target.file.take().is_some();
        if !temporary.is_current() {
            return Err(rejected("save-target-identity-changed"));
        }
        temporary
            .publish(&target.path, replace)
            .map_err(|error| io_failure("rename", "atomic-rename-failed", error))?;

        let version = content_version(bytes);
        let clean_path = strip_verbatim_prefix(&target.path);
        *previous = Some(ConfirmedSave {
            sequence,
            batch_id: context.batch_id,
            generation: context.document_generation,
            path: target.path.clone(),
            parent_id: target.parent_id,
            file_id: written_identity,
            _file: written_file,
            requested_version: expected.map(str::to_owned),
            version: version.clone(),
        });
        // Do not grant assets to a path whose directory no longer denotes the committed directory.
        let allowed = if Entry::inspect(&clean_path, true).is_ok_and(|entry| {
            entry.path == target.path
                && entry.parent_id == target.parent_id
                && entry.file_id == Some(written_identity)
        }) {
            allow(&clean_path)
        } else {
            Err("Saved file could no longer be verified for asset access.".to_string())
        };
        let warnings = allowed
            .err()
            .map(|message| SaveWarning {
                code: "asset-directory-registration-failed",
                message,
            })
            .into_iter()
            .collect();
        Ok(SaveCommitResult::Committed {
            file_path: path_to_string(&clean_path),
            version,
            warnings,
        })
    })();
    result.unwrap_or_else(|failure| failure)
}

fn io_failure(phase: &'static str, code: &str, error: io::Error) -> SaveCommitResult {
    SaveCommitResult::Failed {
        phase,
        error_code: format!("{code}:{error}"),
    }
}

fn rejected(error_code: &str) -> SaveCommitResult {
    SaveCommitResult::Failed {
        phase: "validation",
        error_code: error_code.to_string(),
    }
}

#[cfg(test)]
mod tests;
