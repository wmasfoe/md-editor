//! Durable, process-safe storage for desktop drafts and history.

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
};

use crate::file_identity::{file_id, FileId};

pub(crate) fn data_root() -> Result<PathBuf, String> {
    dirs::data_dir()
        .map(|path| path.join("md-editor"))
        .ok_or_else(|| "Cannot resolve app data directory".into())
}

pub(crate) fn optional_read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn sync_directory(_path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(_path)?.sync_all()?;
    Ok(())
}

pub(crate) fn ensure_directory(path: &Path) -> io::Result<()> {
    if path.is_dir() {
        return Ok(());
    }
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        ensure_directory(parent)?;
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::AlreadyExists && path.is_dir() => (),
            Err(error) => return Err(error),
        }
        sync_directory(parent)?;
    }
    Ok(())
}

/// Writes a complete sibling before publishing it. Readers only open the target name.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static SERIAL: AtomicU64 = AtomicU64::new(0);
    let parent = path.parent().ok_or(ErrorKind::InvalidInput)?;
    let (temporary, mut file) = loop {
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let temporary = parent.join(format!(".pending-{}-{serial}", std::process::id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&temporary) {
            Ok(file) => break (temporary, file),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };
    let prepared = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    let result = prepared
        .and_then(|()| replace(&temporary, path))
        .and_then(|()| sync_directory(parent));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(unix)]
fn replace(source: &Path, target: &Path) -> io::Result<()> {
    fs::rename(source, target)
}

#[cfg(windows)]
fn replace(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(source: *const u16, target: *const u16, flags: u32) -> i32;
    }
    let encode = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let source = encode(source);
    let target = encode(target);
    const REPLACE_EXISTING: u32 = 1;
    const WRITE_THROUGH: u32 = 8;
    // SAFETY: both paths are live, NUL-terminated UTF-16 buffers for the duration of the call.
    if unsafe {
        MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            REPLACE_EXISTING | WRITE_THROUGH,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The sentinel stays in place. Dropping the handle releases the OS lock, including on process exit.
pub(crate) fn lock(directory: &Path) -> io::Result<File> {
    ensure_directory(directory)?;
    crate::file_lock::open_lock(&directory.join(".lock"), true, true)
}

/// A lease belongs to one page generation, not just a window label. Reloading a
/// window advances its generation and revokes every lease from the old page.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LeaseOwner {
    pub(crate) window: String,
    pub(crate) generation: u64,
}

impl LeaseOwner {
    pub(crate) fn new(window: &str, generation: u64) -> Self {
        Self {
            window: window.into(),
            generation,
        }
    }
}

struct LeaseEntry {
    owner: LeaseOwner,
    file: Option<File>,
}

#[derive(Default)]
struct LeaseState {
    leases: HashMap<PathBuf, LeaseEntry>,
    generations: HashMap<String, u64>,
}

impl LeaseState {
    fn accepts(&self, owner: &LeaseOwner) -> bool {
        match self.generations.get(&owner.window).copied() {
            None => true,
            Some(u64::MAX) => false,
            Some(current) => owner.generation >= current,
        }
    }
}

/// Lease files remain in place. A lock distinguishes a live writer from bytes left by a dead process.
#[derive(Default)]
pub(crate) struct WindowLeases(Mutex<LeaseState>);

pub(crate) fn window_leases() -> &'static WindowLeases {
    static LEASES: OnceLock<WindowLeases> = OnceLock::new();
    LEASES.get_or_init(WindowLeases::default)
}

