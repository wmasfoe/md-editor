//! A registry of live draft protections, ordered by the time protection was acquired.

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::file_identity::{file_id, FileId};

use super::{coordination_root, open_lock, os_lock, Affected, Route, WriteGuard};

const MAX_JS_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
static INSTANCE: Mutex<Option<Instance>> = Mutex::new(None);
type PinnedDrafts = HashMap<(String, String), Vec<File>>;
static DRAFT_HANDLES: Mutex<Option<PinnedDrafts>> = Mutex::new(None);

#[derive(Default, Deserialize, Serialize)]
struct Registry {
    records: Vec<Record>,
}

#[derive(Deserialize, Serialize)]
struct Record {
    instance: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lease_identity: Option<LeaseIdentity>,
    window: String,
    document: String,
    revision: u64,
    draft: Option<Draft>,
}

#[derive(Deserialize, Serialize)]
struct Draft {
    path: PathBuf,
    route: Route,
}

struct Instance {
    id: String,
    lease_identity: LeaseIdentity,
    _lease: File,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
struct LeaseIdentity {
    file: FileId,
    created: Option<SystemTime>,
}

impl LeaseIdentity {
    fn read(file: &File) -> io::Result<Self> {
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Self {
            file: file_id(file)?,
            created: metadata.created().ok(),
        })
    }
}

#[derive(Clone, Copy)]
struct LeaseObservation {
    identity: LeaseIdentity,
    held: bool,
}

#[derive(Default)]
struct LeaseScan {
    // None is an unverifiable lease. Its records stay available for path matching.
    observed: HashMap<String, Option<LeaseObservation>>,
    dead: HashMap<String, LeaseIdentity>,
}

impl LeaseScan {
    fn verified(&self, record: &Record) -> Option<LeaseObservation> {
        // Legacy records and missing or substituted leases cannot prove death.
        // Keep their path and identity evidence scoped to matching operations.
        let expected = record.lease_identity?;
        let lease = self.observed.get(&record.instance).copied().flatten()?;
        (lease.identity == expected).then_some(lease)
    }
}

// The integration registers this command in the application's invoke handler.
#[allow(dead_code)]
#[tauri::command]
pub(crate) async fn set_document_protection(
    window: WebviewWindow,
    document_id: String,
    revision: u64,
    path: Option<String>,
) -> Result<(), String> {
    let label = window.label().to_owned();
    if !crate::platform_contract::is_editor_webview(&label) {
        return Err("non-main-webview".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        set(
            &label,
            &document_id,
            revision,
            path.as_deref().map(Path::new),
        )
        .map_err(|error| format!("document-protection-failed:{error}"))
    })
    .await
    .map_err(|error| format!("document-protection-join-failed:{error}"))?
}

pub(super) fn set(
    window: &str,
    document: &str,
    revision: u64,
    path: Option<&Path>,
) -> io::Result<()> {
    if document.is_empty() || document.len() > 512 || revision > MAX_JS_SAFE_INTEGER {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let root = coordination_root()?;
    let (id, lease_identity) = instance_registration(&root)?;
    // Ignore an old request even if its payload path no longer resolves.
    {
        let _lock = open_lock(&root.join("drafts.lock"), true, true)?;
        if read_registry(&root)?.is_stale(&id, window, document, revision) {
            return Ok(());
        }
    }
    let inspected = path.map(Route::inspect).transpose()?;
    let _target = inspected
        .as_ref()
        .map(|route| WriteGuard::acquire(&[route]))
        .transpose()?;
    let _lock = open_lock(&root.join("drafts.lock"), true, true)?;
    let mut registry = read_registry(&root)?;
    if registry.is_stale(&id, window, document, revision) {
        return Ok(());
    }
    let leases = registry.remove_dead(&root);
    let (draft, pinned) = match path.zip(inspected) {
        Some((path, mut route)) => {
            route.still_current(path)?;
            let pinned = route.take_pins();
            (
                Some(Draft {
                    path: path.to_path_buf(),
                    route,
                }),
                pinned,
            )
        }
        None => (None, Vec::new()),
    };
    let next = Record {
        instance: id,
        lease_identity: Some(lease_identity),
        window: window.into(),
        document: document.into(),
        revision,
        draft,
    };
    if let Some(index) = registry
        .records
        .iter()
        .position(|record| record.same_owner(&next))
    {
        let previous = &registry.records[index];
        let same_draft = previous
            .draft
            .as_ref()
            .zip(next.draft.as_ref())
            .is_some_and(|(before, after)| before.route.same_entry(&after.route));
        if same_draft {
            registry.records[index] = next;
        } else {
            registry.records.remove(index);
            registry.records.push(next);
        }
    } else {
        registry.records.push(next);
    }
    let mut pins = DRAFT_HANDLES
        .lock()
        .map_err(|_| io::Error::other("draft handles lock poisoned"))?;
    write_registry(&root, &registry)?;
    // Never let an identity in a live registration be recycled while that
    // registration remains on disk. Even replaced files and ancestors stay pinned.
    let key = (window.to_owned(), document.to_owned());
    let pins = pins.get_or_insert_with(HashMap::new);
    if pinned.is_empty() {
        pins.remove(&key);
    } else {
        pins.insert(key, pinned);
    }
    remove_leases(&root, &leases.dead);
    Ok(())
}

pub(super) fn protected_error() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "target-has-unsaved-document",
    )
}

