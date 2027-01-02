//! A native watcher belongs to a canonical directory. Windows hold subscriptions to it.

use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

use notify_debouncer_mini::notify::{
    recommended_watcher, Error as NotifyError, Event, RecommendedWatcher, RecursiveMode,
    Result as NotifyResult, Watcher,
};

use crate::file_identity::{file_id, FileId};

/// Debounced paths for one directory plus notify's rescan signal.
///
/// The mini debouncer discards event kinds and flags, including [`Flag::Rescan`]
/// notices for dropped native events. Keep the small debounce loop local so a
/// rescan still reaches every subscriber even when no child path is attached.
///
/// [`Flag::Rescan`]: notify_debouncer_mini::notify::event::Flag::Rescan
pub(crate) struct WatchBatch {
    paths: Vec<PathBuf>,
    need_rescan: bool,
}

impl WatchBatch {
    pub(crate) fn new(paths: Vec<PathBuf>, need_rescan: bool) -> Self {
        Self { paths, need_rescan }
    }

    pub(crate) fn paths(&self) -> &[PathBuf] {
        &self.paths
    }

    pub(crate) fn need_rescan(&self) -> bool {
        self.need_rescan
    }
}

pub(crate) type WatchEventResult = Result<WatchBatch, NotifyError>;

enum DebouncerMessage {
    Event(NotifyResult<Event>),
    Shutdown,
}

struct DirectoryDebouncer {
    _watcher: RecommendedWatcher,
    stop: Sender<DebouncerMessage>,
}

impl DirectoryDebouncer {
    fn new(
        root: &Path,
        timeout: Duration,
        mode: RecursiveMode,
        on_events: impl Fn(WatchEventResult) + Send + 'static,
    ) -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel();
        let event_sender = sender.clone();
        let mut watcher = recommended_watcher(move |result: NotifyResult<Event>| {
            let _ = event_sender.send(DebouncerMessage::Event(result));
        })
        .map_err(|error| format!("Failed to create directory debouncer: {error}"))?;
        watcher
            .watch(root, mode)
            .map_err(|error| format!("Failed to watch {}: {error}", root.display()))?;
        thread::Builder::new()
            .name("directory-watcher-debouncer".into())
            .spawn(move || run_debouncer(receiver, timeout, on_events))
            .map_err(|error| format!("Failed to start directory debouncer: {error}"))?;
        Ok(Self {
            _watcher: watcher,
            stop: sender,
        })
    }
}

impl Drop for DirectoryDebouncer {
    fn drop(&mut self) {
        let _ = self.stop.send(DebouncerMessage::Shutdown);
    }
}

/// Coalesces a burst until it goes quiet for `timeout`, but delays any batch
/// by at most twice the timeout so a continuous stream still produces bounded
/// notifications instead of being postponed forever.
struct DebounceBuffer {
    timeout: Duration,
    max_delay: Duration,
    paths: HashSet<PathBuf>,
    need_rescan: bool,
    started_at: Option<Instant>,
    deadline: Option<Instant>,
}

impl DebounceBuffer {
    fn new(timeout: Duration) -> Self {
        Self {
            timeout,
            max_delay: timeout.saturating_mul(2),
            paths: HashSet::new(),
            need_rescan: false,
            started_at: None,
            deadline: None,
        }
    }

    fn push(&mut self, now: Instant, event: Event) {
        let rescan = event.need_rescan();
        if event.paths.is_empty() && !rescan {
            return;
        }
        self.need_rescan |= rescan;
        self.paths.extend(event.paths);
        let started_at = *self.started_at.get_or_insert(now);
        let max_deadline = started_at + self.max_delay;
        self.deadline = Some((now + self.timeout).min(max_deadline));
    }

    fn deadline(&self) -> Option<Instant> {
        self.deadline
    }

    fn take(&mut self) -> Option<WatchBatch> {
        let paths: Vec<PathBuf> = self.paths.drain().collect();
        let need_rescan = std::mem::take(&mut self.need_rescan);
        self.started_at = None;
        self.deadline = None;
        if paths.is_empty() && !need_rescan {
            return None;
        }
        Some(WatchBatch::new(paths, need_rescan))
    }
}

