//! Desktop history uses a versioned index isolated from older app builds.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::{
    document_sync::content_version,
    session_storage::{
        atomic_write, data_root, ensure_directory, lease_is_held, lock, optional_read, run,
        sync_directory, window_leases, LeaseOwner, WindowLeases,
    },
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryEntry {
    id: String,
    timestamp: u64,
    char_count: u64,
    line_count: u64,
    content_sha256: String,
    trigger: HistoryTrigger,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum HistoryTrigger {
    ManualSave,
    AutoIdle,
    PreRestore,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryIndex {
    document_path: String,
    entries: Vec<HistoryEntry>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct VersionedHistoryIndex {
    index: Option<HistoryIndex>,
    version: String,
}

#[derive(Default, Serialize, Deserialize)]
struct RetiredHistory {
    retired_snapshots: BTreeSet<String>,
    retired_legacy_snapshots: BTreeSet<String>,
}

// Only the standalone v2 index predates mandatory retirement fields.
#[derive(Default, Deserialize)]
#[serde(default)]
struct StandaloneRetirements {
    retired_snapshots: BTreeSet<String>,
    retired_legacy_snapshots: BTreeSet<String>,
}

impl From<StandaloneRetirements> for RetiredHistory {
    fn from(old: StandaloneRetirements) -> Self {
        Self {
            retired_snapshots: old.retired_snapshots,
            retired_legacy_snapshots: old.retired_legacy_snapshots,
        }
    }
}

impl RetiredHistory {
    fn contains(&self, id: &str) -> bool {
        self.retired_snapshots.contains(id) || self.retired_legacy_snapshots.contains(id)
    }

    fn valid(&self) -> bool {
        self.retired_snapshots
            .iter()
            .chain(&self.retired_legacy_snapshots)
            .all(|id| safe_snapshot_id(id))
    }
}

struct StoredHistoryIndex {
    visible: VersionedHistoryIndex,
    retired: RetiredHistory,
}

#[derive(Deserialize)]
struct StandaloneHistoryIndex {
    #[serde(flatten)]
    visible: VersionedHistoryIndex,
    #[serde(flatten)]
    retired: StandaloneRetirements,
}

#[derive(Serialize, Deserialize)]
struct HistoryCommit {
    document_path: String,
    version: serde_json::Value,
    #[serde(flatten)]
    retired: RetiredHistory,
}

impl StoredHistoryIndex {
    fn contains(&self, id: &str) -> bool {
        self.visible
            .index
            .as_ref()
            .is_some_and(|index| index.entries.iter().any(|entry| entry.id == id))
    }
}

#[derive(Clone, Copy)]
struct HistoryOwner<'a> {
    leases: &'a WindowLeases,
    window: &'a str,
    generation: u64,
}

impl HistoryOwner<'_> {
    fn lease_owner(&self) -> LeaseOwner {
        LeaseOwner::new(self.window, self.generation)
    }
}

fn history_window(window: &WebviewWindow, generation: u64) -> Result<String, String> {
    if !crate::platform_contract::is_editor_webview(window.label()) {
        return Err(history_error("History commands require the editor window"));
    }
    crate::editor_windows::require_current_generation(window, generation)?;
    Ok(window.label().to_owned())
}

fn history_error(error: impl std::fmt::Display) -> String {
    format!("History storage: {error}")
}

fn unreadable_index(error: impl std::fmt::Display) -> String {
    format!("history-index-unreadable: {error}")
}

fn safe_snapshot_id(snapshot_id: &str) -> bool {
    !snapshot_id.is_empty()
        && snapshot_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn bucket_key(document_path: &str, legacy: bool) -> String {
    if legacy {
        let hash = document_path
            .encode_utf16()
            .fold(0x811c9dc5_u32, |hash, unit| {
                (hash ^ u32::from(unit)).wrapping_mul(0x01000193)
            });
        format!("doc-{hash:x}")
    } else {
        content_version(document_path.as_bytes())
            .trim_start_matches("sha256:")
            .to_owned()
    }
}

fn validate_index(
    index: &HistoryIndex,
    bucket: &Path,
    expected: Option<&str>,
    legacy: bool,
) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    let key = bucket_key(&index.document_path, legacy);
    if index.document_path.is_empty()
        || expected.is_some_and(|path| path != index.document_path)
        || bucket.file_name().and_then(|name| name.to_str()) != Some(key.as_str())
        || index
            .entries
            .iter()
            .any(|entry| !safe_snapshot_id(&entry.id) || !ids.insert(&entry.id))
    {
        return Err(unreadable_index(
            "Invalid history index identity or structure",
        ));
    }
    Ok(())
}

fn decode_current(
    bytes: &[u8],
    bucket: &Path,
    expected: Option<&str>,
) -> Result<StoredHistoryIndex, String> {
    let StandaloneHistoryIndex { visible, retired } =
        serde_json::from_slice(bytes).map_err(unreadable_index)?;
    let stored = StoredHistoryIndex {
        visible,
        retired: retired.into(),
    };
    let version = stored
        .visible
        .version
        .parse::<u64>()
        .map_err(unreadable_index)?;
    if !stored.retired.valid() {
        return Err(unreadable_index("Invalid retired entries"));
    }
    validate_current(&stored.visible, &stored.retired, version, bucket, expected)?;
    Ok(stored)
}

fn validate_current(
    visible: &VersionedHistoryIndex,
    retired: &RetiredHistory,
    version: u64,
    bucket: &Path,
    expected: Option<&str>,
) -> Result<(), String> {
    if visible.version != version.to_string() {
        return Err(unreadable_index("Invalid history version"));
    }
    let index = visible
        .index
        .as_ref()
        .ok_or_else(|| unreadable_index("Missing history index"))?;
    validate_index(index, bucket, expected, false)?;
    if index
        .entries
        .iter()
        .any(|entry| retired.contains(&entry.id))
    {
        return Err(unreadable_index("A retired snapshot is still indexed"));
    }
    Ok(())
}

fn commit_path(bucket: &Path) -> PathBuf {
    bucket.join("commit.json")
}

fn version_path(bucket: &Path, version: u64) -> PathBuf {
    bucket.join(format!("index-{version}.json"))
}

fn published_root(bucket: &Path) -> PathBuf {
    bucket.join("published")
}

fn staging_root(bucket: &Path) -> PathBuf {
    bucket.join(".first-publication")
}

fn publication_path(bucket: &Path) -> PathBuf {
    bucket.join("publication.json")
}

#[derive(Serialize, Deserialize)]
struct HistoryPublication {
    document_path: String,
    #[serde(flatten)]
    state: PublicationState,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
enum PublicationState {
    Preparing { commit_digest: String },
    Published,
}

fn read_publication(bucket: &Path) -> Result<Option<HistoryPublication>, String> {
    let path = publication_path(bucket);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(unreadable_index("Invalid history publication record")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(unreadable_index(error)),
    }
    let bytes = fs::read(path).map_err(unreadable_index)?;
    let publication: HistoryPublication =
        serde_json::from_slice(&bytes).map_err(unreadable_index)?;
    if !matches_bucket(&publication.document_path, bucket) {
        return Err(unreadable_index("Invalid history publication identity"));
    }
    Ok(Some(publication))
}

fn write_publication(
    bucket: &Path,
    document_path: &str,
    state: PublicationState,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(&HistoryPublication {
        document_path: document_path.to_owned(),
        state,
    })
    .map_err(unreadable_index)?;
    atomic_write(&publication_path(bucket), &bytes).map_err(unreadable_index)
}

fn path_present(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn version_index_name(name: &str) -> bool {
    name.starts_with("index-") && name.ends_with(".json")
}

enum CurrentHistory {
    Published {
        storage: PathBuf,
        commit: HistoryCommit,
    },
    Standalone(Vec<u8>),
    Uninitialized,
}

// Callers hold the bucket lock, including when recovery completes an interrupted publication.
fn read_current(bucket: &Path) -> Result<CurrentHistory, String> {
    let publication = read_publication(bucket)?.map(|publication| publication.state);
    let published = published_root(bucket);
    let anchored = path_present(&published).map_err(unreadable_index)?;
    if anchored {
        let expected_digest = match &publication {
            Some(PublicationState::Preparing { commit_digest }) => {
                if path_present(&staging_root(bucket)).map_err(unreadable_index)? {
                    return Err(unreadable_index(
                        "Conflicting history publication directories",
                    ));
                }
                Some(commit_digest.as_str())
            }
            _ => None,
        };
        let commit = read_commit(&published, bucket, expected_digest)?;
        if !matches!(publication, Some(PublicationState::Published)) {
            // Complete an interrupted rename or record a verified v4.2 publication.
            write_publication(bucket, &commit.document_path, PublicationState::Published)?;
        }
        return Ok(CurrentHistory::Published {
            storage: published,
            commit,
        });
    }

    match publication {
        Some(PublicationState::Published) => {
            return Err(unreadable_index("Missing published history directory"));
        }
        Some(PublicationState::Preparing { commit_digest }) => {
            // Only the matching source directory proves the rename did not happen.
            let staging = staging_root(bucket);
            if !path_present(&staging).map_err(unreadable_index)? {
                return Err(unreadable_index(
                    "Missing prepared and published history directories",
                ));
            }
            read_commit(&staging, bucket, Some(&commit_digest))?;
        }
        None => {}
    }

    if path_present(&commit_path(bucket)).map_err(unreadable_index)? {
        let commit = read_commit(bucket, bucket, None)?;
        return Ok(CurrentHistory::Published {
            storage: bucket.to_path_buf(),
            commit,
        });
    }
    // A v4.1 version file alone cannot prove whether its commit was ever published.
    if has_version_indexes(bucket).map_err(unreadable_index)? {
        return Err(unreadable_index("Missing history commit"));
    }
    let standalone = bucket.join("index.json");
    if path_present(&standalone).map_err(unreadable_index)? {
        return Ok(CurrentHistory::Standalone(
            fs::read(standalone).map_err(unreadable_index)?,
        ));
    }
    Ok(CurrentHistory::Uninitialized)
}

fn read_commit(
    storage: &Path,
    bucket: &Path,
    expected_digest: Option<&str>,
) -> Result<HistoryCommit, String> {
    if storage != bucket
        && !fs::symlink_metadata(storage)
            .map_err(unreadable_index)?
            .is_dir()
    {
        return Err(unreadable_index("Invalid history publication directory"));
    }
    let bytes = fs::read(commit_path(storage)).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            unreadable_index("Missing history commit")
        } else {
            unreadable_index(error)
        }
    })?;
    if expected_digest.is_some_and(|digest| content_version(&bytes) != digest) {
        return Err(unreadable_index(
            "Prepared history commit does not match publication record",
        ));
    }
    let commit: HistoryCommit = serde_json::from_slice(&bytes).map_err(unreadable_index)?;
    if !matches_bucket(&commit.document_path, bucket) || !commit.retired.valid() {
        return Err(unreadable_index("Invalid history commit"));
    }
    if storage != bucket
        && read_identity(storage).map_err(unreadable_index)? != commit.document_path
    {
        return Err(unreadable_index("Invalid history commit identity"));
    }
    Ok(commit)
}

