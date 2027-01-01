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

/// Lease files remain in place. A lock distinguishes a live writer from bytes left by a dead process.
#[derive(Default)]
pub(crate) struct WindowLeases(Mutex<HashMap<PathBuf, (String, Option<File>)>>);

pub(crate) fn window_leases() -> &'static WindowLeases {
    static LEASES: OnceLock<WindowLeases> = OnceLock::new();
    LEASES.get_or_init(WindowLeases::default)
}

impl WindowLeases {
    pub(crate) fn claim(&self, path: &Path, window: &str) -> io::Result<bool> {
        let mut leases = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        if let Some((owner, file)) = leases.get(path) {
            return if owner == window {
                live_file_identity(path, file.as_ref()).map(|identity| identity.is_some())
            } else {
                Ok(false)
            };
        }
        match crate::file_lock::open_lock(path, true, false) {
            Ok(file) => {
                leases.insert(path.to_path_buf(), (window.into(), Some(file)));
                Ok(true)
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn owns(&self, path: &Path, window: &str) -> io::Result<bool> {
        self.identity(path, window)
            .map(|identity| identity.is_some())
    }

    pub(crate) fn identity(&self, path: &Path, window: &str) -> io::Result<Option<FileId>> {
        let leases = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        let Some((_, file)) = leases.get(path).filter(|(owner, _)| owner == window) else {
            return Ok(None);
        };
        live_file_identity(path, file.as_ref())
    }

    pub(crate) fn release(&self, path: &Path, window: &str, seal: bool) -> io::Result<()> {
        let mut leases = self
            .0
            .lock()
            .map_err(|_| io::Error::other("Lease state unavailable"))?;
        if leases.get(path).is_some_and(|(owner, _)| owner != window) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if seal {
            // A release can arrive before an older checkpoint IPC starts executing.
            leases.insert(path.to_path_buf(), (window.into(), None));
        } else {
            leases.remove(path);
        }
        Ok(())
    }

    pub(crate) fn release_window(&self, window: &str) {
        if let Ok(mut leases) = self.0.lock() {
            for (owner, file) in leases.values_mut() {
                if owner == window {
                    file.take();
                }
            }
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
