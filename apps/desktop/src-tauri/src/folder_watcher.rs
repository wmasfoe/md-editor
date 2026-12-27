use crate::file_commands::tree::{
    canonical_workspace_directory, classify_workspace_root, WorkspaceRootPresence,
};
use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const FOLDER_CHANGED_EVENT: &str = "md-editor-folder-changed";
/// 监听根目录本身消失（被删除、改名或移走）时发出。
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

struct ActiveWatch {
    owner: FolderWatchOwner,
    _debouncer: Debouncer<RecommendedWatcher>,
}

#[derive(Default)]
pub struct FolderWatcherState(Mutex<Option<ActiveWatch>>);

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
    window: tauri::WebviewWindow,
    state: tauri::State<'_, FolderWatcherState>,
    owner: FolderWatchOwner,
) -> Result<(), String> {
    require_main_editor(&window)?;
    install_watch(&state, owner, move |event, owner| {
        let _ = app.emit(event, owner);
    })
}

fn install_watch(
    state: &FolderWatcherState,
    owner: FolderWatchOwner,
    emit: impl Fn(&'static str, &FolderWatchOwner) + Send + 'static,
) -> Result<(), String> {
    let canonical = canonical_workspace_directory(&owner.root_path)?;

    let mut active = state
        .0
        .lock()
        .map_err(|_| "FolderWatcher lock poisoned".to_string())?;
    if active.as_ref().is_some_and(|watch| watch.owner == owner) {
        return Ok(());
    }

    let watched_root = canonical.clone();
    let installed_owner = owner.clone();
    let mut debouncer = new_debouncer(
        Duration::from_millis(300),
        move |res: DebounceEventResult| {
            // 根目录消失后 notify 只会送来残余事件；先判根，让前端走缺失分支。
            if is_watch_root_missing(&watched_root) {
                emit(FOLDER_MISSING_EVENT, &installed_owner);
                return;
            }
            if let Ok(events) = res {
                let has_relevant = events.iter().any(|event| !is_ignored_path(&event.path));
                if has_relevant {
                    emit(FOLDER_CHANGED_EVENT, &installed_owner);
                }
            }
        },
    )
    .map_err(|error| format!("Failed to create folder debouncer: {error}"))?;

    debouncer
        .watcher()
        .watch(&canonical, RecursiveMode::Recursive)
        .map_err(|error| format!("Failed to watch folder {}: {error}", canonical.display()))?;

    // Drop the previous listener only after the replacement was installed.
    *active = Some(ActiveWatch {
        owner,
        _debouncer: debouncer,
    });
    Ok(())
}

#[tauri::command]
pub(crate) fn unwatch_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, FolderWatcherState>,
    owner: FolderWatchOwner,
) -> Result<bool, String> {
    require_main_editor(&window)?;
    stop_watch(&state, &owner)
}

fn stop_watch(state: &FolderWatcherState, owner: &FolderWatchOwner) -> Result<bool, String> {
    let mut active = state
        .0
        .lock()
        .map_err(|_| "FolderWatcher lock poisoned".to_string())?;
    if active.as_ref().is_some_and(|watch| &watch.owner == owner) {
        *active = None;
        return Ok(true);
    }
    Ok(false)
}