impl WindowLeases {
    pub(crate) fn claim(&self, path: &Path, owner: &LeaseOwner) -> io::Result<bool> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        if !state.accepts(owner) {
            return Ok(false);
        }
        if let Some(entry) = state.leases.get(path) {
            return if &entry.owner == owner {
                live_file_identity(path, entry.file.as_ref()).map(|identity| identity.is_some())
            } else {
                Ok(false)
            };
        }
        match crate::file_lock::open_lock(path, true, false) {
            Ok(file) => {
                state.leases.insert(
                    path.to_path_buf(),
                    LeaseEntry {
                        owner: owner.clone(),
                        file: Some(file),
                    },
                );
                Ok(true)
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn owns(&self, path: &Path, owner: &LeaseOwner) -> io::Result<bool> {
        self.identity(path, owner)
            .map(|identity| identity.is_some())
    }

    pub(crate) fn identity(&self, path: &Path, owner: &LeaseOwner) -> io::Result<Option<FileId>> {
        let state = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        if !state.accepts(owner) {
            return Ok(None);
        }
        let Some(entry) = state.leases.get(path).filter(|entry| &entry.owner == owner) else {
            return Ok(None);
        };
        live_file_identity(path, entry.file.as_ref())
    }

    pub(crate) fn release(&self, path: &Path, owner: &LeaseOwner, seal: bool) -> io::Result<()> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        if !state.accepts(owner) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if let Some(entry) = state.leases.get(path) {
            if &entry.owner != owner {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
        } else if seal {
            // A release can arrive before an older checkpoint IPC starts executing.
            state.leases.insert(
                path.to_path_buf(),
                LeaseEntry {
                    owner: owner.clone(),
                    file: None,
                },
            );
            return Ok(());
        }
        if seal {
            if let Some(entry) = state.leases.get_mut(path) {
                entry.file.take();
            }
        } else {
            state.leases.remove(path);
        }
        Ok(())
    }

    pub(crate) fn advance_generation(&self, window: &str, generation: u64) {
        if let Ok(mut state) = self.0.lock() {
            let current = state.generations.get(window).copied().unwrap_or(0);
            if generation > current {
                state.generations.insert(window.into(), generation);
            }
            // Drop old page entries and their file handles under the same lease lock.
            // Leaving sealed/empty old entries behind would make a new page's release
            // fail with PermissionDenied when it cleans up history snapshots.
            let threshold = current.max(generation);
            state.leases.retain(|_, entry| {
                !(entry.owner.window == window && entry.owner.generation < threshold)
            });
        }
    }

    pub(crate) fn close_window(&self, window: &str) {
        if let Ok(mut state) = self.0.lock() {
            state.generations.insert(window.into(), u64::MAX);
            // Revoke every handle and stale entry belonging to this window in one
            // critical section, without touching other windows' live leases.
            state.leases.retain(|_, entry| entry.owner.window != window);
        }
    }
}

fn open_named_lease(path: &Path) -> io::Result<Option<File>> {
    match OpenOptions::new().read(true).write(true).open(path) {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn live_file_identity(path: &Path, held: Option<&File>) -> io::Result<Option<FileId>> {
    let Some(held) = held else { return Ok(None) };
    let identity = file_id(held)?;
    let named = open_named_lease(path)?
        .map(|file| file_id(&file))
        .transpose()?;
    Ok((named == Some(identity)).then_some(identity))
}

pub(crate) enum LeaseStatus {
    Online,
    Offline { _guard: File },
    Damaged,
}

/// Test and lock the captured file using the same handle. Never probe a replacement lease.
pub(crate) fn inspect_lease(path: &Path, expected: FileId) -> io::Result<LeaseStatus> {
    let Some(named) = open_named_lease(path)? else {
        return Ok(LeaseStatus::Damaged);
    };
    if file_id(&named)? != expected {
        return Ok(LeaseStatus::Damaged);
    }
    match crate::file_lock::lock(&named, true, false) {
        Ok(()) if live_file_identity(path, Some(&named))? == Some(expected) => {
            Ok(LeaseStatus::Offline { _guard: named })
        }
        Ok(()) => Ok(LeaseStatus::Damaged),
        Err(error) if error.kind() == ErrorKind::WouldBlock => Ok(LeaseStatus::Online),
        Err(error) => Err(error),
    }
}

pub(crate) fn lease_is_held(path: &Path) -> io::Result<bool> {
    let Some(file) = open_named_lease(path)? else {
        return Ok(false);
    };
    match crate::file_lock::lock(&file, true, false) {
        Ok(()) => Ok(false),
        Err(error) if error.kind() == ErrorKind::WouldBlock => Ok(true),
        Err(error) => Err(error),
    }
}

pub(crate) async fn run<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| format!("Storage task failed: {error}"))?
}

#[cfg(test)]
pub(crate) struct TestDirectory(pub(crate) PathBuf);

#[cfg(test)]
impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
pub(crate) fn test_directory(label: &str) -> TestDirectory {
    use std::time::{SystemTime, UNIX_EPOCH};
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path =
        std::env::temp_dir().join(format!("inkpoint-{label}-{}-{stamp}", std::process::id()));
    fs::create_dir(&path).unwrap();
    TestDirectory(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advancing_generation_revokes_old_entries_without_blocking_cleanup_or_other_windows() {
        let fixture = test_directory("lease-advance");
        let root = &fixture.0;
        let leases = WindowLeases::default();
        let old = LeaseOwner::new("main", 1);
        let current = LeaseOwner::new("main", 2);
        let other = LeaseOwner::new("editor-other", 1);
        let path = root.join("main.lease");
        let other_path = root.join("other.lease");
        assert!(leases.claim(&path, &old).unwrap());
        assert!(leases.claim(&other_path, &other).unwrap());
        assert!(lease_is_held(&path).unwrap());
        assert!(lease_is_held(&other_path).unwrap());

        leases.advance_generation("main", 2);

        assert!(!lease_is_held(&path).unwrap());
        assert!(!leases.owns(&path, &old).unwrap());
        assert_eq!(
            leases.release(&path, &old, false).unwrap_err().kind(),
            ErrorKind::PermissionDenied
        );
        // The old generation's stale entry is gone, so the new page can clean up its path.
        leases.release(&path, &current, false).unwrap();
        assert!(lease_is_held(&other_path).unwrap());
        assert!(leases.owns(&other_path, &other).unwrap());

        // A delayed old page cannot acquire or release a new generation's lease.
        assert!(!leases.claim(&path, &old).unwrap());
        assert!(leases.claim(&path, &current).unwrap());
        assert!(lease_is_held(&path).unwrap());
        assert_eq!(
            leases.release(&path, &old, false).unwrap_err().kind(),
            ErrorKind::PermissionDenied
        );
        assert_eq!(
            leases.release(&path, &old, true).unwrap_err().kind(),
            ErrorKind::PermissionDenied
        );
        assert!(lease_is_held(&path).unwrap());
        leases.release(&path, &current, false).unwrap();
        assert!(!lease_is_held(&path).unwrap());
        assert!(lease_is_held(&other_path).unwrap());
        leases.release(&other_path, &other, false).unwrap();
        assert!(!lease_is_held(&other_path).unwrap());
    }

    #[test]
    fn close_window_clears_owned_entries_in_both_claim_orders_without_touching_other_windows() {
        for claim_first in [true, false] {
            let fixture = test_directory("lease-close-order");
            let root = &fixture.0;
            let leases = WindowLeases::default();
            let main = LeaseOwner::new("main", 1);
            let other = LeaseOwner::new("editor-other", 1);
            let path = root.join("main.lease");
            let other_path = root.join("other.lease");
            assert!(leases.claim(&other_path, &other).unwrap());
            assert!(lease_is_held(&other_path).unwrap());

            if claim_first {
                assert!(leases.claim(&path, &main).unwrap());
                assert!(lease_is_held(&path).unwrap());
                leases.close_window("main");
            } else {
                leases.close_window("main");
                assert!(!leases.claim(&path, &main).unwrap());
            }

            assert!(!lease_is_held(&path).unwrap());
            assert!(!leases.owns(&path, &main).unwrap());
            assert!(!leases.claim(&path, &main).unwrap());
            assert!(!leases
                .claim(&path, &LeaseOwner::new("main", u64::MAX))
                .unwrap());
            assert_eq!(
                leases.release(&path, &main, true).unwrap_err().kind(),
                ErrorKind::PermissionDenied
            );
            // No stale closed-window entry blocks another window from using the lease path.
            assert!(leases.claim(&path, &other).unwrap());
            assert!(lease_is_held(&path).unwrap());
            assert!(lease_is_held(&other_path).unwrap());
            assert!(leases.owns(&other_path, &other).unwrap());
            leases.release(&path, &other, false).unwrap();
            leases.release(&other_path, &other, false).unwrap();
            assert!(!lease_is_held(&path).unwrap());
            assert!(!lease_is_held(&other_path).unwrap());
        }
    }

    #[test]
    fn concurrent_claim_and_close_leave_no_online_lease_or_stale_entry() {
        use std::{
            sync::{Arc, Barrier},
            thread,
        };

        for iteration in 0..64 {
            let fixture = test_directory("lease-close-race");
            let root = &fixture.0;
            let leases = Arc::new(WindowLeases::default());
            let path = root.join(format!("main-{iteration}.lease"));
            let main = LeaseOwner::new("main", 1);
            let other = LeaseOwner::new("editor-other", 1);
            let barrier = Arc::new(Barrier::new(2));
            let worker = {
                let leases = Arc::clone(&leases);
                let path = path.clone();
                let main = main.clone();
                let barrier = Arc::clone(&barrier);
                thread::spawn(move || {
                    barrier.wait();
                    leases.claim(&path, &main)
                })
            };
            barrier.wait();
            leases.close_window("main");
            let claimed = worker.join().unwrap().unwrap();
            assert!(!lease_is_held(&path).unwrap());
            assert!(!leases.owns(&path, &main).unwrap());
            if claimed {
                // Even a claim that won the race must be revoked by close.
                assert_eq!(
                    leases.release(&path, &main, false).unwrap_err().kind(),
                    ErrorKind::PermissionDenied
                );
            }
            assert!(!leases.claim(&path, &main).unwrap());
            assert!(leases.claim(&path, &other).unwrap());
            assert!(lease_is_held(&path).unwrap());
            leases.release(&path, &other, false).unwrap();
            assert!(!lease_is_held(&path).unwrap());
        }
    }
}
