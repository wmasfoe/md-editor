//! Workspace-scoped atomic replacements and best-effort rollback for link repairs.

use std::{
    collections::{btree_map::Entry, BTreeMap, HashSet},
    fs::File,
    io::{self, Read},
    path::Path,
};

use serde::{Deserialize, Serialize};

use crate::{
    document_sync::content_version, file_identity::has_multiple_links,
    save_runtime::SaveCommitResult,
};

use super::{
    bulk_edit_directory::file_id,
    bulk_edit_target::{check_edit_scope, BulkEditTarget},
    document::{temporary_save_path, write_save_temporary},
    path_utils::path_to_string,
    workspace_access::WorkspaceAccess,
    write_coordination::{Affected, ProtectedPath, Route, WriteGuard},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEdit {
    pub(crate) path: String,
    pub(crate) source_path: Option<String>,
    pub(crate) expected_identity: String,
    pub(crate) expected_version: Option<String>,
    pub(crate) markdown: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreparedWorkspaceTextEdit {
    pub(crate) path: String,
    pub(crate) identity: String,
    pub(crate) version: String,
    pub(crate) markdown: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppliedWorkspaceTextEdit {
    pub(crate) path: String,
    pub(crate) version: String,
    pub(crate) identity: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditRollback {
    pub(crate) restored: Vec<String>,
    pub(crate) failed: Vec<String>,
    pub(crate) restored_edits: Vec<AppliedWorkspaceTextEdit>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditFailure {
    pub(crate) path: String,
    pub(crate) phase: String,
    pub(crate) code: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditResult {
    /// Failed rollback entries are only applied when verified to still hold this batch's replacement.
    pub(crate) applied: Vec<AppliedWorkspaceTextEdit>,
    pub(crate) failure: Option<WorkspaceTextEditFailure>,
    pub(crate) rollback: Option<WorkspaceTextEditRollback>,
}

#[tauri::command]
pub(crate) async fn prepare_workspace_text_edit(
    root_path: String,
    path: String,
) -> Result<PreparedWorkspaceTextEdit, String> {
    tauri::async_runtime::spawn_blocking(move || {
        prepare_workspace_text_edit_blocking(Path::new(&root_path), Path::new(&path))
    })
    .await
    .map_err(|error| format!("workspace edit preparation join failed: {error}"))?
}

pub(super) fn prepare_workspace_text_edit_blocking(
    root: &Path,
    source: &Path,
) -> Result<PreparedWorkspaceTextEdit, String> {
    let workspace = WorkspaceAccess::open(root).map_err(|error| error.to_string())?;
    check_edit_scope(&workspace, root, source)?;
    (|| {
        let (target, file) = BulkEditTarget::open(&workspace, source)?;
        let bytes = read_bytes(&file)?;
        target.validate_live(&workspace, root, source, &file)?;
        let identity = target.identity(&file)?;
        let version = content_version(&bytes);
        let markdown = String::from_utf8(bytes).map_err(io::Error::other)?;
        Ok(PreparedWorkspaceTextEdit {
            path: path_to_string(&target.canonical_path()),
            identity,
            version,
            markdown,
        })
    })()
    .map_err(|error: io::Error| format!("Failed to prepare {}: {error}", source.display()))
}

#[tauri::command]
pub(crate) async fn apply_workspace_text_edits(
    root_path: String,
    edits: Vec<WorkspaceTextEdit>,
    protected_paths: Option<Vec<String>>,
) -> Result<WorkspaceTextEditResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_workspace_text_edits_with_protection(
            Path::new(&root_path),
            &edits,
            &protected_paths.unwrap_or_default(),
            |_, _| Ok(()),
        )
    })
    .await
    .map_err(|error| format!("workspace edit join failed: {error}"))?
}

#[cfg(test)]
pub(crate) fn apply_workspace_text_edits_blocking(
    root_path: &str,
    edits: &[WorkspaceTextEdit],
) -> Result<WorkspaceTextEditResult, String> {
    apply_workspace_text_edits_with(Path::new(root_path), edits, |_, _| Ok(()))
}

/// Tests can pause a staged write after sync, with the same validations and replacement as production.
#[cfg(test)]
pub(super) fn apply_workspace_text_edits_with(
    root: &Path,
    edits: &[WorkspaceTextEdit],
    after_sync: impl FnMut(&Path, bool) -> io::Result<()>,
) -> Result<WorkspaceTextEditResult, String> {
    apply_workspace_text_edits_with_protection(root, edits, &[], after_sync)
}

fn apply_workspace_text_edits_with_protection(
    root: &Path,
    edits: &[WorkspaceTextEdit],
    protected_paths: &[String],
    mut after_sync: impl FnMut(&Path, bool) -> io::Result<()>,
) -> Result<WorkspaceTextEditResult, String> {
    let workspace = WorkspaceAccess::open(root).map_err(|error| error.to_string())?;
    let mut paths = HashSet::with_capacity(edits.len());
    let mut identities = HashSet::with_capacity(edits.len());
    for edit in edits {
        let guard = EditGuard::from(edit);
        check_edit_scope(&workspace, root, guard.path)?;
        check_edit_scope(&workspace, root, guard.source)?;
        if !paths.insert(guard.path) {
            return Err(format!("Duplicate workspace edit for {}.", edit.path));
        }
    }
    let protected = protected_paths
        .iter()
        .map(|path| ProtectedPath::capture(Path::new(path)))
        .collect::<io::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut routes = BTreeMap::new();
    for edit in edits {
        let guard = EditGuard::from(edit);
        for path in [guard.path, guard.source] {
            if let Entry::Vacant(entry) = routes.entry(path) {
                match Route::inspect(path) {
                    Ok(route) => {
                        entry.insert(route);
                    }
                    Err(error) => return Ok(preflight_failure(conflict(guard.path, error))),
                }
            }
        }
    }
    let mut coordination = WriteGuard::acquire(&routes.values().collect::<Vec<_>>())
        .map_err(|error| format!("workspace-write-coordination-failed:{error}"))?;
    for (&path, route) in &routes {
        if let Err(error) = route.still_current(path) {
            return Ok(preflight_failure(conflict(path, error)));
        }
    }
    for edit in edits {
        let guard = EditGuard::from(edit);
        let targets = [guard.path, guard.source].map(|path| Affected {
            route: &routes[path],
            descendants: false,
        });
        if let Err(error) = coordination.protect_check(&targets, &protected, None) {
            return Ok(preflight_failure(fail(
                guard.path,
                "admission",
                error.to_string(),
            )));
        }
    }
    let mut writer = WorkspaceWriter {
        root,
        workspace: &workspace,
        coordination: &mut coordination,
    };
    for edit in edits {
        // Check the entire prepared target set before changing any document.
        let (_, file) = match writer.open(EditGuard::from(edit)) {
            Ok(opened) => opened,
            Err(failure) => {
                return Ok(WorkspaceTextEditResult {
                    failure: Some(failure),
                    ..Default::default()
                });
            }
        };
        if !identities.insert(file_id(&file).map_err(|error| error.to_string())?) {
            return Err(format!("Duplicate workspace edit for {}.", edit.path));
        }
        let guard = EditGuard::from(edit);
        if let Err(failure) = check_writable(guard, &file).and_then(|()| {
            let bytes = read_bytes(&file).map_err(|error| conflict(guard.path, error))?;
            writer.check_version(guard, &bytes)
        }) {
            return Ok(preflight_failure(failure));
        }
    }

    let mut written = Vec::with_capacity(edits.len());
    for edit in edits {
        let guard = EditGuard::from(edit);
        match writer.replace(guard, edit.markdown.as_bytes(), || {
            after_sync(guard.path, false)
        }) {
            Ok(write) => {
                let confirmed = writer.confirm(write.guard()).is_ok();
                written.push(write);
                if !confirmed {
                    let failure = fail(guard.path, "conflict", "target-changed");
                    return Ok(writer.rollback(failure, written, after_sync));
                }
            }
            Err(failure) => return Ok(writer.rollback(failure, written, after_sync)),
        }
    }
    Ok(WorkspaceTextEditResult {
        applied: written.into_iter().map(|write| write.receipt).collect(),
        ..Default::default()
    })
}

#[derive(Clone, Copy)]
struct EditGuard<'a> {
    path: &'a Path,
    source: &'a Path,
    identity: &'a str,
    version: Option<&'a str>,
}

impl<'a> From<&'a WorkspaceTextEdit> for EditGuard<'a> {
    fn from(edit: &'a WorkspaceTextEdit) -> Self {
        Self {
            path: Path::new(&edit.path),
            source: Path::new(edit.source_path.as_deref().unwrap_or(&edit.path)),
            identity: &edit.expected_identity,
            version: edit.expected_version.as_deref(),
        }
    }
}

struct WrittenEdit {
    receipt: AppliedWorkspaceTextEdit,
    previous: Vec<u8>,
}

impl WrittenEdit {
    fn guard(&self) -> EditGuard<'_> {
        let path = Path::new(&self.receipt.path);
        EditGuard {
            path,
            source: path,
            identity: &self.receipt.identity,
            version: Some(&self.receipt.version),
        }
    }
}

