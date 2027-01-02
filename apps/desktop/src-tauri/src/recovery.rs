//! Draft data is separate from user documents and the read-only v1 source.

use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::WebviewWindow;

use crate::{
    document_sync::content_version,
    file_identity::FileId,
    session_storage::{
        atomic_write, data_root, inspect_lease, lock, optional_read, run, sync_directory,
        window_leases, LeaseOwner, LeaseStatus, WindowLeases,
    },
};

const VERSION: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum DraftSource {
    BeforeHistoryRestore,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    version: u8,
    document_id: String,
    revision: u64,
    file_path: Option<String>,
    baseline_version: Option<String>,
    markdown: String,
    cursor_offset: Option<u64>,
    modified_at: u64,
    legacy: bool,
    #[serde(default)]
    history_snapshot: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<DraftSource>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftRecord {
    #[serde(flatten)]
    draft: Draft,
    // Keep the lease identity with each immutable body even if its sidecar disappears.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner_lease: Option<FileId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initial_cursor_sequence: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftCursor {
    sequence: u64,
    offset: Option<u64>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftIndex {
    version: u8,
    published_revision: Option<u64>,
    retired_through: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cursor: Option<DraftCursor>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryList {
    drafts: Vec<Draft>,
    preserved_unreadable: usize,
}

fn as_error(error: impl std::fmt::Display) -> String {
    format!("Draft storage: {error}")
}

fn is_document_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        })
}

fn revision_path(directory: &Path, revision: u64) -> PathBuf {
    directory.join(format!("{revision}.draft.json"))
}

fn read_index(directory: &Path) -> Result<DraftIndex, String> {
    let Some(bytes) = optional_read(&directory.join("index.json")).map_err(as_error)? else {
        return Ok(DraftIndex {
            version: VERSION,
            ..Default::default()
        });
    };
    let index: DraftIndex = serde_json::from_slice(&bytes).map_err(as_error)?;
    if index.version != VERSION {
        return Err(as_error("Unknown index version"));
    }
    Ok(index)
}

fn publish_index(directory: &Path, index: &DraftIndex) -> Result<(), String> {
    let bytes = serde_json::to_vec(index).map_err(as_error)?;
    atomic_write(&directory.join("index.json"), &bytes).map_err(as_error)
}

fn record_revisions(directory: &Path) -> io::Result<Vec<u64>> {
    let mut revisions = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if let Some(revision) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.strip_suffix(".draft.json"))
            .and_then(|revision| revision.parse::<u64>().ok())
        {
            revisions.push(revision);
        }
    }
    revisions.sort_unstable_by(|a, b| b.cmp(a));
    Ok(revisions)
}

fn read_record(directory: &Path, id: &str, revision: u64) -> Result<DraftRecord, String> {
    let bytes = fs::read(revision_path(directory, revision)).map_err(as_error)?;
    let record: DraftRecord = serde_json::from_slice(&bytes).map_err(as_error)?;
    let draft = &record.draft;
    if draft.version != VERSION || draft.document_id != id || draft.revision != revision {
        return Err(as_error("Invalid draft identity or format"));
    }
    Ok(record)
}

fn recovery_directory(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_document_id(id) {
        return Err(as_error("Invalid draft identity"));
    }
    Ok(root.join("documents").join(id))
}

fn lease_proof(directory: &Path) -> Result<Option<FileId>, String> {
    optional_read(&directory.join("lease-identity.json"))
        .map_err(as_error)?
        .map(|bytes| serde_json::from_slice(&bytes).map_err(as_error))
        .transpose()
}

fn expected_lease(directory: &Path, recorded: Option<FileId>) -> Result<Option<FileId>, String> {
    let sidecar = lease_proof(directory)?;
    if recorded.is_some() && sidecar.is_some() && recorded != sidecar {
        return Err(as_error("Conflicting draft lease identities"));
    }
    Ok(recorded.or(sidecar))
}

fn recovery_lease(
    directory: &Path,
    recorded: Option<FileId>,
) -> Result<Option<LeaseStatus>, String> {
    let path = directory.join(".active");
    match expected_lease(directory, recorded)? {
        Some(identity) => inspect_lease(&path, identity).map(Some).map_err(as_error),
        None if path.try_exists().map_err(as_error)? => Ok(Some(LeaseStatus::Damaged)),
        None => Ok(None),
    }
}

fn claim_recovery_lease(
    directory: &Path,
    leases: &WindowLeases,
    owner: &str,
    generation: u64,
    recorded: Option<FileId>,
    may_initialize: bool,
) -> Result<Option<FileId>, String> {
    let lease_owner = LeaseOwner::new(owner, generation);
    let path = directory.join(".active");
    if let Some(expected) = expected_lease(directory, recorded)? {
        return Ok(leases
            .identity(&path, &lease_owner)
            .map_err(as_error)?
            .filter(|value| *value == expected));
    }
    if !may_initialize || !leases.claim(&path, &lease_owner).map_err(as_error)? {
        return Ok(None);
    }
    let Some(identity) = leases.identity(&path, &lease_owner).map_err(as_error)? else {
        return Ok(None);
    };
    // The ownership evidence must survive a crash before the first payload is published.
    let bytes = serde_json::to_vec(&identity).map_err(as_error)?;
    atomic_write(&directory.join("lease-identity.json"), &bytes).map_err(as_error)?;
    Ok(Some(identity))
}

fn owns_recovery_lease(
    directory: &Path,
    leases: &WindowLeases,
    owner: &str,
    generation: u64,
    recorded: Option<FileId>,
) -> Result<bool, String> {
    let Some(expected) = expected_lease(directory, recorded)? else {
        return Ok(false);
    };
    Ok(leases
        .identity(
            &directory.join(".active"),
            &LeaseOwner::new(owner, generation),
        )
        .map_err(as_error)?
        == Some(expected))
}

fn checkpoint(root: &Path, draft: Draft) -> Result<bool, String> {
    checkpoint_for(root, draft, None, None)
}