fn flush_if_due(buffer: &mut DebounceBuffer, now: Instant, on_events: &impl Fn(WatchEventResult)) {
    if buffer.deadline().is_some_and(|deadline| now >= deadline) {
        if let Some(batch) = buffer.take() {
            on_events(Ok(batch));
        }
    }
}

fn run_debouncer(
    receiver: Receiver<DebouncerMessage>,
    timeout: Duration,
    on_events: impl Fn(WatchEventResult),
) {
    let mut buffer = DebounceBuffer::new(timeout);
    loop {
        let message = match buffer.deadline() {
            Some(deadline) => {
                match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(message) => Some(message),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            None => match receiver.recv() {
                Ok(message) => Some(message),
                Err(_) => break,
            },
        };
        match message {
            Some(DebouncerMessage::Shutdown) => break,
            Some(DebouncerMessage::Event(Ok(event))) => {
                let now = Instant::now();
                flush_if_due(&mut buffer, now, &on_events);
                buffer.push(now, event);
            }
            Some(DebouncerMessage::Event(Err(error))) => {
                flush_if_due(&mut buffer, Instant::now(), &on_events);
                on_events(Err(error));
            }
            None => flush_if_due(&mut buffer, Instant::now(), &on_events),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Recipient<O> {
    pub(crate) window: String,
    pub(crate) generation: u64,
    pub(crate) owner: O,
}

struct WindowSubscription {
    generation: u64,
    root: Option<PathBuf>,
}

struct DirectoryWatch<O> {
    // A replaced debouncer may still have a callback queued for the same path.
    instance: Arc<()>,
    identity: Option<DirectoryIdentity>,
    recipients: HashMap<String, Recipient<O>>,
    _debouncer: DirectoryDebouncer,
}

struct Registry<O> {
    windows: HashMap<String, WindowSubscription>,
    directories: HashMap<PathBuf, DirectoryWatch<O>>,
}

pub(crate) struct WatchRegistry<O>(Arc<Mutex<Registry<O>>>);

impl<O> Default for WatchRegistry<O> {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Registry {
            windows: HashMap::new(),
            directories: HashMap::new(),
        })))
    }
}

impl<O> Registry<O> {
    fn detach(&mut self, window: &str, root: &Path) {
        if let Some(directory) = self.directories.get_mut(root) {
            directory.recipients.remove(window);
            if directory.recipients.is_empty() {
                self.directories.remove(root);
            }
        }
    }

    fn remove_window(&mut self, window: &str) {
        if let Some(root) = self.windows.remove(window).and_then(|slot| slot.root) {
            self.detach(window, &root);
        }
    }
}