fn has_version_indexes(bucket: &Path) -> io::Result<bool> {
    for entry in fs::read_dir(bucket)? {
        if entry?.file_name().to_str().is_some_and(version_index_name) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn matches_bucket(document_path: &str, bucket: &Path) -> bool {
    !document_path.is_empty()
        && bucket.file_name().and_then(|name| name.to_str())
            == Some(bucket_key(document_path, false).as_str())
}

fn identity_path(storage: &Path) -> PathBuf {
    storage.join("document.json")
}

fn read_identity(storage: &Path) -> io::Result<String> {
    Ok(serde_json::from_slice(&fs::read(identity_path(storage))?)?)
}

fn read_committed_index(
    storage: &Path,
    bucket: &Path,
    commit: &HistoryCommit,
) -> Result<VersionedHistoryIndex, String> {
    // A bad index pointer leaves independently validated retirement evidence usable.
    let version = commit
        .version
        .as_u64()
        .filter(|&version| version != 0)
        .ok_or_else(|| unreadable_index("Invalid committed history version"))?;
    let bytes = fs::read(version_path(storage, version)).map_err(unreadable_index)?;
    let visible = serde_json::from_slice(&bytes).map_err(unreadable_index)?;
    validate_current(
        &visible,
        &commit.retired,
        version,
        bucket,
        Some(&commit.document_path),
    )?;
    Ok(visible)
}

fn decode_legacy(
    bytes: &[u8],
    bucket: &Path,
    expected: Option<&str>,
) -> Result<HistoryIndex, String> {
    let index = serde_json::from_slice(bytes).map_err(unreadable_index)?;
    validate_index(&index, bucket, expected, true)?;
    Ok(index)
}

struct HistoryDirectory {
    document_path: String,
    current: PathBuf,
    legacy: PathBuf,
}

impl HistoryDirectory {
    fn new(document_path: String) -> Result<Self, String> {
        Self::at(data_root()?, document_path)
    }

    fn at(root: PathBuf, document_path: String) -> Result<Self, String> {
        if document_path.is_empty() {
            return Err(history_error("Missing document path"));
        }
        Ok(Self {
            current: root
                .join("history-v2")
                .join(bucket_key(&document_path, false)),
            legacy: root.join("history").join(bucket_key(&document_path, true)),
            document_path,
        })
    }

    fn read_locked(&self) -> Result<StoredHistoryIndex, String> {
        match read_current(&self.current)? {
            CurrentHistory::Published { storage, commit } => {
                if commit.document_path != self.document_path {
                    return Err(unreadable_index("Invalid history commit identity"));
                }
                return Ok(StoredHistoryIndex {
                    visible: read_committed_index(&storage, &self.current, &commit)?,
                    retired: commit.retired,
                });
            }
            CurrentHistory::Standalone(bytes) => {
                return decode_current(&bytes, &self.current, Some(&self.document_path));
            }
            CurrentHistory::Uninitialized => {}
        }
        let visible = if let Some(bytes) =
            optional_read(&self.legacy.join("index.json")).map_err(unreadable_index)?
        {
            let index = decode_legacy(&bytes, &self.legacy, Some(&self.document_path))?;
            // Include the exact legacy bytes until v2 takes ownership of the index.
            VersionedHistoryIndex {
                index: Some(index),
                version: format!("legacy:{}", content_version(&bytes)),
            }
        } else {
            VersionedHistoryIndex {
                index: None,
                version: "0".into(),
            }
        };
        Ok(StoredHistoryIndex {
            visible,
            retired: RetiredHistory::default(),
        })
    }

    fn preparing_root(&self) -> Result<PathBuf, String> {
        let published = published_root(&self.current);
        if path_present(&published).map_err(history_error)? {
            return Ok(published);
        }
        if let Some(HistoryPublication {
            state: PublicationState::Published,
            ..
        }) = read_publication(&self.current)?
        {
            return Err(unreadable_index("Missing published history directory"));
        }
        let staging = staging_root(&self.current);
        ensure_directory(&staging).map_err(history_error)?;
        if !fs::symlink_metadata(&staging)
            .map_err(history_error)?
            .is_dir()
        {
            return Err(unreadable_index("Invalid first-publication directory"));
        }
        Ok(staging)
    }

    fn next_version(&self, storage: &Path, mut version: u64) -> Result<u64, String> {
        loop {
            version = version
                .checked_add(1)
                .ok_or_else(|| history_error("History version exhausted"))?;
            // Unreferenced files reserve names but never establish a committed version.
            if !path_present(&version_path(storage, version)).map_err(history_error)? {
                return Ok(version);
            }
        }
    }

    fn prepare_index(
        &self,
        storage: &Path,
        version: u64,
        index: &VersionedHistoryIndex,
    ) -> Result<(), String> {
        let bytes = serde_json::to_vec(index).map_err(history_error)?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(version_path(storage, version))
            .map_err(history_error)?;
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(history_error)?;
        sync_directory(storage).map_err(history_error)
    }

    fn prepare_publication(&self, storage: &Path, commit: &HistoryCommit) -> Result<(), String> {
        if let Some(publication) = read_publication(&self.current)? {
            let PublicationState::Preparing { commit_digest } = publication.state else {
                return Err(unreadable_index("History was already published"));
            };
            read_commit(storage, &self.current, Some(&commit_digest))?;
            // Retire this verified, still-private intent before replacing its staged commit.
            drop_path(&publication_path(&self.current))?;
            sync_directory(&self.current).map_err(history_error)?;
        }
        let bytes = serde_json::to_vec(commit).map_err(history_error)?;
        atomic_write(&commit_path(storage), &bytes).map_err(history_error)?;
        let identity = serde_json::to_vec(&self.document_path).map_err(history_error)?;
        atomic_write(&identity_path(storage), &identity).map_err(history_error)?;
        write_publication(
            &self.current,
            &self.document_path,
            PublicationState::Preparing {
                commit_digest: content_version(&bytes),
            },
        )
    }

    fn install_publication(&self, storage: &Path) -> Result<(), String> {
        fs::rename(storage, published_root(&self.current)).map_err(history_error)?;
        sync_directory(&self.current).map_err(history_error)
    }

    fn publish_index(&self, storage: &Path, commit: &HistoryCommit) -> Result<(), String> {
        if storage == published_root(&self.current) {
            let bytes = serde_json::to_vec(commit).map_err(history_error)?;
            return atomic_write(&commit_path(storage), &bytes).map_err(history_error);
        }

        self.prepare_publication(storage, commit)?;
        self.install_publication(storage)?;
        write_publication(
            &self.current,
            &self.document_path,
            PublicationState::Published,
        )
    }

    fn load(&self) -> Result<VersionedHistoryIndex, String> {
        let _guard = lock(&self.current).map_err(history_error)?;
        Ok(self.read_locked()?.visible)
    }

    fn compare_and_swap(
        &self,
        expected: &str,
        index: HistoryIndex,
        owner: Option<HistoryOwner<'_>>,
    ) -> Result<bool, String> {
        let _guard = lock(&self.current).map_err(history_error)?;
        let mut current = self.read_locked()?;
        if current.visible.version != expected {
            return Ok(false);
        }
        let previous_version = if expected.starts_with("legacy:") {
            0
        } else {
            expected.parse::<u64>().map_err(history_error)?
        };
        let storage = self.preparing_root()?;
        let version = self.next_version(&storage, previous_version)?;
        validate_index(&index, &self.current, Some(&self.document_path), false)?;
        let next_ids: BTreeSet<&str> = index
            .entries
            .iter()
            .map(|entry| entry.id.as_str())
            .collect();
        for entry in &index.entries {
            if current.retired.contains(&entry.id) {
                return Err(history_error("Cannot republish retired history"));
            }
            self.check_writer(&entry.id, owner)?;
            let path = self.snapshot_path(&entry.id)?;
            if !path.try_exists().map_err(history_error)? {
                // Copy legacy bodies so an older process can keep pruning its own store.
                let bytes = self
                    .read_legacy_snapshot(&entry.id)?
                    .ok_or_else(|| history_error(format!("Missing snapshot {}", entry.id)))?;
                ensure_directory(&self.current.join("snapshots")).map_err(history_error)?;
                atomic_write(&path, &bytes).map_err(history_error)?;
            }
        }
        let mut retained = BTreeSet::new();
        for id in &current.retired.retired_snapshots {
            let (_, lease) = self.markers(id)?;
            if self
                .snapshot_path(id)?
                .try_exists()
                .map_err(history_error)?
                || lease_is_held(&lease).map_err(history_error)?
            {
                retained.insert(id.clone());
            } else {
                self.finish_snapshot(id, owner)?;
            }
        }
        if retained.len() != current.retired.retired_snapshots.len()
            && self.current.join("snapshots").is_dir()
        {
            sync_directory(&self.current.join("snapshots")).map_err(history_error)?;
        }
        current.retired.retired_snapshots = retained;
        if let Some(old) = &current.visible.index {
            for entry in old
                .entries
                .iter()
                .filter(|entry| !next_ids.contains(entry.id.as_str()))
            {
                current.retired.retired_snapshots.insert(entry.id.clone());
                // Snapshot IDs identify bodies across migration. Record legacy copies separately
                // because v2 cleanup leaves those backups in place.
                if expected.starts_with("legacy:")
                    || self
                        .legacy_snapshot_path(&entry.id)
                        .try_exists()
                        .map_err(history_error)?
                {
                    current
                        .retired
                        .retired_legacy_snapshots
                        .insert(entry.id.clone());
                }
            }
        }
        let visible = VersionedHistoryIndex {
            index: Some(index),
            version: version.to_string(),
        };
        self.prepare_index(&storage, version, &visible)?;
        self.publish_index(
            &storage,
            &HistoryCommit {
                document_path: self.document_path.clone(),
                version: version.into(),
                retired: current.retired,
            },
        )?;
        if let Err(error) = drop_path(&version_path(
            &published_root(&self.current),
            previous_version,
        )) {
            eprintln!("Could not remove the previous history index: {error}");
        }
        if let Some(index) = visible.index {
            for entry in index.entries {
                // Publication is already durable. A stale pending marker is ignored by the index.
                let result = self.finish_snapshot(&entry.id, owner).and_then(|()| {
                    drop_path(&self.snapshot_path(&entry.id)?.with_extension("retired"))
                });
                if let Err(error) = result {
                    eprintln!("Could not release a published history snapshot: {error}");
                }
            }
        }
        Ok(true)
    }

    fn markers(&self, id: &str) -> Result<(PathBuf, PathBuf), String> {
        let body = self.snapshot_path(id)?;
        Ok((
            body.with_extension("unpublished"),
            body.with_extension("lease"),
        ))
    }

    fn check_writer(&self, id: &str, owner: Option<HistoryOwner<'_>>) -> Result<(), String> {
        let (_, lease) = self.markers(id)?;
        if lease_is_held(&lease).map_err(history_error)? {
            let mine = match owner {
                Some(owner) => owner
                    .leases
                    .owns(&lease, &owner.lease_owner())
                    .map_err(history_error)?,
                None => false,
            };
            if !mine {
                return Err(history_error("Snapshot write is still active"));
            }
        }
        Ok(())
    }

    fn finish_snapshot(&self, id: &str, owner: Option<HistoryOwner<'_>>) -> Result<(), String> {
        let (unpublished, lease) = self.markers(id)?;
        drop_path(&unpublished)?;
        if let Some(owner) = owner {
            owner
                .leases
                .release(&lease, &owner.lease_owner(), false)
                .map_err(history_error)?;
        }
        if !lease_is_held(&lease).map_err(history_error)? {
            drop_path(&lease)?;
        }
        Ok(())
    }

    fn snapshot_path(&self, snapshot_id: &str) -> Result<PathBuf, String> {
        if !safe_snapshot_id(snapshot_id) {
            return Err(history_error("Invalid snapshot identity"));
        }
        Ok(self
            .current
            .join("snapshots")
            .join(format!("{snapshot_id}.snap")))
    }

    fn read_snapshot(&self, snapshot_id: &str) -> Result<Option<String>, String> {
        let path = self.snapshot_path(snapshot_id)?;
        let _guard = lock(&self.current).map_err(history_error)?;
        let index = self.read_locked()?;
        if !index.contains(snapshot_id) {
            return Ok(None);
        }
        let bytes = match optional_read(&path).map_err(history_error)? {
            Some(bytes) => Some(bytes),
            None => self.read_legacy_snapshot(snapshot_id)?,
        };
        bytes
            .map(String::from_utf8)
            .transpose()
            .map_err(history_error)
    }

    fn read_legacy_snapshot(&self, snapshot_id: &str) -> Result<Option<Vec<u8>>, String> {
        let Some(index) =
            optional_read(&self.legacy.join("index.json")).map_err(unreadable_index)?
        else {
            return Ok(None);
        };
        let index = decode_legacy(&index, &self.legacy, Some(&self.document_path))?;
        if !index.entries.iter().any(|entry| entry.id == snapshot_id) {
            return Ok(None);
        }
        optional_read(&self.legacy_snapshot_path(snapshot_id)).map_err(history_error)
    }

    fn legacy_snapshot_path(&self, snapshot_id: &str) -> PathBuf {
        self.legacy
            .join("snapshots")
            .join(format!("{snapshot_id}.snap"))
    }

    fn write_snapshot(
        &self,
        snapshot_id: &str,
        bytes: &[u8],
        owner: Option<HistoryOwner<'_>>,
    ) -> Result<(), String> {
        let path = self.snapshot_path(snapshot_id)?;
        let _guard = lock(&self.current).map_err(history_error)?;
        let index = self.read_locked()?;
        if index.retired.contains(snapshot_id) {
            return Err(history_error("Snapshot was retired"));
        }
        let existing = optional_read(&path).map_err(history_error)?;
        if let Some(existing) = &existing {
            if existing != bytes {
                return Err(history_error("Snapshot already exists"));
            }
            if index.contains(snapshot_id) {
                return Ok(());
            }
        }
        let (unpublished, lease) = self.markers(snapshot_id)?;
        ensure_directory(&self.current.join("snapshots")).map_err(history_error)?;
        if let Some(owner) = owner {
            if !owner
                .leases
                .claim(&lease, &owner.lease_owner())
                .map_err(history_error)?
            {
                return Err(history_error("Snapshot write is still active"));
            }
        }
        if !unpublished.try_exists().map_err(history_error)? {
            atomic_write(&unpublished, b"").map_err(history_error)?;
        }
        if existing.is_none() {
            atomic_write(&path, bytes).map_err(history_error)?;
        }
        Ok(())
    }

    fn delete_snapshot(
        &self,
        snapshot_id: &str,
        owner: Option<HistoryOwner<'_>>,
    ) -> Result<(), String> {
        let path = self.snapshot_path(snapshot_id)?;
        let _guard = lock(&self.current).map_err(history_error)?;
        let index = self.read_locked()?;
        // Also protects a published body if the client missed the successful CAS reply.
        if index.contains(snapshot_id) {
            return Ok(());
        }
        self.check_writer(snapshot_id, owner)?;
        drop_path(&path)?;
        self.finish_snapshot(snapshot_id, owner)?;
        drop_path(&path.with_extension("retired"))?;
        // Release retirement evidence only in a subsequent commit after cleanup is durable.
        if index.retired.retired_snapshots.contains(snapshot_id)
            && path.parent().is_some_and(Path::is_dir)
        {
            sync_directory(&self.current.join("snapshots")).map_err(history_error)?;
        }
        Ok(())
    }
}

fn drop_path(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(history_error(error)),
    }
}

#[tauri::command]
pub(crate) async fn load_history_index_versioned(
    document_path: String,
) -> Result<VersionedHistoryIndex, String> {
    run(move || HistoryDirectory::new(document_path)?.load()).await
}

#[tauri::command]
pub(crate) async fn compare_and_swap_history_index(
    window: WebviewWindow,
    generation: u64,
    document_path: String,
    expected_version: String,
    next_index: HistoryIndex,
) -> Result<bool, String> {
    let label = history_window(&window, generation)?;
    run(move || {
        HistoryDirectory::new(document_path)?.compare_and_swap(
            &expected_version,
            next_index,
            Some(HistoryOwner {
                leases: window_leases(),
                window: &label,
                generation,
            }),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn load_history_snapshot(
    document_path: String,
    snapshot_id: String,
) -> Result<Option<String>, String> {
    run(move || HistoryDirectory::new(document_path)?.read_snapshot(&snapshot_id)).await
}

#[tauri::command]
pub(crate) async fn save_history_snapshot(
    window: WebviewWindow,
    generation: u64,
    document_path: String,
    snapshot_id: String,
    content: String,
) -> Result<(), String> {
    let label = history_window(&window, generation)?;
    run(move || {
        HistoryDirectory::new(document_path)?.write_snapshot(
            &snapshot_id,
            content.as_bytes(),
            Some(HistoryOwner {
                leases: window_leases(),
                window: &label,
                generation,
            }),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_history_snapshot(
    window: WebviewWindow,
    generation: u64,
    document_path: String,
    snapshot_id: String,
) -> Result<(), String> {
    let label = history_window(&window, generation)?;
    run(move || {
        HistoryDirectory::new(document_path)?.delete_snapshot(
            &snapshot_id,
            Some(HistoryOwner {
                leases: window_leases(),
                window: &label,
                generation,
            }),
        )
    })
    .await
}

#[derive(Default)]
pub(crate) struct DetachedHistory {
    pub(crate) snapshots: Vec<(PathBuf, Vec<u8>)>,
    pub(crate) unreadable_indexes: usize,
}

fn scan_current_bucket(
    bucket: &Path,
    result: &mut DetachedHistory,
    retired_legacy: &mut BTreeMap<String, BTreeSet<String>>,
) -> Result<(), String> {
    let _guard = lock(bucket).map_err(history_error)?;
    let (visible, retired) = match read_current(bucket)? {
        CurrentHistory::Published { storage, commit } => {
            let visible = read_committed_index(&storage, bucket, &commit);
            result.unreadable_indexes += usize::from(visible.is_err());
            if !commit.retired.retired_legacy_snapshots.is_empty() {
                retired_legacy
                    .entry(bucket_key(&commit.document_path, true))
                    .or_default()
                    .extend(commit.retired.retired_legacy_snapshots.iter().cloned());
            }
            (visible.ok(), commit.retired)
        }
        CurrentHistory::Standalone(bytes) => match decode_current(&bytes, bucket, None) {
            Ok(stored) => (Some(stored.visible), stored.retired),
            Err(_) => {
                result.unreadable_indexes += 1;
                let retired =
                    serde_json::from_slice::<StandaloneRetirements>(&bytes).unwrap_or_default();
                (None, retired.into())
            }
        },
        CurrentHistory::Uninitialized => (None, RetiredHistory::default()),
    };

    let mut recoverable = Vec::new();
    for (id, body) in snapshot_bodies(bucket)? {
        if retired.contains(&id)
            || lease_is_held(&body.with_extension("lease")).map_err(history_error)?
        {
            continue;
        }
        if let Some(index) = visible.as_ref().and_then(|visible| visible.index.as_ref()) {
            if index.entries.iter().any(|entry| entry.id == id)
                || !body
                    .with_extension("unpublished")
                    .try_exists()
                    .map_err(history_error)?
            {
                continue;
            }
        }
        let bytes = fs::read(&body).map_err(history_error)?;
        recoverable.push((body, bytes));
    }
    result.snapshots.extend(recoverable);
    Ok(())
}

fn legacy_bucket_identity(bucket: &Path) -> Option<String> {
    if let Ok(Some(publication)) = read_publication(bucket) {
        return Some(bucket_key(&publication.document_path, true));
    }
    let published = published_root(bucket);
    if let Ok(document_path) = read_identity(&published) {
        if matches_bucket(&document_path, bucket) {
            return Some(bucket_key(&document_path, true));
        }
    }
    for storage in [published.as_path(), bucket] {
        let Ok(entries) = fs::read_dir(storage) else {
            continue;
        };
        if let Some(identity) = entries.flatten().find_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            if name != "index.json" && !version_index_name(name) {
                return None;
            }
            // An index can establish bucket identity without proving publication.
            let visible: VersionedHistoryIndex =
                serde_json::from_slice(&fs::read(entry.path()).ok()?).ok()?;
            let index = visible.index?;
            validate_index(&index, bucket, None, false).ok()?;
            Some(bucket_key(&index.document_path, true))
        }) {
            return Some(identity);
        }
    }
    None
}

fn read_folder(path: &Path) -> io::Result<Option<fs::ReadDir>> {
    match fs::read_dir(path) {
        Ok(entries) => Ok(Some(entries)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn snapshot_bodies(bucket: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let mut snapshots = Vec::new();
    for entry in read_folder(&bucket.join("snapshots"))
        .map_err(history_error)?
        .into_iter()
        .flatten()
    {
        let entry = entry.map_err(history_error)?;
        let body = entry.path();
        if body.extension().is_some_and(|ext| ext == "snap")
            && entry.file_type().map_err(history_error)?.is_file()
        {
            if let Some(id) = body
                .file_stem()
                .and_then(|stem| stem.to_str())
                .filter(|id| safe_snapshot_id(id))
            {
                snapshots.push((id.to_owned(), body));
            }
        }
    }
    Ok(snapshots)
}

fn scan_legacy_bucket(
    bucket: &Path,
    unreadable: &mut usize,
) -> Result<Vec<(String, PathBuf)>, String> {
    if let Some(bytes) = optional_read(&bucket.join("index.json")).map_err(history_error)? {
        if decode_legacy(&bytes, bucket, None).is_ok() {
            return Ok(Vec::new());
        }
        *unreadable += 1;
    }
    snapshot_bodies(bucket)
}

fn count_recovery_error(result: &mut DetachedHistory, error: impl std::fmt::Display) {
    eprintln!("Could not read history for recovery: {error}");
    result.unreadable_indexes += 1;
}

// Recovery reads existing bodies without inferring a user path from a directory hash.
pub(crate) fn read_detached_history(root: &Path) -> Result<DetachedHistory, String> {
    let mut result = DetachedHistory::default();
    let mut legacy_candidates = Vec::new();
    let mut retired_legacy = BTreeMap::new();
    let mut quarantined_legacy = BTreeSet::new();
    let mut unknown_legacy_identity = false;
    for (kind, versioned) in [("history", false), ("history-v2", true)] {
        let folders = match read_folder(&root.join(kind)) {
            Ok(folders) => folders,
            Err(error) => {
                count_recovery_error(&mut result, error);
                unknown_legacy_identity |= versioned;
                continue;
            }
        };
        for folder in folders.into_iter().flatten() {
            let folder = match folder.and_then(|entry| Ok((entry.path(), entry.file_type()?))) {
                Ok((path, file_type)) if file_type.is_dir() => path,
                Ok(_) => continue,
                Err(error) => {
                    count_recovery_error(&mut result, error);
                    unknown_legacy_identity |= versioned;
                    continue;
                }
            };
            if versioned {
                if let Err(error) = scan_current_bucket(&folder, &mut result, &mut retired_legacy) {
                    count_recovery_error(&mut result, error);
                    if let Some(identity) = legacy_bucket_identity(&folder) {
                        quarantined_legacy.insert(identity);
                    } else {
                        unknown_legacy_identity = true;
                    }
                }
            } else {
                match scan_legacy_bucket(&folder, &mut result.unreadable_indexes) {
                    Ok(candidates) => legacy_candidates.push((folder, candidates)),
                    Err(error) => count_recovery_error(&mut result, error),
                }
            }
        }
    }
    // Match old orphans only after collecting retirement evidence from the current buckets.
    for (bucket, candidates) in legacy_candidates {
        let Some(key) = bucket.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        // Without a verified identity an old orphan might belong to the damaged bucket.
        if unknown_legacy_identity || quarantined_legacy.contains(key) {
            continue;
        }
        for (id, body) in candidates {
            if retired_legacy.get(key).is_some_and(|ids| ids.contains(&id)) {
                continue;
            }
            match fs::read(&body) {
                Ok(bytes) => result.snapshots.push((body, bytes)),
                Err(error) => count_recovery_error(&mut result, error),
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.to_owned(),
            timestamp: 1,
            char_count: 1,
            line_count: 1,
            content_sha256: "test".into(),
            trigger: HistoryTrigger::ManualSave,
        }
    }

    fn directory(root: &std::path::Path) -> HistoryDirectory {
        HistoryDirectory::at(root.to_path_buf(), "/fixture.md".into()).unwrap()
    }

    fn index(ids: &[&str]) -> HistoryIndex {
        HistoryIndex {
            document_path: "/fixture.md".into(),
            entries: ids.iter().map(|id| entry(id)).collect(),
        }
    }

    fn write_legacy(history: &HistoryDirectory, ids: &[&str]) -> Vec<u8> {
        fs::create_dir_all(history.legacy.join("snapshots")).unwrap();
        let bytes = serde_json::to_vec(&HistoryIndex {
            document_path: history.document_path.clone(),
            entries: ids.iter().map(|id| entry(id)).collect(),
        })
        .unwrap();
        fs::write(history.legacy.join("index.json"), &bytes).unwrap();
        for id in ids {
            fs::write(history.legacy_snapshot_path(id), id.as_bytes()).unwrap();
        }
        bytes
    }

    fn recoveries(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        read_detached_history(root)
            .unwrap()
            .snapshots
            .into_iter()
            .collect()
    }

    fn damage_version(path: &Path) {
        let mut damaged: serde_json::Value =
            serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        damaged["version"] = serde_json::Value::String("damaged-token".into());
        fs::write(path, serde_json::to_vec(&damaged).unwrap()).unwrap();
    }

    fn v41_commit(history: &HistoryDirectory, ids: &[&str], retired: RetiredHistory) {
        let visible = VersionedHistoryIndex {
            index: Some(index(ids)),
            version: "1".into(),
        };
        let commit = HistoryCommit {
            document_path: history.document_path.clone(),
            version: 1.into(),
            retired,
        };
        fs::write(
            version_path(&history.current, 1),
            serde_json::to_vec(&visible).unwrap(),
        )
        .unwrap();
        fs::write(
            commit_path(&history.current),
            serde_json::to_vec(&commit).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn missing_commit_rejects_stale_cas_without_changing_the_first_snapshot() {
        for anchored in [false, true] {
            let root = crate::session_storage::test_directory("history-missing-head");
            let history = directory(&root.0);
            let stale = history.load().unwrap().version;
            history.write_snapshot("first", b"A", None).unwrap();
            let storage = if anchored {
                assert!(history
                    .compare_and_swap(&stale, index(&["first"]), None)
                    .unwrap());
                published_root(&history.current)
            } else {
                v41_commit(&history, &["first"], RetiredHistory::default());
                history.current.clone()
            };
            history.write_snapshot("other", b"B", None).unwrap();
            assert_eq!(history.load().unwrap().version, "1");
            let head = commit_path(&storage);
            let backup = storage.join("commit.backup");
            let first_index = version_path(&storage, 1);
            let first_body = history.snapshot_path("first").unwrap();
            let original_head = fs::read(&head).unwrap();
            let original_index = fs::read(&first_index).unwrap();
            let original_body = fs::read(&first_body).unwrap();
            fs::rename(&head, &backup).unwrap();

            assert!(history
                .load()
                .err()
                .unwrap()
                .contains("Missing history commit"));
            assert!(history
                .compare_and_swap(&stale, index(&["other"]), None)
                .is_err());
            assert!(history.write_snapshot("new", b"new", None).is_err());
            assert!(history.delete_snapshot("first", None).is_err());
            assert_eq!(fs::read(&first_index).unwrap(), original_index);
            assert_eq!(fs::read(&first_body).unwrap(), original_body);
            assert_eq!(fs::read(&backup).unwrap(), original_head);
            assert!(!head.exists());
            assert!(recoveries(&root.0).is_empty());

            fs::rename(backup, &head).unwrap();
            assert_eq!(
                history.read_snapshot("first").unwrap().as_deref(),
                Some("A")
            );
            assert_eq!(history.read_snapshot("other").unwrap(), None);
        }
    }

    #[test]
    fn missing_commit_or_required_field_keeps_cleared_legacy_history_quarantined() {
        for missing in [
            None,
            Some("retired_snapshots"),
            Some("retired_legacy_snapshots"),
            Some("document_path"),
            Some("version"),
        ] {
            let root = crate::session_storage::test_directory("history-incomplete-head");
            let history = directory(&root.0);
            let other = HistoryDirectory::at(root.0.clone(), "/other.md".into()).unwrap();
            let original = write_legacy(&history, &["target"]);
            write_legacy(&other, &["target"]);
            let base = history.load().unwrap().version;
            assert!(history.compare_and_swap(&base, index(&[]), None).unwrap());
            let storage = published_root(&history.current);

            // Exercise the v4.1 on-disk layout from the report, including direct reads before
            // truncating the old indexes. The new-layout missing head is tested separately.
            let head = commit_path(&history.current);
            fs::rename(commit_path(&storage), &head).unwrap();
            fs::rename(version_path(&storage, 1), version_path(&history.current, 1)).unwrap();
            fs::remove_dir_all(&storage).unwrap();
            fs::remove_file(publication_path(&history.current)).unwrap();
            assert_eq!(history.read_snapshot("target").unwrap(), None);

            if let Some(field) = missing {
                let mut json: serde_json::Value =
                    serde_json::from_slice(&fs::read(&head).unwrap()).unwrap();
                json.as_object_mut().unwrap().remove(field).unwrap();
                fs::write(&head, serde_json::to_vec(&json).unwrap()).unwrap();
            } else {
                fs::rename(&head, history.current.join("commit.backup")).unwrap();
            }
            assert!(history.read_snapshot("target").is_err());
            assert!(history
                .compare_and_swap(&base, index(&["target"]), None)
                .is_err());
            assert_eq!(
                fs::read(history.legacy.join("index.json")).unwrap(),
                original
            );

            for item in [&history, &other] {
                fs::write(item.legacy.join("index.json"), "{truncated").unwrap();
            }
            let recovery = read_detached_history(&root.0).unwrap();
            assert_eq!(recovery.unreadable_indexes, 3);
            assert_eq!(
                recovery.snapshots,
                [(other.legacy_snapshot_path("target"), b"target".to_vec())]
            );
            assert_eq!(
                fs::read(history.legacy_snapshot_path("target")).unwrap(),
                b"target"
            );
        }
    }

    #[test]
    fn standalone_v2_remains_compatible_until_published_layout_evidence_exists() {
        let root = crate::session_storage::test_directory("history-standalone-v2");
        let history = directory(&root.0);
        history.write_snapshot("first", b"A", None).unwrap();
        let standalone = history.current.join("index.json");
        let visible = VersionedHistoryIndex {
            index: Some(index(&["first"])),
            version: "7".into(),
        };
        let bytes = serde_json::to_vec(&visible).unwrap();
        fs::write(&standalone, &bytes).unwrap();
        assert_eq!(
            history.read_snapshot("first").unwrap().as_deref(),
            Some("A")
        );
        assert!(history
            .compare_and_swap("7", index(&["first"]), None)
            .unwrap());
        assert_eq!(history.load().unwrap().version, "8");
        fs::remove_file(commit_path(&published_root(&history.current))).unwrap();
        assert!(history.load().is_err());
        assert_eq!(fs::read(standalone).unwrap(), bytes);
    }

    fn interrupt_first_publication(root: &Path, install: bool) {
        let mut child = std::process::Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "session::tests::process_history_commit_interruption",
            ])
            .env("INKPOINT_HISTORY_TEST_INTERRUPTION", root)
            .env_remove("INKPOINT_HISTORY_TEST_PUBLISH")
            .env_remove("INKPOINT_HISTORY_TEST_INSTALL");
        if install {
            child.env("INKPOINT_HISTORY_TEST_INSTALL", "1");
        }
        assert_eq!(child.status().unwrap().code(), Some(42));
    }

    #[test]
    fn interrupted_first_rename_is_verified_before_recording_publication() {
        let root = crate::session_storage::test_directory("history-first-rename");
        let history = directory(&root.0);
        history.write_snapshot("target", b"body", None).unwrap();
        interrupt_first_publication(&root.0, true);
        let published = published_root(&history.current);
        let backup = history.current.join("published.backup");
        assert!(published.is_dir());
        assert!(!staging_root(&history.current).exists());
        assert!(matches!(
            read_publication(&history.current).unwrap().unwrap().state,
            PublicationState::Preparing { .. }
        ));

        fs::rename(&published, &backup).unwrap();
        assert!(history.load().is_err());
        assert!(history.compare_and_swap("0", index(&[]), None).is_err());
        assert!(recoveries(&root.0).is_empty());
        fs::rename(backup, published).unwrap();

        assert_eq!(history.load().unwrap().version, "1");
        assert!(matches!(
            read_publication(&history.current).unwrap().unwrap().state,
            PublicationState::Published
        ));
        assert_eq!(
            history.read_snapshot("target").unwrap().as_deref(),
            Some("body")
        );
        assert!(!history.compare_and_swap("0", index(&[]), None).unwrap());
    }

    #[test]
    fn lost_publication_directory_fences_old_versions_and_preserves_original_snapshot() {
        for adopt_v42 in [false, true] {
            let root = crate::session_storage::test_directory("history-lost-directory");
            let history = directory(&root.0);
            let stale = history.load().unwrap().version;
            history.write_snapshot("first", b"A", None).unwrap();
            assert!(history
                .compare_and_swap(&stale, index(&["first"]), None)
                .unwrap());
            if adopt_v42 {
                // Simulate an intact v4.2 directory before its first access in this build.
                fs::remove_file(publication_path(&history.current)).unwrap();
            }
            assert_eq!(history.load().unwrap().version, "1");
            history.write_snapshot("other", b"B", None).unwrap();
            let original = published_root(&history.current);
            let backup = history.current.join("published.backup");
            let files = [
                (commit_path(&original), commit_path(&backup)),
                (version_path(&original, 1), version_path(&backup, 1)),
                (identity_path(&original), identity_path(&backup)),
            ];
            let saved: Vec<_> = files
                .iter()
                .map(|(original, _)| fs::read(original).unwrap())
                .collect();
            let publication = fs::read(publication_path(&history.current)).unwrap();
            fs::rename(&original, &backup).unwrap();

            assert!(history
                .load()
                .err()
                .unwrap()
                .contains("Missing published history directory"));
            assert!(history.read_snapshot("first").is_err());
            assert!(history
                .compare_and_swap(&stale, index(&["other"]), None)
                .is_err());
            assert!(history.delete_snapshot("other", None).is_err());
            assert!(history.write_snapshot("new", b"new", None).is_err());
            assert_eq!(
                fs::read(history.snapshot_path("first").unwrap()).unwrap(),
                b"A"
            );
            assert_eq!(
                fs::read(history.snapshot_path("other").unwrap()).unwrap(),
                b"B"
            );
            assert_eq!(
                fs::read(publication_path(&history.current)).unwrap(),
                publication
            );
            for ((_, path), bytes) in files.iter().zip(saved) {
                assert_eq!(fs::read(path).unwrap(), bytes);
            }
            assert!(!original.exists());
            assert!(!staging_root(&history.current).exists());
            assert!(recoveries(&root.0).is_empty());

            fs::rename(backup, original).unwrap();
            assert_eq!(
                history.read_snapshot("first").unwrap().as_deref(),
                Some("A")
            );
            assert_eq!(history.load().unwrap().version, "1");
            assert!(!history
                .compare_and_swap(&stale, index(&["other"]), None)
                .unwrap());
        }
    }

    #[test]
    fn lost_publication_directory_cannot_revive_cleared_legacy_history() {
        let root = crate::session_storage::test_directory("history-lost-clear");
        let history = directory(&root.0);
        let other = HistoryDirectory::at(root.0.clone(), "/other.md".into()).unwrap();
        let healthy = HistoryDirectory::at(root.0.clone(), "/healthy.md".into()).unwrap();
        let original_index = write_legacy(&history, &["target"]);
        write_legacy(&other, &["target"]);
        healthy.write_snapshot("healthy", b"healthy", None).unwrap();

        let base = history.load().unwrap().version;
        assert!(history.compare_and_swap(&base, index(&[]), None).unwrap());
        assert_eq!(history.read_snapshot("target").unwrap(), None);
        let published = published_root(&history.current);
        let backup = history.current.join("published.backup");
        fs::rename(&published, &backup).unwrap();

        assert!(history.read_snapshot("target").is_err());
        assert!(history
            .compare_and_swap(&base, index(&["target"]), None)
            .is_err());
        assert!(history.delete_snapshot("target", None).is_err());
        assert_eq!(
            fs::read(history.legacy.join("index.json")).unwrap(),
            original_index
        );
        for item in [&history, &other] {
            fs::write(item.legacy.join("index.json"), "{truncated").unwrap();
        }
        let recovered = read_detached_history(&root.0).unwrap();
        assert_eq!(recovered.unreadable_indexes, 3);
        assert_eq!(
            recovered.snapshots.into_iter().collect::<BTreeMap<_, _>>(),
            BTreeMap::from([
                (other.legacy_snapshot_path("target"), b"target".to_vec()),
                (
                    healthy.snapshot_path("healthy").unwrap(),
                    b"healthy".to_vec()
                ),
            ])
        );
        assert_eq!(
            fs::read(history.legacy_snapshot_path("target")).unwrap(),
            b"target"
        );

        fs::rename(backup, published).unwrap();
        assert_eq!(history.read_snapshot("target").unwrap(), None);
    }

    #[test]
    fn publication_record_from_another_document_is_rejected() {
        let root = crate::session_storage::test_directory("history-publication-identity");
        let history = directory(&root.0);
        history.write_snapshot("target", b"body", None).unwrap();
        assert!(history
            .compare_and_swap("0", index(&["target"]), None)
            .unwrap());
        write_publication(&history.current, "/other.md", PublicationState::Published).unwrap();
        assert!(history
            .load()
            .err()
            .unwrap()
            .contains("Invalid history publication identity"));
        assert!(history.compare_and_swap("1", index(&[]), None).is_err());
        assert!(recoveries(&root.0).is_empty());
    }

    #[test]
    fn first_publication_can_retry_and_preserves_the_staged_version() {
        let root = crate::session_storage::test_directory("history-first-publication");
        let history = directory(&root.0);
        history.write_snapshot("target", b"body", None).unwrap();
        interrupt_first_publication(&root.0, false);

        let storage = history.preparing_root().unwrap();
        let first_index = version_path(&storage, 1);
        let prepared = fs::read(&first_index).unwrap();
        assert!(commit_path(&storage).exists());
        assert!(matches!(
            read_publication(&history.current).unwrap().unwrap().state,
            PublicationState::Preparing { .. }
        ));
        assert!(!published_root(&history.current).exists());
        let backup = history.current.join("staging.backup");
        fs::rename(&storage, &backup).unwrap();
        assert!(history.load().is_err());
        fs::rename(backup, &storage).unwrap();
        assert_eq!(history.load().unwrap().version, "0");
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([(history.snapshot_path("target").unwrap(), b"body".to_vec()),])
        );
        let replacement = VersionedHistoryIndex {
            index: Some(index(&["target"])),
            version: "1".into(),
        };
        assert!(history.prepare_index(&storage, 1, &replacement).is_err());
        assert_eq!(fs::read(first_index).unwrap(), prepared);

        assert!(history
            .compare_and_swap("0", index(&["target"]), None)
            .unwrap());
        assert_eq!(history.load().unwrap().version, "2");
        assert_eq!(
            history.read_snapshot("target").unwrap().as_deref(),
            Some("body")
        );
        assert_eq!(
            fs::read(version_path(&published_root(&history.current), 1)).unwrap(),
            prepared
        );
    }

    #[test]
    fn bad_bucket_lock_and_read_error_preserve_other_history_and_independent_draft() {
        let root = crate::session_storage::test_directory("history-isolated-errors");
        let data = root.0.join("md-editor");
        let healthy = directory(&data);
        healthy
            .write_snapshot("good", b"healthy history", None)
            .unwrap();
        let bad_lock = HistoryDirectory::at(data.clone(), "/bad-lock.md".into()).unwrap();
        assert_eq!(bad_lock.load().unwrap().version, "0");
        let lock = bad_lock.current.join(".lock");
        fs::remove_file(&lock).unwrap();
        fs::create_dir(&lock).unwrap();
        let bad_read = HistoryDirectory::at(data.clone(), "/bad-read.md".into()).unwrap();
        fs::create_dir_all(bad_read.current.join("snapshots").join("target.lease")).unwrap();
        fs::write(bad_read.snapshot_path("target").unwrap(), b"quarantined").unwrap();

        let recovered = read_detached_history(&data).unwrap();
        assert_eq!(recovered.unreadable_indexes, 2);
        assert_eq!(
            recovered.snapshots,
            [(
                healthy.snapshot_path("good").unwrap(),
                b"healthy history".to_vec()
            )]
        );
        assert_eq!(
            fs::read(bad_read.snapshot_path("target").unwrap()).unwrap(),
            b"quarantined"
        );

        // Exercise the real list command in a separate process with an isolated data directory.
        #[cfg(target_os = "linux")]
        {
            let drafts = data.join("sessions/drafts");
            fs::create_dir_all(&drafts).unwrap();
            fs::write(drafts.join("independent.draft.md"), b"independent draft").unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "session::tests::process_list_after_history_bucket_fault",
                ])
                .env("XDG_DATA_HOME", &root.0)
                .env("INKPOINT_HISTORY_TEST_LIST", "1")
                .status()
                .unwrap();
            assert!(status.success());
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn process_list_after_history_bucket_fault() {
        if std::env::var_os("INKPOINT_HISTORY_TEST_LIST").is_none() {
            return;
        }
        let list = tauri::async_runtime::block_on(crate::recovery::list_recovery_drafts()).unwrap();
        let json = serde_json::to_value(list).unwrap();
        assert_eq!(json["preservedUnreadable"], 2);
        let drafts = json["drafts"].as_array().unwrap();
        assert_eq!(drafts.len(), 2);
        assert!(drafts.iter().any(
            |draft| draft["markdown"] == "healthy history" && draft["historySnapshot"] == true
        ));
        assert!(drafts
            .iter()
            .any(|draft| draft["markdown"] == "independent draft"
                && draft["historySnapshot"] == false));
    }

    #[test]
    fn truncated_commit_quarantines_its_legacy_bucket_without_hiding_other_legacy_bodies() {
        let root = crate::session_storage::test_directory("history-legacy-quarantine");
        let damaged = directory(&root.0);
        let other = HistoryDirectory::at(root.0.clone(), "/other.md".into()).unwrap();
        write_legacy(&damaged, &["same-id"]);
        write_legacy(&other, &["same-id"]);
        let base = damaged.load().unwrap().version;
        assert!(damaged.compare_and_swap(&base, index(&[]), None).unwrap());
        for history in [&damaged, &other] {
            fs::write(history.legacy.join("index.json"), "{truncated").unwrap();
        }
        fs::write(commit_path(&published_root(&damaged.current)), "{truncated").unwrap();

        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([(other.legacy_snapshot_path("same-id"), b"same-id".to_vec())])
        );
        assert_eq!(
            fs::read(damaged.legacy_snapshot_path("same-id")).unwrap(),
            b"same-id"
        );
        assert_eq!(
            fs::read_to_string(commit_path(&published_root(&damaged.current))).unwrap(),
            "{truncated"
        );

        fs::remove_file(version_path(&published_root(&damaged.current), 1)).unwrap();
        assert!(recoveries(&root.0).contains_key(&other.legacy_snapshot_path("same-id")));
        fs::remove_file(identity_path(&published_root(&damaged.current))).unwrap();
        assert!(recoveries(&root.0).contains_key(&other.legacy_snapshot_path("same-id")));
        fs::remove_file(publication_path(&damaged.current)).unwrap();
        // Without a surviving identity, no old orphan is safe to publish.
        assert!(recoveries(&root.0).is_empty());
        assert!(other.legacy_snapshot_path("same-id").exists());
    }

    #[test]
    fn unacknowledged_commit_body_is_protected_and_clear_fences_the_old_version() {
        let root = crate::session_storage::test_directory("history-fence");
        let writer = directory(&root.0);
        assert_eq!(writer.load().unwrap().version, "0");
        writer.write_snapshot("snapshot-a", b"A", None).unwrap();
        assert!(writer
            .compare_and_swap("0", index(&["snapshot-a"]), None)
            .unwrap());
        let reopened = directory(&root.0);
        reopened.delete_snapshot("snapshot-a", None).unwrap();
        assert_eq!(
            reopened.read_snapshot("snapshot-a").unwrap().as_deref(),
            Some("A")
        );
        let base = reopened.load().unwrap().version;
        assert!(reopened.compare_and_swap(&base, index(&[]), None).unwrap());
        assert!(!writer
            .compare_and_swap(&base, index(&["snapshot-a"]), None)
            .unwrap());
        assert_eq!(directory(&root.0).load().unwrap().version, "2");
        assert_eq!(
            directory(&root.0).read_snapshot("snapshot-a").unwrap(),
            None
        );
    }

    #[test]
    fn reload_after_snapshot_claim_lets_new_generation_clean_prune_and_cas() {
        let root = crate::session_storage::test_directory("history-reload-claim");
        let history = directory(&root.0);
        let leases = WindowLeases::default();
        let old = HistoryOwner {
            leases: &leases,
            window: "main",
            generation: 1,
        };
        let new = HistoryOwner {
            leases: &leases,
            window: "main",
            generation: 2,
        };
        history.write_snapshot("old", b"old", Some(old)).unwrap();
        let (_, old_lease) = history.markers("old").unwrap();
        assert!(lease_is_held(&old_lease).unwrap());
        leases.advance_generation("main", 2);
        assert!(!lease_is_held(&old_lease).unwrap());
        assert!(history.write_snapshot("old", b"old", Some(old)).is_err());
        assert!(!lease_is_held(&old_lease).unwrap());

        // Reload happened after the old page claimed this snapshot but before CAS/finish.
        history.delete_snapshot("old", Some(new)).unwrap();
        assert!(!history.snapshot_path("old").unwrap().exists());
        assert!(!old_lease.exists());

        history.write_snapshot("keep", b"keep", Some(new)).unwrap();
        let (_, keep_lease) = history.markers("keep").unwrap();
        assert!(lease_is_held(&keep_lease).unwrap());
        assert!(leases
            .release(&keep_lease, &LeaseOwner::new("main", 1), false)
            .is_err());
        assert!(lease_is_held(&keep_lease).unwrap());
        assert!(history
            .compare_and_swap("0", index(&["keep"]), Some(new))
            .unwrap());
        assert_eq!(
            history.read_snapshot("keep").unwrap().as_deref(),
            Some("keep")
        );
        assert!(!keep_lease.exists());

        history.write_snapshot("next", b"next", Some(new)).unwrap();
        assert!(history
            .compare_and_swap("1", index(&["next"]), Some(new))
            .unwrap());
        assert!(history
            .read_locked()
            .unwrap()
            .retired
            .retired_snapshots
            .contains("keep"));
        history.delete_snapshot("keep", Some(new)).unwrap();
        assert!(!history.snapshot_path("keep").unwrap().exists());
        assert!(history
            .compare_and_swap("2", index(&["next"]), Some(new))
            .unwrap());
        assert!(!history.read_locked().unwrap().retired.contains("keep"));
        assert_eq!(
            history.read_snapshot("next").unwrap().as_deref(),
            Some("next")
        );
        assert!(history
            .write_snapshot("stale", b"stale", Some(old))
            .is_err());
    }

    #[test]
    fn recovery_distinguishes_active_interrupted_retired_and_unmarked_bodies() {
        let root = crate::session_storage::test_directory("history-pending");
        let history = directory(&root.0);
        let leases = WindowLeases::default();
        let owner = HistoryOwner {
            leases: &leases,
            window: "writer",
            generation: 1,
        };
        history
            .write_snapshot("published", b"committed", Some(owner))
            .unwrap();
        assert!(history
            .compare_and_swap("0", index(&["published"]), Some(owner))
            .unwrap());
        history
            .write_snapshot("interrupted", b"orphan", Some(owner))
            .unwrap();
        assert!(read_detached_history(&root.0).unwrap().snapshots.is_empty());
        assert!(history.delete_snapshot("interrupted", None).is_err());
        drop(leases);
        let orphan = history.snapshot_path("interrupted").unwrap();
        assert_eq!(
            read_detached_history(&root.0).unwrap().snapshots,
            [(orphan, b"orphan".to_vec())]
        );
        assert_eq!(history.read_snapshot("interrupted").unwrap(), None);

        // Simulate a crash immediately after the index retired a snapshot, before its body was cleaned.
        let published = history.snapshot_path("published").unwrap();
        fs::write(published.with_extension("unpublished"), b"").unwrap();
        assert!(history.compare_and_swap("1", index(&[]), None).unwrap());
        fs::write(
            history.snapshot_path("unknown").unwrap(),
            b"unknown provenance",
        )
        .unwrap();
        assert!(published.exists());
        assert!(history
            .read_locked()
            .unwrap()
            .retired
            .retired_snapshots
            .contains("published"));
        assert_eq!(read_detached_history(&root.0).unwrap().snapshots.len(), 1);
        history.delete_snapshot("published", None).unwrap();
        assert!(!published.exists());
        assert!(history.read_locked().unwrap().retired.contains("published"));
        assert!(history.compare_and_swap("2", index(&[]), None).unwrap());
        assert!(!history
            .read_locked()
            .unwrap()
            .retired
            .retired_snapshots
            .contains("published"));
    }

    #[test]
    fn invalid_version_or_identity_recovers_readable_bodies_without_reviving_deleted_history() {
        let root = crate::session_storage::test_directory("history-damaged-token");
        let history = directory(&root.0);
        history.write_snapshot("retired", b"old", None).unwrap();
        history
            .write_snapshot("readable", b"retained", None)
            .unwrap();
        assert!(history
            .compare_and_swap("0", index(&["retired", "readable"]), None)
            .unwrap());
        assert!(history
            .compare_and_swap("1", index(&["readable"]), None)
            .unwrap());
        let path = version_path(&published_root(&history.current), 2);
        let mut damaged: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        damaged["version"] = serde_json::Value::String("damaged-token".into());
        let bytes = serde_json::to_vec(&damaged).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(history
            .load()
            .err()
            .unwrap()
            .starts_with("history-index-unreadable:"));
        let recovery = read_detached_history(&root.0).unwrap();
        assert_eq!(recovery.unreadable_indexes, 1);
        assert_eq!(
            recovery.snapshots,
            [(
                history.snapshot_path("readable").unwrap(),
                b"retained".to_vec()
            )]
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(
            fs::read(history.snapshot_path("retired").unwrap()).unwrap(),
            b"old"
        );

        damaged["version"] = serde_json::Value::String("1".into());
        fs::write(&path, serde_json::to_vec(&damaged).unwrap()).unwrap();
        assert!(history.load().is_err());
        assert_eq!(
            read_detached_history(&root.0).unwrap().snapshots,
            recovery.snapshots
        );

        damaged["version"] = serde_json::Value::String("2".into());
        damaged["index"]["documentPath"] = serde_json::Value::String("/another.md".into());
        fs::write(&path, serde_json::to_vec(&damaged).unwrap()).unwrap();
        assert!(history.load().is_err());
        assert_eq!(
            read_detached_history(&root.0).unwrap().unreadable_indexes,
            1
        );

        // A truncated index cannot erase the separate deletion evidence.
        fs::write(&path, "{truncated").unwrap();
        let recovery = read_detached_history(&root.0).unwrap();
        assert_eq!(recovery.snapshots.len(), 1);
        assert_eq!(recovery.snapshots[0].1, b"retained");

        damage_version(&commit_path(&published_root(&history.current)));
        assert!(history.load().is_err());
        assert_eq!(
            read_detached_history(&root.0).unwrap().snapshots,
            recovery.snapshots
        );
    }

    #[test]
    fn failed_cleanup_preflight_cannot_retire_another_snapshot() {
        let root = crate::session_storage::test_directory("history-failed-cleanup");
        let history = directory(&root.0);
        for id in ["retired", "readable"] {
            history.write_snapshot(id, id.as_bytes(), None).unwrap();
        }
        assert!(history
            .compare_and_swap("0", index(&["retired", "readable"]), None)
            .unwrap());
        assert!(history
            .compare_and_swap("1", index(&["readable"]), None)
            .unwrap());
        fs::remove_file(history.snapshot_path("retired").unwrap()).unwrap();
        let retired_lease = history.markers("retired").unwrap().1;
        fs::create_dir(&retired_lease).unwrap();

        let commit = fs::read(commit_path(&published_root(&history.current))).unwrap();
        assert_eq!(
            history.compare_and_swap("2", index(&[]), None).unwrap_err(),
            history_error(lease_is_held(&retired_lease).unwrap_err())
        );
        assert_eq!(
            fs::read(commit_path(&published_root(&history.current))).unwrap(),
            commit
        );
        assert_eq!(
            history.read_snapshot("readable").unwrap().as_deref(),
            Some("readable")
        );
        let body = history.snapshot_path("readable").unwrap();
        assert!(!body.with_extension("retired").exists());
        damage_version(&version_path(&published_root(&history.current), 2));
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([(body, b"readable".to_vec())])
        );
    }

    #[test]
    fn exhausted_previous_version_and_bare_marker_leave_body_recoverable() {
        let root = crate::session_storage::test_directory("history-exhausted-version");
        let history = directory(&root.0);
        history.write_snapshot("readable", b"body", None).unwrap();
        let path = history.current.join("index.json");
        let version = u64::MAX.to_string();
        let bytes = serde_json::to_vec(&VersionedHistoryIndex {
            version: version.clone(),
            index: Some(index(&["readable"])),
        })
        .unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(history
            .compare_and_swap(&version, index(&[]), None)
            .unwrap_err()
            .contains("version exhausted"));
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(
            history.read_snapshot("readable").unwrap().as_deref(),
            Some("body")
        );

        let body = history.snapshot_path("readable").unwrap();
        assert!(!body.with_extension("retired").exists());
        // A previous build could have left this marker before publishing its index.
        fs::write(body.with_extension("retired"), b"").unwrap();
        damage_version(&path);
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([(body, b"body".to_vec())])
        );
    }

    #[test]
    fn process_history_commit_interruption() {
        let Some(root) = std::env::var_os("INKPOINT_HISTORY_TEST_INTERRUPTION") else {
            return;
        };
        let writer = directory(&PathBuf::from(root));
        let _guard = lock(&writer.current).unwrap();
        let first = !published_root(&writer.current).is_dir();
        let storage = writer.preparing_root().unwrap();
        let version = writer
            .next_version(&storage, if first { 0 } else { 1 })
            .unwrap();
        let commit = HistoryCommit {
            document_path: writer.document_path.clone(),
            version: version.into(),
            retired: if first {
                RetiredHistory::default()
            } else {
                RetiredHistory {
                    retired_snapshots: BTreeSet::from(["target".to_owned()]),
                    ..RetiredHistory::default()
                }
            },
        };

        writer
            .prepare_index(
                &storage,
                version,
                &VersionedHistoryIndex {
                    index: Some(if first {
                        index(&["target"])
                    } else {
                        index(&[])
                    }),
                    version: version.to_string(),
                },
            )
            .unwrap();
        if std::env::var_os("INKPOINT_HISTORY_TEST_PUBLISH").is_some() {
            writer.publish_index(&storage, &commit).unwrap();
        } else if first {
            writer.prepare_publication(&storage, &commit).unwrap();
            if std::env::var_os("INKPOINT_HISTORY_TEST_INSTALL").is_some() {
                writer.install_publication(&storage).unwrap();
            }
        }
        // Exit while holding the lock so neither the reply nor cleanup is delivered.
        std::process::exit(42);
    }

    #[test]
    fn prepared_index_and_published_commit_are_distinct_across_reopen() {
        let root = crate::session_storage::test_directory("history-publication-boundary");
        let writer = directory(&root.0);
        writer.write_snapshot("target", b"body", None).unwrap();
        assert!(writer
            .compare_and_swap("0", index(&["target"]), None)
            .unwrap());
        let body = writer.snapshot_path("target").unwrap();
        let old_path = version_path(&published_root(&writer.current), 1);
        let interrupt = |publish: bool| {
            let mut process = std::process::Command::new(std::env::current_exe().unwrap());
            process
                .args([
                    "--exact",
                    "session::tests::process_history_commit_interruption",
                ])
                .env("INKPOINT_HISTORY_TEST_INTERRUPTION", &root.0)
                .env_remove("INKPOINT_HISTORY_TEST_PUBLISH");
            if publish {
                process.env("INKPOINT_HISTORY_TEST_PUBLISH", "1");
            }
            assert_eq!(process.status().unwrap().code(), Some(42));
        };

        // Reopen after preparing the replacement but before publishing the commit.
        interrupt(false);
        let reopened = directory(&root.0);
        assert_eq!(reopened.load().unwrap().version, "1");
        assert_eq!(
            reopened.read_snapshot("target").unwrap().as_deref(),
            Some("body")
        );
        fs::write(&old_path, "{truncated").unwrap();
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([(body.clone(), b"body".to_vec())])
        );

        // Reopen just after publishing, before any index or body cleanup.
        interrupt(true);
        let reopened = directory(&root.0);
        assert_eq!(reopened.load().unwrap().version, "3");
        assert_eq!(reopened.read_snapshot("target").unwrap(), None);
        fs::write(
            version_path(&published_root(&writer.current), 3),
            "{truncated",
        )
        .unwrap();
        assert!(recoveries(&root.0).is_empty());
        assert_eq!(fs::read(&body).unwrap(), b"body");
    }

    #[test]
    fn clearing_legacy_history_preserves_backups_and_recovers_new_and_unpublished_bodies() {
        let root = crate::session_storage::test_directory("history-legacy-clear");
        let history = directory(&root.0);
        let other = HistoryDirectory::at(root.0.clone(), "/other.md".into()).unwrap();
        let legacy_index = write_legacy(&history, &["old-a", "old-b"]);
        write_legacy(&other, &["old-a"]);

        let base = history.load().unwrap().version;
        assert!(history.compare_and_swap(&base, index(&[]), None).unwrap());
        for id in ["old-a", "old-b"] {
            assert_eq!(history.read_snapshot(id).unwrap(), None);
            history.delete_snapshot(id, None).unwrap();
            assert_eq!(
                fs::read(history.legacy_snapshot_path(id)).unwrap(),
                id.as_bytes()
            );
        }
        assert_eq!(
            fs::read(history.legacy.join("index.json")).unwrap(),
            legacy_index
        );
        fs::write(history.legacy.join("index.json"), "{truncated").unwrap();
        fs::write(other.legacy.join("index.json"), "{truncated").unwrap();
        let unrelated = (other.legacy_snapshot_path("old-a"), b"old-a".to_vec());
        assert_eq!(recoveries(&root.0), BTreeMap::from([unrelated.clone()]));

        history.write_snapshot("new", b"new", None).unwrap();
        assert!(history
            .compare_and_swap("1", index(&["new"]), None)
            .unwrap());
        assert_eq!(
            history.read_snapshot("new").unwrap().as_deref(),
            Some("new")
        );
        history
            .write_snapshot("pending", b"unpublished", None)
            .unwrap();
        let pending = (
            history.snapshot_path("pending").unwrap(),
            b"unpublished".to_vec(),
        );
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([unrelated.clone(), pending.clone()])
        );
        damage_version(&version_path(&published_root(&history.current), 2));
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([
                unrelated,
                pending,
                (history.snapshot_path("new").unwrap(), b"new".to_vec()),
            ])
        );
    }

    #[test]
    fn single_delete_after_migration_retires_only_the_target_legacy_identity() {
        let root = crate::session_storage::test_directory("history-legacy-delete");
        let history = directory(&root.0);
        write_legacy(&history, &["target", "retained"]);
        let base = history.load().unwrap().version;
        assert!(history
            .compare_and_swap(&base, index(&["target", "retained"]), None)
            .unwrap());
        fs::write(history.legacy.join("index.json"), "{truncated").unwrap();
        assert!(history
            .compare_and_swap("1", index(&["retained"]), None)
            .unwrap());
        assert_eq!(history.read_snapshot("target").unwrap(), None);
        assert_eq!(
            history.read_snapshot("retained").unwrap().as_deref(),
            Some("retained")
        );
        history.delete_snapshot("target", None).unwrap();
        assert_eq!(
            fs::read(history.legacy_snapshot_path("target")).unwrap(),
            b"target"
        );
        let retained = (
            history.legacy_snapshot_path("retained"),
            b"retained".to_vec(),
        );
        assert_eq!(recoveries(&root.0), BTreeMap::from([retained.clone()]));
        fs::write(
            version_path(&published_root(&history.current), 2),
            "{truncated",
        )
        .unwrap();
        assert_eq!(
            recoveries(&root.0),
            BTreeMap::from([
                retained,
                (
                    history.snapshot_path("retained").unwrap(),
                    b"retained".to_vec()
                ),
            ])
        );
    }

    #[test]
    fn process_history_writer() {
        let Some(root) = std::env::var_os("INKPOINT_HISTORY_TEST_ROOT") else {
            return;
        };
        let root = PathBuf::from(root);
        let id = std::env::var("INKPOINT_HISTORY_TEST_WRITER").unwrap();
        let history = directory(&root);
        let leases = WindowLeases::default();
        let owner = HistoryOwner {
            leases: &leases,
            window: &id,
            generation: 1,
        };
        history
            .write_snapshot(&id, id.as_bytes(), Some(owner))
            .unwrap();
        let base = history.load().unwrap();
        assert_eq!(base.version, "0");
        fs::write(root.join(format!("{id}.ready")), b"").unwrap();
        let start = std::time::Instant::now();
        while !root.join("start").exists() {
            assert!(start.elapsed() < std::time::Duration::from_secs(10));
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        if !history
            .compare_and_swap(&base.version, index(&[&id]), Some(owner))
            .unwrap()
        {
            fs::write(root.join("conflict"), b"").unwrap();
            let base = history.load().unwrap();
            let mut next = base.index.unwrap();
            next.entries.push(entry(&id));
            assert!(history
                .compare_and_swap(&base.version, next, Some(owner))
                .unwrap());
        }
    }

    #[test]
    fn independent_processes_preserve_both_history_commits() {
        use std::{
            process::Command,
            thread,
            time::{Duration, Instant},
        };
        let root = crate::session_storage::test_directory("history-processes");
        let mut children = ["writer-a", "writer-b"].map(|id| {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "session::tests::process_history_writer"])
                .env("INKPOINT_HISTORY_TEST_ROOT", &root.0)
                .env("INKPOINT_HISTORY_TEST_WRITER", id)
                .spawn()
                .unwrap()
        });
        let start = Instant::now();
        let ready =
            || root.0.join("writer-a.ready").exists() && root.0.join("writer-b.ready").exists();
        while !ready() && start.elapsed() < Duration::from_secs(10) {
            thread::sleep(Duration::from_millis(5));
        }
        let started = ready();
        let recovered_while_writing = read_detached_history(&root.0).unwrap().snapshots;
        fs::write(root.0.join("start"), b"").unwrap();
        let success = children
            .each_mut()
            .map(|process| process.wait().unwrap().success());
        assert!(started && success == [true, true]);
        assert!(recovered_while_writing.is_empty());
        assert!(root.0.join("conflict").exists());
        let history = directory(&root.0);
        assert_eq!(history.load().unwrap().index.unwrap().entries.len(), 2);
        assert_eq!(
            history.read_snapshot("writer-a").unwrap().as_deref(),
            Some("writer-a")
        );
        assert_eq!(
            history.read_snapshot("writer-b").unwrap().as_deref(),
            Some("writer-b")
        );
    }
}