fn checkpoint_for(
    root: &Path,
    mut draft: Draft,
    owner: Option<(&WindowLeases, &str, u64)>,
    cursor_sequence: Option<u64>,
) -> Result<bool, String> {
    if draft.version != VERSION {
        return Err(as_error("Invalid checkpoint format"));
    }
    let revision = draft.revision;
    let directory = recovery_directory(root, &draft.document_id)?;
    let _guard = lock(&directory).map_err(as_error)?;
    if draft.source == Some(DraftSource::BeforeHistoryRestore)
        && (revision != 1 || draft.baseline_version.is_some())
    {
        return Ok(false);
    }
    let incoming_cursor = cursor_sequence.map(|sequence| DraftCursor {
        sequence,
        offset: draft.cursor_offset,
    });
    let mut index = read_index(&directory)?;
    if index.retired_through.is_some_and(|value| revision <= value) {
        return Ok(false);
    }
    // A crash may leave the new payload visible with the old index still in place.
    let latest = record_revisions(&directory)
        .map_err(as_error)?
        .first()
        .copied();
    if latest.is_some_and(|latest| revision < latest) {
        return Ok(false);
    }
    let owner_lease = if let Some((leases, window, generation)) = owner {
        let recorded = latest
            .and_then(|value| read_record(&directory, &draft.document_id, value).ok())
            .and_then(|record| record.owner_lease);
        let Some(identity) = claim_recovery_lease(
            &directory,
            leases,
            window,
            generation,
            recorded,
            latest.is_none(),
        )?
        else {
            return Ok(false);
        };
        Some(identity)
    } else {
        None
    };
    let path = revision_path(&directory, revision);
    let mut cursor = incoming_cursor;
    if path.try_exists().map_err(as_error)? {
        let existing = read_record(&directory, &draft.document_id, revision)?;
        // Caret moves update only the index. The same revision must still identify
        // the same immutable Markdown, baseline and lease.
        if incoming_cursor.is_some() {
            draft.cursor_offset = existing.draft.cursor_offset;
        }
        if existing.draft != draft
            || existing.owner_lease.is_some() && existing.owner_lease != owner_lease
        {
            return Err(as_error(
                "Checkpoint revision already has different contents",
            ));
        }
        if incoming_cursor.is_some() {
            let persisted = if index.published_revision == Some(revision) {
                index.cursor
            } else {
                None
            }
            .or(existing
                .initial_cursor_sequence
                .map(|sequence| DraftCursor {
                    sequence,
                    offset: existing.draft.cursor_offset,
                }));
            if let Some((incoming, persisted)) = incoming_cursor.zip(persisted) {
                if incoming.sequence == persisted.sequence && incoming != persisted {
                    return Err(as_error("Cursor sequence already has a different position"));
                }
                if incoming.sequence <= persisted.sequence {
                    cursor = Some(persisted);
                }
            }
        } else if index.published_revision == Some(revision) {
            cursor = index.cursor;
        }
        if index.published_revision == Some(revision) {
            if index.cursor != cursor {
                index.cursor = cursor;
                publish_index(&directory, &index)?;
            }
            return Ok(true);
        }
        sync_directory(&directory).map_err(as_error)?;
    } else {
        let bytes = serde_json::to_vec(&DraftRecord {
            owner_lease,
            draft,
            initial_cursor_sequence: cursor_sequence,
        })
        .map_err(as_error)?;
        atomic_write(&path, &bytes).map_err(as_error)?;
    }
    index.published_revision = Some(revision);
    index.cursor = cursor;
    publish_index(&directory, &index)?;
    Ok(true)
}

#[cfg(test)]
fn retire(root: &Path, id: &str, revision: u64, exact: bool) -> Result<bool, String> {
    retire_for(root, id, revision, exact, None)
}

fn retire_for(
    root: &Path,
    id: &str,
    revision: u64,
    exact: bool,
    owner: Option<(&WindowLeases, &str, u64)>,
) -> Result<bool, String> {
    let directory = recovery_directory(root, id)?;
    let _guard = lock(&directory).map_err(as_error)?;
    let mut index = read_index(&directory)?;
    let revisions = record_revisions(&directory).map_err(as_error)?;
    let affected: Vec<u64> = revisions
        .iter()
        .copied()
        .filter(|value| *value <= revision)
        .collect();
    let _offline_lease = if exact {
        let Some(record) = latest_readable(&directory, id, &index, &revisions).0 else {
            return Ok(false);
        };
        if record.draft.revision != revision {
            return Ok(false);
        }
        match recovery_lease(&directory, record.owner_lease) {
            Ok(None) => None,
            Ok(Some(offline @ LeaseStatus::Offline { .. })) => Some(offline),
            _ => return Ok(false),
        }
    } else {
        if let Some((leases, window, generation)) = owner {
            if index.retired_through.is_some_and(|fence| fence >= revision) && affected.is_empty() {
                // The requested retirement may have committed before the caller lost its reply.
                sync_directory(&directory).map_err(as_error)?;
                return Ok(true);
            }
            if index.published_revision.is_some_and(|published| {
                published <= revision
                    && index
                        .retired_through
                        .map_or(true, |fence| published > fence)
                    && !affected.contains(&published)
            }) {
                return Ok(false);
            }
            let mut recorded = revisions
                .first()
                .and_then(|&value| read_record(&directory, id, value).ok())
                .and_then(|record| record.owner_lease);
            for &value in &affected {
                let Ok(record) = read_record(&directory, id, value) else {
                    return Ok(false);
                };
                if recorded.is_some()
                    && record.owner_lease.is_some()
                    && recorded != record.owner_lease
                {
                    return Ok(false);
                }
                recorded = recorded.or(record.owner_lease);
            }
            // An issued checkpoint may have failed before creating any draft. Fence that empty
            // identity under the same lock, without adopting an existing unowned record.
            if !(owns_recovery_lease(&directory, leases, window, generation, recorded)?
                || (revisions.is_empty()
                    && index.published_revision.is_none()
                    && (leases
                        .identity(
                            &directory.join(".active"),
                            &LeaseOwner::new(window, generation),
                        )
                        .map_err(as_error)?
                        .is_some()
                        || recovery_lease(&directory, None)?.is_none())
                    && claim_recovery_lease(&directory, leases, window, generation, None, true)?
                        .is_some()))
            {
                return Ok(false);
            }
        }
        None
    };
    // Publish the fence before any unlink. Late writes at or below it cannot resurrect a draft.
    index.retired_through = Some(index.retired_through.unwrap_or(0).max(revision));
    if index
        .published_revision
        .is_some_and(|published| published <= revision)
    {
        index.cursor = None;
    }
    publish_index(&directory, &index)?;
    for recorded in affected {
        if read_record(&directory, id, recorded).is_ok() {
            fs::remove_file(revision_path(&directory, recorded)).map_err(as_error)?;
        }
    }
    sync_directory(&directory).map_err(as_error)?;
    Ok(true)
}