impl<O: Clone + Eq + Send + 'static> WatchRegistry<O> {
    pub(crate) fn activate(&self, window: &str, generation: u64) {
        let mut registry = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if registry
            .windows
            .get(window)
            .is_some_and(|slot| slot.generation >= generation)
        {
            return;
        }
        registry.remove_window(window);
        registry.windows.insert(
            window.into(),
            WindowSubscription {
                generation,
                root: None,
            },
        );
    }

    pub(crate) fn cleanup(&self, window: &str) {
        let mut registry = self.0.lock().unwrap_or_else(|error| error.into_inner());
        registry.remove_window(window);
    }

    pub(crate) fn install(
        &self,
        recipient: Recipient<O>,
        resolve_root: impl FnOnce(&O) -> Result<PathBuf, String>,
        timeout: Duration,
        mode: RecursiveMode,
        dispatch: impl Fn(&Path, bool, WatchEventResult, Vec<Recipient<O>>) + Send + 'static,
    ) -> Result<(), String> {
        let mut registry = self
            .0
            .lock()
            .map_err(|_| "Directory watcher registry lock poisoned".to_owned())?;
        let Some(slot) = registry.windows.get(&recipient.window) else {
            return Err("The calling editor has no active watcher generation".into());
        };
        if slot.generation != recipient.generation {
            return Err("The calling editor watcher generation expired".into());
        }

        let root = resolve_root(&recipient.owner)?;
        let identity = directory_identity(&root);
        if registry
            .directories
            .get(&root)
            .map_or(true, |directory| directory.identity != identity)
        {
            // Install the replacement before releasing any previously working subscription.
            let instance = Arc::new(());
            let callback_instance = Arc::clone(&instance);
            let callback_root = root.clone();
            let registry_ref = Arc::downgrade(&self.0);
            let debouncer =
                DirectoryDebouncer::new(&root, timeout, mode, move |result: WatchEventResult| {
                    let Some(registry) = registry_ref.upgrade() else {
                        return;
                    };
                    // Release the registry lock before inspecting disk or calling into Tauri.
                    let recipients = {
                        let Ok(registry) = registry.lock() else {
                            return;
                        };
                        let Some(directory) = registry.directories.get(&callback_root) else {
                            return;
                        };
                        if !Arc::ptr_eq(&directory.instance, &callback_instance) {
                            return;
                        }
                        directory.recipients.values().cloned().collect()
                    };
                    // A root can disappear or be replaced at the same path before notify delivers.
                    let replaced = match (identity, directory_identity(&callback_root)) {
                        (Some(original), current) => current != Some(original),
                        (None, _) => !callback_root.is_dir(),
                    };
                    dispatch(&callback_root, replaced, result, recipients);
                })?;

            let recipients = registry
                .directories
                .remove(&root)
                .map(|old| old.recipients)
                .unwrap_or_default();
            registry.directories.insert(
                root.clone(),
                DirectoryWatch {
                    instance,
                    identity,
                    recipients,
                    _debouncer: debouncer,
                },
            );
        }

        let slot = registry.windows.get_mut(&recipient.window).unwrap();
        if let Some(previous) = slot.root.replace(root.clone()) {
            if previous != root {
                registry.detach(&recipient.window, &previous);
            }
        }
        registry
            .directories
            .get_mut(&root)
            .unwrap()
            .recipients
            .insert(recipient.window.clone(), recipient);
        Ok(())
    }

    pub(crate) fn stop(&self, window: &str, generation: u64, owner: &O) -> Result<bool, String> {
        let mut registry = self
            .0
            .lock()
            .map_err(|_| "Directory watcher registry lock poisoned".to_owned())?;
        let Some(slot) = registry.windows.get(window) else {
            return Ok(false);
        };
        if slot.generation != generation {
            return Ok(false);
        }
        let Some(root) = slot.root.as_ref() else {
            return Ok(false);
        };
        if registry
            .directories
            .get(root)
            .and_then(|directory| directory.recipients.get(window))
            .map(|recipient| &recipient.owner)
            != Some(owner)
        {
            return Ok(false);
        }
        let root = registry
            .windows
            .get_mut(window)
            .unwrap()
            .root
            .take()
            .unwrap();
        registry.detach(window, &root);
        Ok(true)
    }

    #[cfg(test)]
    pub(crate) fn directory_count(&self) -> usize {
        self.0.lock().unwrap().directories.len()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct DirectoryIdentity {
    id: FileId,
    created: Option<SystemTime>,
}

fn directory_identity(path: &Path) -> Option<DirectoryIdentity> {
    let directory = open_directory(path).ok()?;
    Some(DirectoryIdentity {
        id: file_id(&directory).ok()?,
        created: directory.metadata().ok()?.created().ok(),
    })
}

#[cfg(unix)]
fn open_directory(path: &Path) -> io::Result<File> {
    File::open(path)
}

#[cfg(windows)]
fn open_directory(path: &Path) -> io::Result<File> {
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt};

    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
}

#[cfg(test)]
#[path = "../tests/watchers/fixture.rs"]
pub(crate) mod fixture;

#[cfg(test)]
#[path = "../tests/watchers/registry.rs"]
mod tests;
