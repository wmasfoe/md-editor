//! A native watcher belongs to a canonical directory. Windows hold subscriptions to it.

use std::{
    collections::HashMap,
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};

use notify_debouncer_mini::{
    new_debouncer,
    notify::{RecommendedWatcher, RecursiveMode},
    DebounceEventResult, Debouncer,
};

use crate::file_identity::{file_id, FileId};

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
    _debouncer: Debouncer<RecommendedWatcher>,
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
        dispatch: impl Fn(&Path, bool, DebounceEventResult, Vec<Recipient<O>>) + Send + 'static,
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
            let mut debouncer = new_debouncer(timeout, move |result: DebounceEventResult| {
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
                // A root can be replaced at the same path before notify delivers its batch.
                let replaced = directory_identity(&callback_root)
                    .zip(identity)
                    .is_some_and(|(current, original)| current != original);
                dispatch(&callback_root, replaced, result, recipients);
            })
            .map_err(|error| format!("Failed to create directory debouncer: {error}"))?;
            debouncer
                .watcher()
                .watch(&root, mode)
                .map_err(|error| format!("Failed to watch {}: {error}", root.display()))?;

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