fn latest_readable(
    directory: &Path,
    id: &str,
    index: &DraftIndex,
    revisions: &[u64],
) -> (Option<DraftRecord>, usize) {
    let mut unreadable = 0;
    for &revision in revisions {
        match read_record(directory, id, revision) {
            Ok(mut record) if index.retired_through.map_or(true, |value| revision > value) => {
                if index.published_revision == Some(revision) {
                    if let Some(cursor) = index.cursor {
                        record.draft.cursor_offset = cursor.offset;
                    }
                }
                return (Some(record), unreadable);
            }
            Ok(_) => (),
            Err(_) => unreadable += 1,
        }
    }
    (None, unreadable)
}

fn verify_owned(
    root: &Path,
    id: &str,
    revision: u64,
    markdown: &str,
    leases: &WindowLeases,
    owner: &str,
    generation: u64,
) -> Result<bool, String> {
    let directory = recovery_directory(root, id)?;
    let _guard = lock(&directory).map_err(as_error)?;
    let index = read_index(&directory)?;
    if index
        .retired_through
        .is_some_and(|retired| revision <= retired)
        || index
            .published_revision
            .map_or(true, |published| published < revision)
    {
        return Ok(false);
    }
    let Ok(record) = read_record(&directory, id, revision) else {
        return Ok(false);
    };
    Ok(record.draft.markdown == markdown
        && owns_recovery_lease(&directory, leases, owner, generation, record.owner_lease)?)
}

fn release_owner(
    root: &Path,
    id: &str,
    leases: &WindowLeases,
    owner: &str,
    generation: u64,
) -> Result<(), String> {
    let directory = recovery_directory(root, id)?;
    let _guard = lock(&directory).map_err(as_error)?;
    leases
        .release(
            &directory.join(".active"),
            &LeaseOwner::new(owner, generation),
            true,
        )
        .map_err(as_error)
}

fn list(root: &Path, legacy_root: &Path) -> Result<RecoveryList, String> {
    let import_count = |result: Result<usize, String>| {
        result.unwrap_or_else(|error| {
            eprintln!("Could not import a set of recovery files: {error}");
            1
        })
    };
    let mut result = RecoveryList {
        preserved_unreadable: import_count(import_legacy(root, legacy_root))
            + import_count(import_detached_history(root, legacy_root)),
        ..Default::default()
    };
    let entries = match fs::read_dir(root.join("documents")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(result),
        Err(error) => return Err(as_error(error)),
    };
    let mut detached = Vec::new();
    for entry in entries {
        let entry = entry.map_err(as_error)?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|name| is_document_id(name)) else {
            continue;
        };
        let directory = entry.path();
        let Ok(_guard) = lock(&directory) else {
            result.preserved_unreadable += 1;
            continue;
        };
        if matches!(
            recovery_lease(&directory, None),
            Ok(Some(LeaseStatus::Online))
        ) {
            continue;
        }
        let Ok(revisions) = record_revisions(&directory) else {
            result.preserved_unreadable += 1;
            continue;
        };
        let index = match read_index(&directory) {
            Ok(index) => index,
            Err(_) => {
                let records: Vec<_> = revisions
                    .iter()
                    .filter_map(|&revision| read_record(&directory, id, revision).ok())
                    .collect();
                if records.iter().any(|record| {
                    matches!(
                        recovery_lease(&directory, record.owner_lease),
                        Ok(Some(LeaseStatus::Online))
                    )
                }) {
                    continue;
                }
                result.preserved_unreadable += 1;
                detached.extend(records.into_iter().map(|record| record.draft));
                continue;
            }
        };
        if index.published_revision.is_some_and(|revision| {
            index
                .retired_through
                .map_or(true, |retired| revision > retired)
                && !revisions.contains(&revision)
        }) {
            result.preserved_unreadable += 1;
        }
        let (record, unreadable) = latest_readable(&directory, id, &index, &revisions);
        let owner_lease = record.as_ref().and_then(|record| record.owner_lease);
        let damaged_lease = match recovery_lease(&directory, owner_lease) {
            Ok(Some(LeaseStatus::Online)) => continue,
            Ok(Some(LeaseStatus::Offline { .. }) | None) => false,
            Ok(Some(LeaseStatus::Damaged)) | Err(_) => true,
        };
        result.preserved_unreadable += unreadable;
        let draft = record.map(|record| record.draft);
        if damaged_lease {
            result.preserved_unreadable += 1;
            detached.extend(draft);
        } else {
            result.drafts.extend(draft);
        }
    }
    for mut draft in detached {
        draft.document_id =
            legacy_id(format!("detached:{}/{}", draft.document_id, draft.revision).as_bytes());
        draft.revision = 1;
        draft.file_path = None;
        draft.baseline_version = None;
        draft.legacy = true;
        if checkpoint(root, draft.clone())?
            && !result
                .drafts
                .iter()
                .any(|known| known.document_id == draft.document_id)
        {
            result.drafts.push(draft);
        }
    }
    result.drafts.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.document_id.cmp(&b.document_id))
    });
    Ok(result)
}

fn fingerprint(bytes: &[u8]) -> String {
    content_version(bytes)
        .trim_start_matches("sha256:")
        .to_owned()
}