struct WorkspaceWriter<'a> {
    root: &'a Path,
    workspace: &'a WorkspaceAccess,
    coordination: &'a mut WriteGuard,
}

impl WorkspaceWriter<'_> {
    fn open(
        &self,
        guard: EditGuard<'_>,
    ) -> Result<(BulkEditTarget, File), WorkspaceTextEditFailure> {
        let (target, file) = BulkEditTarget::open(self.workspace, guard.source)
            .map_err(|error| conflict(guard.path, error))?;
        if target.canonical_path() != guard.path {
            return Err(fail(guard.path, "conflict", "target-changed"));
        }
        self.check(guard, &target, &file)?;
        Ok((target, file))
    }

    fn check(
        &self,
        guard: EditGuard<'_>,
        target: &BulkEditTarget,
        file: &File,
    ) -> Result<(), WorkspaceTextEditFailure> {
        let identity = target
            .identity(file)
            .map_err(|error| conflict(guard.path, error))?;
        if identity != guard.identity {
            return Err(fail(guard.path, "conflict", "target-changed"));
        }
        target
            .validate_live(self.workspace, self.root, guard.source, file)
            .map_err(|error| conflict(guard.path, error))
    }

    fn confirm(&self, guard: EditGuard<'_>) -> Result<(), WorkspaceTextEditFailure> {
        let (target, file) = self.open(guard)?;
        let bytes = read_bytes(&file).map_err(|error| conflict(guard.path, error))?;
        self.check_version(guard, &bytes)?;
        self.check(guard, &target, &file)
    }

    fn check_version(
        &self,
        guard: EditGuard<'_>,
        bytes: &[u8],
    ) -> Result<(), WorkspaceTextEditFailure> {
        if guard
            .version
            .is_some_and(|version| content_version(bytes) != version)
        {
            return Err(fail(guard.path, "conflict", "target-changed"));
        }
        Ok(())
    }

    fn replace(
        &mut self,
        guard: EditGuard<'_>,
        bytes: &[u8],
        after_sync: impl FnOnce() -> io::Result<()>,
    ) -> Result<WrittenEdit, WorkspaceTextEditFailure> {
        let (target, file) = self.open(guard)?;
        check_writable(guard, &file)?;
        let previous = read_bytes(&file).map_err(|error| conflict(guard.path, error))?;
        self.check_version(guard, &previous)?;
        self.check(guard, &target, &file)?;
        // Release the target handle before staging/renaming so Windows atomic replace
        // and external concurrent writers are not blocked by an open handle.
        drop(file);
        let temp_path = temporary_save_path(&target.path)
            .map_err(|error| fail(guard.path, "temp-write", error))?;
        let temp_name = temp_path
            .file_name()
            .expect("temporary save path has a name");
        let mut temp = target
            .directory
            .create_temporary(temp_name)
            .map_err(|error| {
                fail(
                    guard.path,
                    "temp-write",
                    format!("temp-create-failed:{error}"),
                )
            })?;
        let expected_temp_id = file_id(&temp);
        let result = (|| {
            write_save_temporary(&mut temp, bytes, |file| {
                file.sync_all()?;
                after_sync()
            })
            .map_err(|result| match result {
                SaveCommitResult::Failed { phase, error_code } => {
                    fail(guard.path, phase, error_code)
                }
                _ => unreachable!("staging only produces write and sync failures"),
            })?;
            self.coordination.hold_staged_file(&temp).map_err(|error| {
                fail(
                    guard.path,
                    "admission",
                    format!("workspace-write-coordination-failed:{error}"),
                )
            })?;
            let identity = target
                .identity(&temp)
                .map_err(|error| conflict(guard.path, error))?;
            // Close the temporary handle before verifying and replacing so Windows rename/unlink
            // never fails with a sharing violation.
            drop(temp);
            let version = content_version(bytes);
            let current = target
                .open_file(self.workspace)
                .map_err(|error| conflict(guard.path, error))?;
            let current_bytes =
                read_bytes(&current).map_err(|error| conflict(guard.path, error))?;
            if current_bytes != previous {
                return Err(fail(guard.path, "conflict", "target-changed"));
            }
            let staged = target
                .directory
                .open_file(temp_name)
                .map_err(|error| conflict(guard.path, error))?;
            if target
                .identity(&staged)
                .map_err(|error| conflict(guard.path, error))?
                != identity
            {
                return Err(fail(guard.path, "conflict", "temporary-changed"));
            }
            self.check(guard, &target, &current)?;
            check_writable(guard, &current)?;
            // Drop both verification handles before replacing so neither source nor target
            // remains open on Windows.
            drop(staged);
            drop(current);
            target
                .directory
                .replace(temp_name, target.name())
                .map_err(|error| {
                    fail(
                        guard.path,
                        "rename",
                        format!("atomic-rename-failed:{error}"),
                    )
                })?;
            Ok(AppliedWorkspaceTextEdit {
                path: path_to_string(guard.path),
                version,
                identity,
            })
        })();
        if result.is_err() {
            // A vanished/replaced directory is still anchored here. Only remove our own temp file,
            // and drop the inspection handle first so Windows remove_file can unlink it cleanly.
            let matches_temp = target
                .directory
                .open_file(temp_name)
                .ok()
                .and_then(|staged| file_id(&staged).ok())
                .is_some_and(|id| {
                    expected_temp_id
                        .as_ref()
                        .is_ok_and(|expected| expected == &id)
                });
            if matches_temp {
                let _ = target.directory.remove(temp_name);
            }
        }
        result.map(|receipt| WrittenEdit { receipt, previous })
    }

    fn rollback(
        &mut self,
        failure: WorkspaceTextEditFailure,
        written: Vec<WrittenEdit>,
        mut after_sync: impl FnMut(&Path, bool) -> io::Result<()>,
    ) -> WorkspaceTextEditResult {
        let mut rollback = WorkspaceTextEditRollback::default();
        let mut applied = Vec::new();
        for write in written {
            let guard = write.guard();
            let restored = self.replace(guard, &write.previous, || after_sync(guard.path, true));
            match restored {
                Ok(restored) if self.confirm(restored.guard()).is_ok() => {
                    rollback.restored.push(restored.receipt.path.clone());
                    rollback.restored_edits.push(restored.receipt);
                }
                _ => {
                    rollback.failed.push(write.receipt.path.clone());
                    if self.confirm(guard).is_ok() {
                        applied.push(write.receipt);
                    }
                }
            }
        }
        WorkspaceTextEditResult {
            applied,
            failure: Some(failure),
            rollback: Some(rollback),
        }
    }
}

fn check_writable(guard: EditGuard<'_>, file: &File) -> Result<(), WorkspaceTextEditFailure> {
    if has_multiple_links(file).map_err(|error| conflict(guard.path, error))? {
        return Err(fail(
            guard.path,
            "validation",
            "target-hard-linked-use-save-as",
        ));
    }
    Ok(())
}

fn preflight_failure(failure: WorkspaceTextEditFailure) -> WorkspaceTextEditResult {
    WorkspaceTextEditResult {
        failure: Some(failure),
        ..Default::default()
    }
}

fn conflict(path: &Path, error: io::Error) -> WorkspaceTextEditFailure {
    let code = if error.kind() == io::ErrorKind::NotFound {
        "target-missing"
    } else {
        "target-changed"
    };
    fail(path, "conflict", code)
}

fn read_bytes(mut file: &File) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn fail(path: &Path, phase: &str, code: impl Into<String>) -> WorkspaceTextEditFailure {
    WorkspaceTextEditFailure {
        path: path_to_string(path),
        phase: phase.to_string(),
        code: code.into(),
    }
}
