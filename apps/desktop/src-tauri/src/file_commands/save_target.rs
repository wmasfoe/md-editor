//! Identity protection for the main window's ordered save command.

pub(super) mod atomic_entry;

use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use serde::Deserialize;

use crate::{
    document_sync::content_version,
    file_identity::{file_id, has_multiple_links, FileId},
    save_runtime::{SaveCommitResult, SaveWarning},
};

use super::{
    document::{temporary_save_path, write_save_temporary},
    path_utils::{path_to_string, strip_verbatim_prefix},
    workspace_access::{open_for_inspection, opened_path},
    write_coordination::{Affected, ProtectedPath, Route, WriteGuard},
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

    fn version(&self) -> io::Result<Option<String>> {
        let Some(mut file) = self.file.as_ref() else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(Some(content_version(&bytes)))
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
}

pub(super) struct SaveProtection<'a> {
    source: Option<CapturedEntry<'a>>,
    protected: Vec<ProtectedPath<'a>>,
    window: Option<&'a str>,
    prompt: Option<PromptTarget>,
}

struct PromptTarget {
    entry: Entry,
    version: Option<String>,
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
                .map(|path| ProtectedPath::capture(path))
                .collect::<io::Result<_>>()?,
            window: None,
            prompt: None,
        })
    }

    pub(super) fn set_window(&mut self, window: &'a str) {
        self.window = Some(window);
    }

    /// Capture the exact destination before asking for replacement consent.
    /// Keep its handle so an old file ID cannot be recycled during the prompt.
    pub(super) fn capture_prompt(
        &mut self,
        path: &Path,
        extension_added: bool,
    ) -> Result<bool, SaveCommitResult> {
        let entry = Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?;
        let version = entry
            .version()
            .map_err(|_| rejected("save-target-unverifiable"))?;
        if extension_added && version.is_some() {
            return Err(rejected("save-target-extension-collision"));
        }
        let replacement = version.is_some();
        #[cfg(windows)]
        let entry = Entry {
            file: None,
            ..entry
        };
        self.prompt = Some(PromptTarget { entry, version });
        Ok(replacement)
    }

    fn validate(&self, target: &Route) -> Result<(), SaveCommitResult> {
        if self
            .protected
            .iter()
            .any(|locked| locked.overlaps_current(target))
        {
            return Err(rejected("save-target-locked"));
        }
        if self
            .source
            .as_ref()
            .is_some_and(|source| !source.still_current())
        {
            return Err(rejected("save-target-identity-changed"));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) struct ConfirmedSave {
    sequence: u64,
    through_sequence: u64,
    batch_id: u64,
    generation: u64,
    source_path: Option<PathBuf>,
    path: PathBuf,
    parent_id: FileId,
    file_id: FileId,
    file: Option<File>,
    requested_version: Option<String>,
    version: String,
}

impl ConfirmedSave {
    fn same_document(&self, context: &OrderedSaveContext) -> bool {
        self.batch_id == context.batch_id
            && self.generation == context.document_generation
            && self.source_path == context.source_path
    }

    fn proves_next(&self, sequence: u64, context: &OrderedSaveContext) -> bool {
        Some(self.sequence) == context.previous_confirmed_sequence
            && self.through_sequence.checked_add(1) == Some(sequence)
            && self.file.is_some()
    }

    fn matches_entry(&self, target: &Entry) -> bool {
        self.path == target.path
            && self.parent_id == target.parent_id
            && Some(self.file_id) == target.file_id
    }

    fn recheck_entry_after_failed_publish(&mut self) {
        let verified = Entry::inspect(&self.path, true).ok().filter(|entry| {
            self.matches_entry(entry)
                && entry.version().ok().flatten().as_deref() == Some(self.version.as_str())
        });
        self.file = verified.and_then(|entry| entry.file);
    }

    fn version_for<'a>(
        &'a self,
        sequence: u64,
        context: &OrderedSaveContext,
        target: &Entry,
        expected: &str,
    ) -> Result<Option<&'a str>, SaveCommitResult> {
        if !self.same_document(context)
            || self.path != target.path
            || (self.requested_version.as_deref() != Some(expected) && self.version != expected)
        {
            return Ok(None);
        }
        if !self.proves_next(sequence, context) {
            return Err(rejected("save-predecessor-unconfirmed"));
        }
        if !self.matches_entry(target) {
            return Err(rejected("save-target-identity-changed"));
        }
        Ok(Some(&self.version))
    }
}