fn legacy_id(key: &[u8]) -> String {
    let hex = fingerprint(key);
    // UUID v8 from a deterministic migration key. Independent runs import the same record.
    format!(
        "{}-{}-8{}-8{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
}

fn backup_legacy(directory: &Path, kind: &str, bytes: &[u8]) -> Result<(), String> {
    let path = directory.join(format!("{kind}-{}.backup", fingerprint(bytes)));
    if !path.try_exists().map_err(as_error)? {
        atomic_write(&path, bytes).map_err(as_error)?;
    }
    Ok(())
}

fn import_legacy(root: &Path, legacy_root: &Path) -> Result<usize, String> {
    if !legacy_root.try_exists().map_err(as_error)? {
        return Ok(0);
    }
    let backup = root.join("v1-backup");
    let _guard = lock(&backup).map_err(as_error)?;
    let session = optional_read(&legacy_root.join("session.json")).map_err(as_error)?;
    let mut by_id: HashMap<String, Vec<Value>> = HashMap::new();
    let mut unreadable = 0;
    if let Some(bytes) = session {
        backup_legacy(&backup, "session", &bytes)?;
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(session) if session.get("version").and_then(Value::as_u64) == Some(1) => {
                for entry in session
                    .get("activeDocument")
                    .or_else(|| session.get("active"))
                    .into_iter()
                    .chain(
                        session
                            .get("openDocuments")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten(),
                    )
                    .filter(|entry| !entry.is_null())
                {
                    if let Some(id) = entry.get("draftId").and_then(Value::as_str) {
                        let entries = by_id.entry(id.to_owned()).or_default();
                        if !entries.contains(entry) {
                            entries.push(entry.clone());
                        }
                    } else {
                        unreadable += 1;
                    }
                }
            }
            _ => unreadable += 1,
        }
    }
    let entries = match fs::read_dir(legacy_root.join("drafts")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(unreadable + by_id.len());
        }
        Err(error) => return Err(as_error(error)),
    };
    for entry in entries {
        let Ok(entry) = entry else {
            unreadable += 1;
            continue;
        };
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".draft.md"))
        else {
            continue;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            unreadable += 1;
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            unreadable += 1;
            continue;
        };
        backup_legacy(&backup, "draft", &bytes)?;
        let metadata = by_id.remove(id).unwrap_or_else(|| vec![Value::Null]);
        let Ok(markdown) = String::from_utf8(bytes) else {
            unreadable += 1;
            continue;
        };
        for entry in metadata {
            let key = serde_json::to_vec(&(id, &entry, fingerprint(markdown.as_bytes())))
                .map_err(as_error)?;
            checkpoint(
                root,
                Draft {
                    version: VERSION,
                    document_id: legacy_id(&key),
                    revision: 1,
                    file_path: entry
                        .get("filePath")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    baseline_version: None,
                    markdown: markdown.clone(),
                    cursor_offset: entry.get("cursorOffset").and_then(Value::as_u64),
                    modified_at: entry
                        .get("lastModifiedAt")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    legacy: true,
                    history_snapshot: false,
                    source: None,
                },
            )?;
        }
    }
    Ok(unreadable + by_id.len())
}

fn import_detached_history(root: &Path, legacy_root: &Path) -> Result<usize, String> {
    let Some(data) = legacy_root.parent() else {
        return Ok(0);
    };
    let history = crate::session::read_detached_history(data)?;
    let mut unreadable = history.unreadable_indexes;
    for (path, bytes) in history.snapshots {
        let key = format!("history:{}:{}", path.display(), fingerprint(&bytes));
        let Ok(markdown) = String::from_utf8(bytes) else {
            // The raw snapshot remains in its original directory.
            unreadable += 1;
            continue;
        };
        checkpoint(
            root,
            Draft {
                version: VERSION,
                document_id: legacy_id(key.as_bytes()),
                revision: 1,
                file_path: None,
                baseline_version: None,
                markdown,
                cursor_offset: None,
                modified_at: 0,
                legacy: true,
                history_snapshot: true,
                source: None,
            },
        )?;
    }
    Ok(unreadable)
}

fn window_owner(window: &WebviewWindow, generation: u64) -> Result<String, String> {
    let label = window.label();
    if !crate::platform_contract::is_editor_webview(label) {
        return Err(as_error("Draft commands require the editor window"));
    }
    crate::editor_windows::require_current_generation(window, generation)?;
    Ok(label.to_owned())
}

