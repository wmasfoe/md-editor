use crate::file_commands::tree::{
    canonical_workspace_directory, classify_workspace_root, WorkspaceRootPresence,
};
use crate::watcher_registry::{Recipient, WatchEventResult, WatchRegistry};
use notify_debouncer_mini::notify::RecursiveMode;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

pub const FOLDER_CHANGED_EVENT: &str = "md-editor-folder-changed";
const FOLDER_DEBOUNCE: Duration = Duration::from_millis(300);
/// 监听根目录本身消失或被替换时发出。
///
/// 与 `FOLDER_CHANGED_EVENT` 分开是契约问题：前端拿到变化事件后要调
/// `refresh_markdown_folder`，而根目录已经不存在时那次调用必定失败。让 Rust 先判根，
/// 前端才能直接走「工作区消失」的清理分支，而不是把一次必然失败的刷新
/// 抛成未捕获 rejection 打进 Sentry。
pub const FOLDER_MISSING_EVENT: &str = "md-editor-folder-missing";

/// 监听根目录是否已经不可用（被删除、改名，或不再是目录）。
pub fn is_watch_root_missing(root: &Path) -> bool {
    classify_workspace_root(std::fs::symlink_metadata(root)) == WorkspaceRootPresence::Missing
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderWatchOwner {
    root_path: String,
    workspace_session: u64,
    watch_id: String,
}

#[derive(Clone, Serialize)]
struct FolderWatchEvent<'a> {
    #[serde(flatten)]
    owner: &'a FolderWatchOwner,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct FolderWatcherState(WatchRegistry<FolderWatchOwner>);

pub fn is_ignored_path(path: &Path) -> bool {
    for component in path.components() {
        let name = component.as_os_str().to_string_lossy();
        if name == ".git"
            || name == "node_modules"
            || name == "target"
            || name == "dist"
            || name == ".next"
            || name == ".DS_Store"
            || name == "Thumbs.db"
            || name == "desktop.ini"
        {
            return true;
        }
        if name.ends_with(".tmp") || name.ends_with(".swp") || name.ends_with('~') {
            return true;
        }
    }
    false
}

#[tauri::command]
pub(crate) fn watch_folder(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, FolderWatcherState>,
    owner: FolderWatchOwner,
    generation: u64,
) -> Result<(), String> {
    install_watch(
        &state,
        window.label(),
        generation,
        owner,
        move |event, recipient| {
            let _ = app.emit_to(
                EventTarget::webview_window(recipient.window),
                event,
                FolderWatchEvent {
                    owner: &recipient.owner,
                    generation: recipient.generation,
                },
            );
        },
    )
}

fn folder_event(root: &Path, replaced: bool, result: &WatchEventResult) -> Option<&'static str> {
    // The frontend probes the canonical root before clearing anything and
    // rearms if another directory has already appeared at the same path.
    if replaced || is_watch_root_missing(root) {
        return Some(FOLDER_MISSING_EVENT);
    }
    let changed = result.as_ref().map_or(true, |events| {
        events.need_rescan()
            || events
                .paths()
                .iter()
                .any(|path| !is_ignored_path(path.strip_prefix(root).unwrap_or(path)))
    });
    changed.then_some(FOLDER_CHANGED_EVENT)
}

fn install_watch(
    state: &FolderWatcherState,
    window: &str,
    generation: u64,
    owner: FolderWatchOwner,
    emit: impl Fn(&'static str, Recipient<FolderWatchOwner>) + Send + 'static,
) -> Result<(), String> {
    state.0.install(
        Recipient {
            window: window.into(),
            generation,
            owner,
        },
        |owner| canonical_workspace_directory(&owner.root_path),
        FOLDER_DEBOUNCE,
        RecursiveMode::Recursive,
        move |root, replaced, result, recipients| {
            let Some(event) = folder_event(root, replaced, &result) else {
                return;
            };
            for recipient in recipients {
                emit(event, recipient);
            }
        },
    )
}

#[tauri::command]
pub(crate) fn unwatch_folder(
    window: WebviewWindow,
    state: tauri::State<'_, FolderWatcherState>,
    owner: FolderWatchOwner,
    generation: u64,
) -> Result<bool, String> {
    state.0.stop(window.label(), generation, &owner)
}

/// Called with the native editor generation before that page can subscribe.
pub(crate) fn activate_window_generation(app: &AppHandle, window: &str, generation: u64) {
    app.state::<FolderWatcherState>()
        .0
        .activate(window, generation);
}

/// Called at navigation start and again on window destruction as a fallback.
pub(crate) fn cleanup_window(app: &AppHandle, window: &str) {
    app.state::<FolderWatcherState>().0.cleanup(window);
}

#[cfg(test)]
#[path = "../tests/watchers/folder.rs"]
mod tests;