pub(super) fn retain_confirmed_after_no_write(
    previous: &mut Option<ConfirmedSave>,
    context: &OrderedSaveContext,
    sequence: u64,
) {
    match previous.as_mut() {
        Some(save) if save.same_document(context) && save.proves_next(sequence, context) => {
            // Only native-confirmed non-commits extend the predecessor one sequence at a time.
            save.through_sequence = sequence;
        }
        _ => *previous = None,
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
    let mut earlier = previous.take();
    let mut same_target = false;
    let result = (|| {
        // Resolve a leaf alias for lock comparison, but publish only to the selected entry.
        let inspect_route =
            |path| Route::inspect(path).map_err(|_| rejected("save-target-unverifiable"));
        let route = inspect_route(path)?;
        protection.validate(&route)?;
        let mut target =
            Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?;
        if extension_added && target.file.is_some() {
            // The picker did not confirm replacement of the different, suffixed name.
            return Err(rejected("save-target-extension-collision"));
        }
        let source_route = protection
            .source
            .as_ref()
            .map(|source| inspect_route(source.requested))
            .transpose()?;
        let routes: Vec<_> = std::iter::once(&route).chain(source_route.iter()).collect();
        let mut guard = WriteGuard::acquire(&routes)
            .map_err(|error| io_failure("validation", "save-target-coordination-failed", error))?;
        route
            .still_current(path)
            .map_err(|_| target_conflict(&target))?;
        if let Some((source, route)) = protection.source.as_ref().zip(source_route.as_ref()) {
            route
                .still_current(source.requested)
                .map_err(|_| rejected("save-target-identity-changed"))?;
        }
        guard
            .protect_check(
                &[Affected {
                    route: &route,
                    descendants: false,
                }],
                &protection.protected,
                protection.window.zip(source_route.as_ref()),
            )
            .map_err(|error| {
                if error.kind() == io::ErrorKind::PermissionDenied {
                    rejected("save-target-locked")
                } else {
                    io_failure("validation", "save-target-protection-unverifiable", error)
                }
            })?;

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
        if let Some(prompt) = &protection.prompt {
            if !target.same_entry(&prompt.entry) {
                return Err(target_conflict(&target));
            }
        }
        let observed = Entry::inspect(path, true)
            .and_then(|entry| entry.version())
            .map_err(|_| target_conflict(&target))?;
        let baseline = baseline
            .or_else(|| {
                protection
                    .prompt
                    .as_ref()
                    .and_then(|prompt| prompt.version.as_deref())
            })
            .or(observed.as_deref());
        if observed.as_deref() != baseline {
            return Err(target_conflict(&target));
        }
        check_single_link(&target)?;
        same_target = earlier
            .as_ref()
            .is_some_and(|save| save.matches_entry(&target));
        let temporary_path =
            temporary_save_path(&target.path).map_err(|error_code| SaveCommitResult::Failed {
                phase: "temp-write",
                error_code,
            })?;
        let mut temporary = AtomicEntry::create(&target.parent, &temporary_path)
            .map_err(|error| io_failure("temp-write", "temp-create-failed", error))?;
        write_save_temporary(&mut temporary.file, bytes, sync)?;
        guard
            .hold_staged_file(&temporary.file)
            .map_err(|error| io_failure("validation", "save-target-coordination-failed", error))?;
        let written_identity =
            file_id(&temporary.file).map_err(|_| rejected("save-target-unverifiable"))?;
        let written_file = temporary
            .file
            .try_clone()
            .map_err(|_| rejected("save-target-unverifiable"))?;

        let recheck_target = || {
            let latest =
                Entry::inspect(path, true).map_err(|_| rejected("save-target-unverifiable"))?;
            protection.validate(&inspect_route(path)?)?;
            if !latest.same_entry(&target)
                || route.still_current(path).is_err()
                || opened_path(&target.parent).ok().as_deref() != target.path.parent()
            {
                return Err(rejected("save-target-identity-changed"));
            }
            Ok(latest)
        };
        let latest = recheck_target()?;
        if latest
            .version()
            .map_err(|_| target_conflict(&latest))?
            .as_deref()
            != baseline
        {
            return Err(target_conflict(&latest));
        }
        // Hashing a large file can take time. Check the entry again at the publish boundary.
        check_single_link(&recheck_target()?)?;
        drop(latest);
        // Windows cannot replace some existing entries while a reader still holds them open.
        // The directory remains pinned and rename operates on the checked entry name.
        let replace = target.file.take().is_some();
        if !temporary.is_current() {
            return Err(rejected("save-target-identity-changed"));
        }
        #[cfg(windows)]
        if let Some(save) = earlier.as_mut() {
            drop(save.file.take());
        }
        if let Err(error) = temporary.publish(&target.path, replace) {
            if let Some(save) = earlier.as_mut().filter(|_| same_target) {
                // A failed publish can carry proof only if its previous entry still has the same bytes.
                save.recheck_entry_after_failed_publish();
            }
            return Err(io_failure("rename", "atomic-rename-failed", error));
        }

        let version = content_version(bytes);
        let clean_path = strip_verbatim_prefix(&target.path);
        let verify = |path| {
            Entry::inspect(path, true).is_ok_and(|entry| {
                entry.path == target.path
                    && entry.parent_id == target.parent_id
                    && entry.file_id == Some(written_identity)
            })
        };
        let verified = verify(path) && verify(&clean_path);
        *previous = verified.then_some(ConfirmedSave {
            sequence,
            through_sequence: sequence,
            batch_id: context.batch_id,
            generation: context.document_generation,
            source_path: context.source_path.clone(),
            path: target.path.clone(),
            parent_id: target.parent_id,
            file_id: written_identity,
            file: Some(written_file),
            requested_version: expected.map(str::to_owned),
            version: version.clone(),
        });
        // Do not grant assets to a path whose directory no longer denotes the committed directory.
        let allowed = if verified {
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
    if same_target
        && matches!(
            &result,
            Err(SaveCommitResult::Failed {
                phase: "temp-write" | "temp-sync" | "rename",
                ..
            })
        )
    {
        retain_confirmed_after_no_write(&mut earlier, context, sequence);
        *previous = earlier;
    }
    result.unwrap_or_else(|failure| failure)
}

fn check_single_link(target: &Entry) -> Result<(), SaveCommitResult> {
    if let Some(file) = &target.file {
        if has_multiple_links(file).map_err(|_| rejected("save-target-unverifiable"))? {
            return Err(rejected("save-target-hard-linked-use-save-as"));
        }
    }
    Ok(())
}

fn target_conflict(target: &Entry) -> SaveCommitResult {
    SaveCommitResult::Conflict {
        file_path: path_to_string(&strip_verbatim_prefix(&target.path)),
        reason: if target.file.is_some() {
            "target-changed"
        } else {
            "target-missing"
        },
    }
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

#[cfg(test)]
pub(super) fn save_test_worker(path: &Path, markdown: &str, sync: impl FnOnce(), result: &Path) {
    let baseline = content_version(b"baseline");
    let context = OrderedSaveContext {
        batch_id: 1,
        document_generation: 1,
        source_path: Some(path.to_path_buf()),
        protected_paths: vec![],
        previous_confirmed_sequence: None,
    };
    let mut protection = SaveProtection::capture(&context).unwrap();
    protection.set_window("main");
    let save = commit_ordered_save(
        (path, Some(&baseline), false),
        markdown.as_bytes(),
        &protection,
        (&context, 1, &mut None),
        |file| {
            sync();
            file.sync_all()
        },
        |_| Ok(()),
    );
    let state = match &save {
        SaveCommitResult::Committed { .. } => "committed",
        SaveCommitResult::Conflict { .. } => "conflict",
        SaveCommitResult::Failed { error_code, .. } => error_code,
    };
    fs::write(result, state).unwrap();
}