#[tauri::command]
pub(crate) async fn checkpoint_recovery_draft(
    window: WebviewWindow,
    generation: u64,
    draft: Draft,
    cursor_sequence: Option<u64>,
) -> Result<bool, String> {
    let owner = window_owner(&window, generation)?;
    run(move || {
        checkpoint_for(
            &data_root()?.join("sessions/recovery-v2"),
            draft,
            Some((window_leases(), owner.as_str(), generation)),
            cursor_sequence,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_recovery_drafts() -> Result<RecoveryList, String> {
    run(|| {
        let legacy = data_root()?.join("sessions");
        list(&legacy.join("recovery-v2"), &legacy)
    })
    .await
}

#[tauri::command]
pub(crate) async fn retire_recovery_draft(
    window: WebviewWindow,
    generation: u64,
    document_id: String,
    revision: u64,
    exact: bool,
) -> Result<bool, String> {
    let owner = window_owner(&window, generation)?;
    run(move || {
        retire_for(
            &data_root()?.join("sessions/recovery-v2"),
            &document_id,
            revision,
            exact,
            Some((window_leases(), owner.as_str(), generation)),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn verify_recovery_draft(
    window: WebviewWindow,
    generation: u64,
    document_id: String,
    revision: u64,
    markdown: String,
) -> Result<bool, String> {
    let owner = window_owner(&window, generation)?;
    run(move || {
        verify_owned(
            &data_root()?.join("sessions/recovery-v2"),
            &document_id,
            revision,
            &markdown,
            window_leases(),
            &owner,
            generation,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn release_recovery_draft(
    window: WebviewWindow,
    generation: u64,
    document_id: String,
) -> Result<(), String> {
    let owner = window_owner(&window, generation)?;
    run(move || {
        release_owner(
            &data_root()?.join("sessions/recovery-v2"),
            &document_id,
            window_leases(),
            &owner,
            generation,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = "0167efff-621c-495f-9182-756de59c4cc4";
    const SECOND: &str = "a167efff-621c-495f-9182-756de59c4cc4";

    fn draft(id: &str, revision: u64, text: &str) -> Draft {
        Draft {
            version: VERSION,
            document_id: id.into(),
            revision,
            file_path: Some("/notes/same.md".into()),
            baseline_version: Some("known".into()),
            markdown: text.into(),
            cursor_offset: Some(0),
            modified_at: revision,
            legacy: false,
            history_snapshot: false,
            source: None,
        }
    }

    #[test]
    fn same_revision_cursor_follows_request_order_without_rewriting_the_body() {
        let fixture = crate::session_storage::test_directory("recovery-caret-order");
        let root = &fixture.0;
        let leases = WindowLeases::default();
        let owner = Some((&leases, "main", 1));
        let initial = draft(FIRST, 1, "still the same draft");
        let directory = recovery_directory(root, FIRST).unwrap();
        let path = revision_path(&directory, 1);
        assert!(checkpoint_for(root, initial.clone(), owner, Some(1)).unwrap());
        let body = fs::read(&path).unwrap();
        let moved = |offset| Draft {
            cursor_offset: Some(offset),
            ..initial.clone()
        };
        assert!(checkpoint_for(root, moved(12), owner, Some(3)).unwrap());
        assert!(checkpoint_for(root, moved(6), owner, Some(2)).unwrap());
        assert!(checkpoint_for(root, moved(0), owner, Some(1)).unwrap());
        assert!(checkpoint_for(root, moved(5), owner, Some(3)).is_err());
        assert!(checkpoint_for(root, draft(FIRST, 1, "different bytes"), owner, Some(4)).is_err());
        assert_eq!(fs::read(&path).unwrap(), body);
        assert!(verify_owned(root, FIRST, 1, &initial.markdown, &leases, "main", 1).unwrap());
        release_owner(root, FIRST, &leases, "main", 1).unwrap();
        assert_eq!(
            list(root, &root.join("absent")).unwrap().drafts,
            [moved(12)]
        );

        // The first body also retains its caret order if publication was interrupted.
        let latest = Draft {
            document_id: SECOND.into(),
            ..moved(12)
        };
        assert!(checkpoint_for(root, latest.clone(), owner, Some(3)).unwrap());
        fs::remove_file(recovery_directory(root, SECOND).unwrap().join("index.json")).unwrap();
        let late = Draft {
            cursor_offset: Some(6),
            ..latest.clone()
        };
        assert!(checkpoint_for(root, late, owner, Some(2)).unwrap());
        release_owner(root, SECOND, &leases, "main", 1).unwrap();
        assert!(list(root, &root.join("absent"))
            .unwrap()
            .drafts
            .contains(&latest));
    }

    #[test]
    fn verified_pre_restore_empty_draft_survives_current_document_retirement() {
        let fixture = crate::session_storage::test_directory("recovery-pre-history-restore");
        let root = &fixture.0;
        let leases = WindowLeases::default();
        let owner = Some((&leases, "main", 1));
        let pre_restore = Draft {
            baseline_version: None,
            source: Some(DraftSource::BeforeHistoryRestore),
            ..draft(SECOND, 1, "")
        };
        assert!(checkpoint_for(root, draft(FIRST, 1, "before"), owner, None).unwrap());
        assert!(checkpoint_for(root, pre_restore.clone(), owner, None).unwrap());
        assert!(verify_owned(root, SECOND, 1, "", &leases, "main", 1).unwrap());
        assert!(list(root, &root.join("absent")).unwrap().drafts.is_empty());
        assert!(retire_for(root, FIRST, 1, false, owner).unwrap());
        release_owner(root, SECOND, &leases, "main", 1).unwrap();
        drop(leases);

        let next = WindowLeases::default();
        let reopened = list(root, &root.join("absent")).unwrap().drafts;
        assert_eq!(reopened, [pre_restore]);
        assert!(retire_for(root, SECOND, 1, true, Some((&next, "main", 1))).unwrap());
        assert!(list(root, &root.join("absent")).unwrap().drafts.is_empty());
    }

    #[test]
    fn quitting_after_an_installer_panic_keeps_both_verified_drafts_recoverable() {
        let directory = crate::session_storage::test_directory("recovery-update-unknown");
        let root = &directory.0;
        let leases = WindowLeases::default();
        let first = draft(FIRST, 1, "first window draft");
        let second = draft(SECOND, 2, "second window draft");
        for (label, draft) in [("main", &first), ("editor-other", &second)] {
            assert!(checkpoint_for(root, draft.clone(), Some((&leases, label, 1)), None).unwrap());
            assert!(verify_owned(
                root,
                &draft.document_id,
                draft.revision,
                &draft.markdown,
                &leases,
                label,
                1
            )
            .unwrap());
        }

        crate::app_exit::tests::simulate_unknown_install_and_quit();
        drop(leases);
        let recovered = list(root, &root.join("missing-legacy")).unwrap().drafts;
        assert_eq!(recovered.len(), 2);
        assert!(recovered.contains(&first));
        assert!(recovered.contains(&second));
    }

    #[test]
    fn per_document_fences_leave_distinct_empty_drafts_and_newer_revisions_recoverable() {
        let directory = crate::session_storage::test_directory("recovery-fence");
        let root = &directory.0;
        assert!(checkpoint(root, draft(FIRST, 1, "original")).unwrap());
        assert!(checkpoint(root, draft(SECOND, 1, "")).unwrap());
        assert!(checkpoint(root, draft(FIRST, 2, "newer")).unwrap());
        assert!(!retire(root, FIRST, 1, true).unwrap());
        assert!(retire(root, FIRST, 1, false).unwrap());
        assert!(!checkpoint(root, draft(FIRST, 1, "late")).unwrap());
        let listed = list(root, &root.join("missing-legacy")).unwrap();
        assert_eq!(
            listed.drafts,
            [draft(FIRST, 2, "newer"), draft(SECOND, 1, "")]
        );
    }

    #[test]
    fn unindexed_v2_payload_is_discoverable_and_a_damaged_index_yields_a_detached_copy() {
        let directory = crate::session_storage::test_directory("recovery-index");
        let root = &directory.0;
        assert!(checkpoint(root, draft(FIRST, 1, "one")).unwrap());
        let docs = root.join("documents").join(FIRST);
        let draft = draft(FIRST, 2, "newer");
        fs::write(revision_path(&docs, 2), serde_json::to_vec(&draft).unwrap()).unwrap();
        let legacy = root.join("missing-legacy");
        assert_eq!(list(root, &legacy).unwrap().drafts, [draft]);
        fs::write(docs.join("index.json"), "{truncated").unwrap();
        let copies = list(root, &legacy).unwrap();
        assert_eq!(copies.preserved_unreadable, 1);
        assert_eq!(copies.drafts.len(), 2);
        assert!(copies
            .drafts
            .iter()
            .all(|draft| draft.legacy && draft.file_path.is_none()));
        assert_eq!(
            fs::read_to_string(docs.join("index.json")).unwrap(),
            "{truncated"
        );
    }

    #[test]
    fn legacy_import_keeps_active_open_and_orphan_copies_and_survives_retries() {
        let directory = crate::session_storage::test_directory("recovery-migration");
        let legacy = directory.0.join("sessions");
        let drafts = legacy.join("drafts");
        fs::create_dir_all(&drafts).unwrap();
        let session = br#"{"version":1,"activeDocument":{"draftId":"a","filePath":"/one.md","cursorOffset":0},"openDocuments":[{"draftId":"b","filePath":null}]}"#;
        fs::write(legacy.join("session.json"), session).unwrap();
        fs::write(drafts.join("a.draft.md"), "").unwrap();
        fs::write(drafts.join("b.draft.md"), "blank doc text").unwrap();
        fs::write(drafts.join("orphan.draft.md"), "orphan").unwrap();
        let root = legacy.join("recovery-v2");
        let first = list(&root, &legacy).unwrap();
        let second = list(&root, &legacy).unwrap();
        assert_eq!(first.drafts, second.drafts);
        assert_eq!(first.drafts.len(), 3);
        assert!(first
            .drafts
            .iter()
            .all(|draft| draft.legacy && draft.baseline_version.is_none()));
        let blank = first
            .drafts
            .iter()
            .find(|draft| draft.markdown.is_empty())
            .unwrap();
        assert_eq!(blank.cursor_offset, Some(0));
        assert!(retire(&root, &blank.document_id, blank.revision, true).unwrap());
        assert_eq!(list(&root, &legacy).unwrap().drafts.len(), 2);
        assert_eq!(fs::read(legacy.join("session.json")).unwrap(), session);
        assert_eq!(fs::read(drafts.join("a.draft.md")).unwrap(), b"");
    }

    #[test]
    fn damaged_legacy_indexes_still_offer_readable_bodies_without_an_original_path() {
        let directory = crate::session_storage::test_directory("legacy-indexes");
        let legacy = directory.0.join("sessions");
        let history = directory.0.join("history/doc-fixture");
        fs::create_dir_all(legacy.join("drafts")).unwrap();
        fs::create_dir_all(history.join("snapshots")).unwrap();
        fs::write(legacy.join("session.json"), "{truncated").unwrap();
        fs::write(legacy.join("drafts/orphan.draft.md"), "legacy draft").unwrap();
        fs::write(history.join("index.json"), "{truncated").unwrap();
        fs::write(history.join("snapshots/body.snap"), "legacy history").unwrap();
        let list = list(&legacy.join("recovery-v2"), &legacy).unwrap();
        assert_eq!(list.drafts.len(), 2);
        assert_eq!(list.preserved_unreadable, 2);
        assert!(list
            .drafts
            .iter()
            .all(|draft| draft.legacy && draft.file_path.is_none()));
        assert!(list
            .drafts
            .iter()
            .any(|draft| draft.markdown == "legacy history"));
        assert!(list
            .drafts
            .iter()
            .any(|draft| draft.markdown == "legacy draft"));
    }

    #[test]
    fn truncated_history_commit_does_not_hide_other_recoverable_history_or_drafts() {
        let fixture = crate::session_storage::test_directory("history-commit-isolation");
        let legacy = fixture.0.join("sessions");
        let root = legacy.join("recovery-v2");
        let history = fixture.0.join("history-v2");
        let damaged = history.join(fingerprint(b"/damaged.md"));
        let healthy = history.join(fingerprint(b"/healthy.md"));
        for (bucket, path) in [(&damaged, "/damaged.md"), (&healthy, "/healthy.md")] {
            fs::create_dir_all(bucket.join("snapshots")).unwrap();
            let index =
                serde_json::json!({"index": {"documentPath": path, "entries": []}, "version": "1"});
            fs::write(bucket.join("index-1.json"), index.to_string()).unwrap();
        }
        let truncated = b"{\"document_path\":";
        fs::write(damaged.join("commit.json"), truncated).unwrap();
        let uncertain_body = damaged.join("snapshots/uncertain.snap");
        fs::write(&uncertain_body, "possibly retired history").unwrap();
        fs::write(uncertain_body.with_extension("unpublished"), b"").unwrap();
        fs::write(
            healthy.join("commit.json"),
            br#"{"document_path":"/healthy.md","version":1,"retired_snapshots":[],"retired_legacy_snapshots":[]}"#,
        )
        .unwrap();
        let healthy_body = healthy.join("snapshots/recoverable.snap");
        fs::write(&healthy_body, "recoverable history").unwrap();
        fs::write(healthy_body.with_extension("unpublished"), b"").unwrap();
        assert!(checkpoint(&root, draft(FIRST, 1, "independent draft")).unwrap());

        let recovered = list(&root, &legacy).unwrap();
        let mut bodies: Vec<_> = recovered
            .drafts
            .iter()
            .map(|entry| entry.markdown.as_str())
            .collect();
        bodies.sort_unstable();
        assert_eq!(bodies, ["independent draft", "recoverable history"]);
        assert_eq!(recovered.preserved_unreadable, 1);
        assert_eq!(fs::read(damaged.join("commit.json")).unwrap(), truncated);
        assert_eq!(
            fs::read_to_string(uncertain_body).unwrap(),
            "possibly retired history"
        );
    }

    #[test]
    fn live_owner_prevents_consumption_and_verifies_exit_bytes() {
        let fixture = crate::session_storage::test_directory("recovery-lease");
        let root = &fixture.0;
        let first = WindowLeases::default();
        let second = WindowLeases::default();
        let legacy = root.join("absent");
        assert!(checkpoint_for(
            root,
            draft(FIRST, 1, "online"),
            Some((&first, "main", 1)),
            None
        )
        .unwrap());
        assert!(list(root, &legacy).unwrap().drafts.is_empty());
        assert!(!retire_for(root, FIRST, 1, true, Some((&second, "main", 1))).unwrap());
        assert!(!retire_for(root, FIRST, 1, false, Some((&second, "main", 1))).unwrap());
        assert!(verify_owned(root, FIRST, 1, "online", &first, "main", 1).unwrap());
        assert!(!verify_owned(root, FIRST, 1, "wrong", &first, "main", 1).unwrap());
        fs::write(
            revision_path(&recovery_directory(root, FIRST).unwrap(), 1),
            "broken",
        )
        .unwrap();
        assert!(!verify_owned(root, FIRST, 1, "online", &first, "main", 1).unwrap());
        assert!(checkpoint_for(
            root,
            draft(FIRST, 2, "longer"),
            Some((&first, "main", 1)),
            None
        )
        .unwrap());
        release_owner(root, FIRST, &first, "main", 1).unwrap();
        assert!(!checkpoint_for(
            root,
            draft(FIRST, 3, "late"),
            Some((&first, "main", 1)),
            None
        )
        .unwrap());
        assert_eq!(
            list(root, &legacy).unwrap().drafts,
            [draft(FIRST, 2, "longer")]
        );
        assert!(retire_for(root, FIRST, 2, true, Some((&second, "main", 1))).unwrap());
    }

    #[test]
    fn owned_retirement_fences_empty_and_already_cleared_revisions_without_touching_newer_drafts() {
        let fixture = crate::session_storage::test_directory("recovery-no-draft-retirement");
        let root = &fixture.0;
        let active = WindowLeases::default();
        let owner = Some((&active, "main", 1));
        assert!(retire_for(root, FIRST, 1, false, owner).unwrap());
        assert!(!checkpoint_for(root, draft(FIRST, 1, "delayed"), owner, None).unwrap());
        assert!(checkpoint_for(root, draft(FIRST, 2, "newer"), owner, None).unwrap());
        assert!(retire_for(root, FIRST, 1, false, owner).unwrap());
        assert!(verify_owned(root, FIRST, 2, "newer", &active, "main", 1).unwrap());
        assert!(retire_for(root, FIRST, 2, false, owner).unwrap());
        assert!(retire_for(root, FIRST, 2, false, owner).unwrap());
        let partial = recovery_directory(root, SECOND).unwrap();
        // Simulate a first checkpoint whose lease was acquired before metadata could be synced.
        fs::create_dir_all(&partial).unwrap();
        assert!(active
            .claim(&partial.join(".active"), &LeaseOwner::new("main", 1))
            .unwrap());
        assert!(retire_for(root, SECOND, 3, false, owner).unwrap());
        assert!(!checkpoint_for(root, draft(SECOND, 3, "late"), owner, None).unwrap());
        assert!(list(root, &root.join("absent")).unwrap().drafts.is_empty());
    }

    #[test]
    fn owned_retirement_rejects_unprocessed_bytes_without_fencing_and_retries_after_repair() {
        let fixture = crate::session_storage::test_directory("recovery-invalid-retirement");
        let root = &fixture.0;
        let active = WindowLeases::default();
        let owner = Some((&active, "main", 1));
        assert!(checkpoint_for(root, draft(FIRST, 1, "confirmed edit"), owner, None).unwrap());
        let directory = recovery_directory(root, FIRST).unwrap();
        let payload = revision_path(&directory, 1);
        let original = fs::read(&payload).unwrap();
        fs::write(&payload, "{corrupt").unwrap();
        assert!(!retire_for(root, FIRST, 1, false, owner).unwrap());
        assert_eq!(fs::read_to_string(&payload).unwrap(), "{corrupt");
        assert_eq!(read_index(&directory).unwrap().retired_through, None);
        fs::remove_file(&payload).unwrap();
        assert!(!retire_for(root, FIRST, 1, false, owner).unwrap());
        fs::write(&payload, original).unwrap();
        assert!(retire_for(root, FIRST, 1, false, owner).unwrap());
        assert!(!payload.exists());
    }

    #[test]
    fn retires_displayed_fallback_without_deleting_corrupt_newer_bytes() {
        let fixture = crate::session_storage::test_directory("recovery-fallback");
        let root = &fixture.0;
        let legacy = root.join("absent");
        assert!(checkpoint(root, draft(FIRST, 1, "healthy")).unwrap());
        assert!(checkpoint(root, draft(FIRST, 2, "unreadable later")).unwrap());
        let broken = revision_path(&recovery_directory(root, FIRST).unwrap(), 2);
        fs::write(&broken, "{broken").unwrap();
        assert_eq!(
            list(root, &legacy).unwrap().drafts,
            [draft(FIRST, 1, "healthy")]
        );
        assert!(retire(root, FIRST, 1, true).unwrap());
        let after = list(root, &legacy).unwrap();
        assert!(after.drafts.is_empty());
        assert_eq!(after.preserved_unreadable, 1);
        assert_eq!(fs::read_to_string(broken).unwrap(), "{broken");
    }

    #[test]
    fn malformed_legacy_entries_do_not_hide_healthy_siblings() {
        let fixture = crate::session_storage::test_directory("recovery-legacy-bad-entry");
        let legacy = fixture.0.join("sessions");
        let drafts = legacy.join("drafts");
        fs::create_dir_all(drafts.join("bad.draft.md")).unwrap();
        fs::write(drafts.join("good.draft.md"), "healthy").unwrap();
        let result = list(&legacy.join("recovery-v2"), &legacy).unwrap();
        assert_eq!(result.preserved_unreadable, 1);
        assert_eq!(result.drafts.len(), 1);
        assert_eq!(result.drafts[0].markdown, "healthy");
        assert!(drafts.join("bad.draft.md").is_dir());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn replacing_live_lease_before_or_after_exit_verification_keeps_original_bytes() {
        for (replace, verify_first, drop_proof) in
            (0..8).map(|flags| (flags & 1 != 0, flags & 2 != 0, flags & 4 != 0))
        {
            let fixture = crate::session_storage::test_directory("recovery-replaced-lease");
            let root = &fixture.0;
            let before = WindowLeases::default();
            let other = WindowLeases::default();
            let legacy = root.join("absent");
            let checkpoint = draft(FIRST, 1, "last live edit");
            assert!(
                checkpoint_for(root, checkpoint.clone(), Some((&before, "main", 1)), None).unwrap()
            );
            if verify_first {
                assert!(
                    verify_owned(root, FIRST, 1, "last live edit", &before, "main", 1).unwrap()
                );
            }
            let directory = recovery_directory(root, FIRST).unwrap();
            let payload = revision_path(&directory, 1);
            let original = fs::read(&payload).unwrap();
            assert!(read_record(&directory, FIRST, 1)
                .unwrap()
                .owner_lease
                .is_some());
            let lease = directory.join(".active");
            fs::rename(&lease, directory.join("renamed-active")).unwrap();
            if drop_proof {
                fs::remove_file(directory.join("lease-identity.json")).unwrap();
            }
            if replace {
                fs::write(&lease, b"replacement").unwrap();
            }
            assert!(!verify_owned(root, FIRST, 1, "last live edit", &before, "main", 1).unwrap());
            let recovery = list(root, &legacy).unwrap();
            assert_eq!(recovery.preserved_unreadable, 1);
            assert_eq!(recovery.drafts.len(), 1);
            let detached = &recovery.drafts[0];
            assert_ne!(detached.document_id, FIRST);
            assert_eq!(detached.markdown, "last live edit");
            assert!(detached.file_path.is_none());
            assert!(!retire_for(root, FIRST, 1, true, Some((&other, "main", 1))).unwrap());
            assert!(!retire_for(root, FIRST, 1, false, Some((&before, "main", 1))).unwrap());
            assert!(!checkpoint_for(
                root,
                draft(FIRST, 2, "injected"),
                Some((&other, "main", 1)),
                None
            )
            .unwrap());
            assert!(retire_for(
                root,
                &detached.document_id,
                1,
                true,
                Some((&other, "main", 1))
            )
            .unwrap());
            assert!(list(root, &legacy).unwrap().drafts.is_empty());
            assert_eq!(fs::read(&payload).unwrap(), original);
            fs::rename(directory.join("renamed-active"), &lease).unwrap();
            assert!(verify_owned(root, FIRST, 1, "last live edit", &before, "main", 1).unwrap());
            assert!(retire_for(root, FIRST, 1, false, Some((&before, "main", 1))).unwrap());
            assert!(!payload.exists());
        }
    }

    #[test]
    fn released_window_cannot_reoccupy_a_new_lease_or_disturb_other_windows() {
        let fixture = crate::session_storage::test_directory("recovery-reloaded-window");
        let root = &fixture.0;
        let legacy = root.join("absent");
        let leases = WindowLeases::default();
        assert!(checkpoint_for(
            root,
            draft(FIRST, 1, "old window draft"),
            Some((&leases, "main", 1)),
            None
        )
        .unwrap());
        assert!(checkpoint_for(
            root,
            draft(SECOND, 1, "other window draft"),
            Some((&leases, "editor-two", 1)),
            None
        )
        .unwrap());
        leases.advance_generation("main", 2);
        assert_eq!(
            list(root, &legacy).unwrap().drafts,
            [draft(FIRST, 1, "old window draft")]
        );
        assert!(!verify_owned(root, FIRST, 1, "old window draft", &leases, "main", 1).unwrap());
        assert!(verify_owned(
            root,
            SECOND,
            1,
            "other window draft",
            &leases,
            "editor-two",
            1
        )
        .unwrap());
        // A delayed IPC from the released page must not acquire a fresh recovery lease.
        let third = "b167efff-621c-495f-9182-756de59c4cc4";
        assert!(!checkpoint_for(
            root,
            draft(third, 1, "late old page draft"),
            Some((&leases, "main", 1)),
            None
        )
        .unwrap());
        assert!(checkpoint_for(
            root,
            draft(third, 1, "new page draft"),
            Some((&leases, "main", 2)),
            None
        )
        .unwrap());
        assert!(verify_owned(root, third, 1, "new page draft", &leases, "main", 2).unwrap());
        let new_lease = recovery_directory(root, third).unwrap().join(".active");
        assert!(leases
            .release(&new_lease, &LeaseOwner::new("main", 1), true)
            .is_err());
        assert!(verify_owned(root, third, 1, "new page draft", &leases, "main", 2).unwrap());
        assert!(leases
            .release(&new_lease, &LeaseOwner::new("main", 2), true)
            .is_ok());
    }

    #[test]
    fn successful_release_or_process_exit_keeps_an_unconsumed_draft_recoverable() {
        let fixture = crate::session_storage::test_directory("recovery-closed-lease");
        let root = &fixture.0;
        let legacy = root.join("absent");
        let owner = WindowLeases::default();
        assert!(checkpoint_for(
            root,
            draft(FIRST, 1, "normal exit"),
            Some((&owner, "main", 1)),
            None
        )
        .unwrap());
        assert!(checkpoint_for(
            root,
            draft(SECOND, 1, "crash"),
            Some((&owner, "main", 1)),
            None
        )
        .unwrap());
        // The body still identifies the real lease if the separate proof file is lost.
        fs::remove_file(
            recovery_directory(root, SECOND)
                .unwrap()
                .join("lease-identity.json"),
        )
        .unwrap();
        release_owner(root, FIRST, &owner, "main", 1).unwrap();
        assert_eq!(
            list(root, &legacy).unwrap().drafts,
            [draft(FIRST, 1, "normal exit")]
        );
        drop(owner);
        assert_eq!(list(root, &legacy).unwrap().drafts.len(), 2);
        assert!(retire(root, SECOND, 1, true).unwrap());
        assert_eq!(
            list(root, &legacy).unwrap().drafts,
            [draft(FIRST, 1, "normal exit")]
        );
    }
}