pub(super) fn check_registry(
    root: &Path,
    targets: &[Affected<'_>],
    owned_source: Option<(&str, &Route)>,
) -> io::Result<()> {
    let owned = owned_source
        .map(|(window, route)| {
            INSTANCE
                .lock()
                .map(|instance| {
                    instance
                        .as_ref()
                        .map(|instance| (window, route, instance.id.clone()))
                })
                .map_err(|_| io::Error::other("instance lock poisoned"))
        })
        .transpose()?
        .flatten();
    let (registry, leases) = {
        let _lock = open_lock(&root.join("drafts.lock"), true, true)?;
        let mut registry = read_registry(root)?;
        let before = registry.records.len();
        let leases = registry.remove_dead(root);
        if registry.records.len() != before {
            write_registry(root, &registry)?;
            remove_leases(root, &leases.dead);
        }
        (registry, leases)
    };
    // The captured route and original spelling remain evidence even when the
    // live path becomes unreadable or a symlink loses its referent.
    let drafts: Vec<_> = registry
        .records
        .iter()
        .filter_map(|record| {
            record
                .draft
                .as_ref()
                .map(|draft| (record, draft, Route::inspect(&draft.path).ok()))
        })
        .collect();
    for target in targets {
        let overlapping = drafts.iter().filter(|(_, draft, current)| {
            target.route.overlaps(&draft.route, target.descendants)
                || target.route.overlaps_name(&draft.path, target.descendants)
                || current
                    .as_ref()
                    .is_some_and(|current| target.route.overlaps(current, target.descendants))
        });
        let mut first_owner = None;
        for (record, draft, current) in overlapping {
            // Registration order grants priority only among live drafts on
            // this exact entry. Alias overlaps and unverified leases always block.
            if target.descendants
                || !target.route.same_entry(&draft.route)
                || current
                    .as_ref()
                    .is_some_and(|current| !target.route.same_entry(current))
                || !leases.verified(record).is_some_and(|lease| lease.held)
            {
                return Err(protected_error());
            }
            first_owner.get_or_insert(record);
        }
        if let Some(record) = first_owner {
            let own_save = owned.as_ref().is_some_and(|(window, source, instance)| {
                *window == record.window
                    && *instance == record.instance
                    && target.route.same_entry(source)
            });
            if !own_save {
                return Err(protected_error());
            }
        }
    }
    Ok(())
}

impl Record {
    fn same_owner(&self, other: &Self) -> bool {
        self.instance == other.instance
            && self.window == other.window
            && self.document == other.document
    }
}

impl Registry {
    fn is_stale(&self, instance: &str, window: &str, document: &str, revision: u64) -> bool {
        self.records.iter().any(|record| {
            record.instance == instance
                && record.window == window
                && record.document == document
                && record.revision >= revision
        })
    }

    fn remove_dead(&mut self, root: &Path) -> LeaseScan {
        let mut scan = LeaseScan::default();
        for record in &self.records {
            scan.observed
                .entry(record.instance.clone())
                .or_insert_with(|| observe_lease(root, &record.instance));
        }
        self.records.retain(|record| {
            let Some(lease) = scan.verified(record).filter(|lease| !lease.held) else {
                return true;
            };
            scan.dead.insert(record.instance.clone(), lease.identity);
            false
        });
        // Keep the lease if another record for this instance still has unverified evidence.
        for record in &self.records {
            scan.dead.remove(&record.instance);
        }
        scan
    }
}

fn open_lease(path: &Path) -> io::Result<(File, LeaseIdentity)> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // A read error or missing name must never recreate the lease.
    let file = OpenOptions::new().read(true).write(true).open(path)?;
    let identity = LeaseIdentity::read(&file)?;
    Ok((file, identity))
}

fn observe_lease(root: &Path, id: &str) -> Option<LeaseObservation> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
        return None;
    }
    let path = root.join(id);
    let (lease, identity) = open_lease(&path).ok()?;
    let held = match os_lock::lock(&lease, true, false) {
        Ok(()) => false,
        Err(error) if error.kind() == io::ErrorKind::WouldBlock => true,
        Err(_) => return None,
    };
    // A lease removed or replaced while probing cannot establish liveness.
    let (_, named_identity) = open_lease(&path).ok()?;
    (identity == named_identity).then_some(LeaseObservation { identity, held })
}

fn remove_leases(root: &Path, dead: &HashMap<String, LeaseIdentity>) {
    // Remove lease files only after their registry entries are durably replaced.
    for (id, expected) in dead {
        let path = root.join(id);
        if open_lease(&path).is_ok_and(|(_, identity)| identity == *expected) {
            let _ = fs::remove_file(path);
        }
    }
}

fn instance_registration(root: &Path) -> io::Result<(String, LeaseIdentity)> {
    let mut instance = INSTANCE
        .lock()
        .map_err(|_| io::Error::other("instance lock poisoned"))?;
    if let Some(instance) = instance.as_ref() {
        return Ok((instance.id.clone(), instance.lease_identity));
    }
    let id = unique_name()?;
    let lease = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(root.join(&id))?;
    let lease_identity = LeaseIdentity::read(&lease)?;
    os_lock::lock(&lease, true, false)?;
    *instance = Some(Instance {
        id: id.clone(),
        lease_identity,
        _lease: lease,
    });
    Ok((id, lease_identity))
}

fn unique_name() -> io::Result<String> {
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos();
    Ok(format!("{}-{time}", std::process::id()))
}

fn read_registry(root: &Path) -> io::Result<Registry> {
    match File::open(root.join("drafts.json")) {
        Ok(file) => serde_json::from_reader(file).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Registry::default()),
        Err(error) => Err(error),
    }
}

fn write_registry(root: &Path, registry: &Registry) -> io::Result<()> {
    let temp = root.join(format!("drafts-{}.tmp", unique_name()?));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        serde_json::to_writer(&mut file, registry).map_err(io::Error::other)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, root.join("drafts.json"))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