fn require_main_editor(window: &tauri::WebviewWindow) -> Result<(), String> {
    if crate::platform_contract::is_main_webview(window.label()) {
        Ok(())
    } else {
        Err("Only the editor window can manage the workspace watch".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn conditionally_stops_only_the_installed_watch_and_retries_failed_replacement() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp =
            std::env::temp_dir().join(format!("inkpoint-watch-{}-{unique}", std::process::id()));
        std::fs::create_dir(&temp).unwrap();
        let root = crate::file_commands::path_utils::canonicalize_existing_path(
            temp.to_str().unwrap(),
            "fixture",
        )
        .unwrap();
        let old = FolderWatchOwner {
            root_path: root.to_string_lossy().into_owned(),
            workspace_session: 1,
            watch_id: "first".into(),
        };
        let state = FolderWatcherState::default();
        install_watch(&state, old.clone(), |_, _| {}).unwrap();

        let missing = root.join("next");
        let next = FolderWatchOwner {
            root_path: missing.to_string_lossy().into_owned(),
            workspace_session: 2,
            watch_id: "next".into(),
        };
        assert!(install_watch(&state, next.clone(), |_, _| {}).is_err());
        assert_eq!(state.0.lock().unwrap().as_ref().unwrap().owner, old);
        std::fs::create_dir(&missing).unwrap();
        install_watch(&state, next.clone(), |_, _| {}).unwrap();
        assert!(!stop_watch(&state, &old).unwrap());
        assert!(!stop_watch(
            &state,
            &FolderWatchOwner {
                watch_id: "stale".into(),
                ..next.clone()
            }
        )
        .unwrap());
        assert!(stop_watch(&state, &next).unwrap());
        assert!(!stop_watch(&state, &next).unwrap());
        std::fs::remove_dir_all(&temp).unwrap();
    }

    #[test]
    fn a_rebuilt_directory_emits_changes_from_its_new_watch_in_the_same_session() {
        use std::sync::mpsc;
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let parent = std::env::temp_dir().join(format!(
            "inkpoint-rebuilt-watch-{}-{unique}",
            std::process::id()
        ));
        let directory = parent.join("workspace");
        std::fs::create_dir_all(&directory).unwrap();
        let root = crate::file_commands::path_utils::canonicalize_existing_path(
            directory.to_str().unwrap(),
            "fixture",
        )
        .unwrap();
        let old = FolderWatchOwner {
            root_path: root.to_string_lossy().into_owned(),
            workspace_session: 1,
            watch_id: "before-removal".into(),
        };
        let state = FolderWatcherState::default();
        install_watch(&state, old.clone(), |_, _| {}).unwrap();
        std::fs::remove_dir(&root).unwrap();
        assert!(is_watch_root_missing(&root));
        std::fs::create_dir(&root).unwrap();

        let next = FolderWatchOwner {
            watch_id: "after-recreation".into(),
            ..old.clone()
        };
        let (events, received) = mpsc::channel();
        install_watch(&state, next.clone(), move |event, owner| {
            let _ = events.send((event, owner.clone()));
        })
        .unwrap();
        assert!(!stop_watch(&state, &old).unwrap());
        let mut changed = None;
        for index in 0..4 {
            std::fs::write(root.join(format!("write-{index}.md")), "test").unwrap();
            if let Ok(event) = received.recv_timeout(Duration::from_millis(750)) {
                changed = Some(event);
                break;
            }
        }
        stop_watch(&state, &next).unwrap();
        std::fs::remove_dir_all(&parent).unwrap();
        assert_eq!(changed, Some((FOLDER_CHANGED_EVENT, next)));
    }

    #[test]
    fn detects_missing_watch_root() {
        assert!(is_watch_root_missing(Path::new(
            "/this/path/should/not/exist/inkpoint-watch-root"
        )));
        assert!(!is_watch_root_missing(&std::env::temp_dir()));
    }

    #[test]
    fn ignores_git_internal_files() {
        assert!(is_ignored_path(Path::new("/notes/.git/index")));
        assert!(is_ignored_path(Path::new("/notes/.git/objects/12/3456")));
    }

    #[test]
    fn ignores_build_artifacts_and_dependencies() {
        assert!(is_ignored_path(Path::new("/project/node_modules/lodash")));
        assert!(is_ignored_path(Path::new("/project/target/debug/app")));
        assert!(is_ignored_path(Path::new("/project/dist/bundle.js")));
        assert!(is_ignored_path(Path::new("/project/.next/cache")));
    }

    #[test]
    fn ignores_system_files_and_swap() {
        assert!(is_ignored_path(Path::new("/notes/.DS_Store")));
        assert!(is_ignored_path(Path::new("/notes/Thumbs.db")));
        assert!(is_ignored_path(Path::new("/notes/document.md.tmp")));
        assert!(is_ignored_path(Path::new("/notes/document.md.swp")));
        assert!(is_ignored_path(Path::new("/notes/document.md~")));
    }

    #[test]
    fn retains_markdown_and_image_assets() {
        assert!(!is_ignored_path(Path::new("/notes/post.md")));
        assert!(!is_ignored_path(Path::new("/notes/images/photo.png")));
        assert!(!is_ignored_path(Path::new(
            "/notes/subfolder/readme.markdown"
        )));
        assert!(!is_ignored_path(Path::new("/notes/assets/diagram.jpg")));
        assert!(!is_ignored_path(Path::new("/notes/imgs/new-image.webp")));
    }
}
