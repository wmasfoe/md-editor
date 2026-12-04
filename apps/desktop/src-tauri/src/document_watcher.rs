//! # Active Document Watcher
//!
//! 监听**当前打开的单个 Markdown 文档**（无论它是工作区里的文件还是独立文件），
//! 在它被外部改动后通知前端做「跟随磁盘变更」的三向裁决。
//!
//! 为什么不能复用 `folder_watcher`：那套监听只覆盖已打开的工作区根目录，独立打开的
//! 文档根本不在任何被监听目录里；而且它按目录去抖刷新文件树，无法表达「哪个文件变了」。
//! 这里监听文档所在目录（非递归）并按文件名过滤事件，两类文档用同一套机制覆盖。
//!
//! 事件只携带路径，不携带内容：内容读取（含版本令牌）由 `document_sync` 负责，
//! 前端在收到事件后再读一次，因此不会把事件里的过期快照当成事实。

use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use notify_debouncer_mini::{
    new_debouncer,
    notify::{RecommendedWatcher, RecursiveMode},
    DebounceEventResult, Debouncer,
};
use tauri::{AppHandle, Emitter};

/// 当前文档的磁盘内容发生了变化（含原子替换、消失）。
pub const DOCUMENT_CHANGED_EVENT: &str = "md-editor-document-changed";

/// 去抖窗口：编辑器保存常产生多次事件，合并成一次读取。
const DOCUMENT_DEBOUNCE: Duration = Duration::from_millis(200);

#[derive(Default)]
pub(crate) struct DocumentWatcherState {
    debouncer: Mutex<Option<Debouncer<RecommendedWatcher>>>,
    watched_file: Mutex<Option<PathBuf>>,
}

/// 事件是否属于被监听的文档文件。
///
/// 只看文件名（而非完整路径）是因为 macOS/Windows 上事件路径的大小写与规范化形式
/// 可能与用户传入的路径不同，而同一目录下的文件名是稳定的判据。
pub(crate) fn is_event_for_watched_file(event_path: &Path, watched_file_name: &OsStr) -> bool {
    event_path.file_name() == Some(watched_file_name)
}

/// 开始监听指定文档所在目录。
///
/// 同一路径重复调用是幂等的；切换到另一个文档时会先释放上一份监听。
#[tauri::command]
pub(crate) fn watch_markdown_document(
    app: AppHandle,
    state: tauri::State<'_, DocumentWatcherState>,
    path: String,
) -> Result<(), String> {
    let watched = PathBuf::from(&path);
    if watched.file_name().is_none() {
        return Err(format!(
            "Cannot watch a document path without a file name: {path}"
        ));
    }
    let Some(parent) = watched.parent().map(Path::to_path_buf) else {
        return Err(format!("Cannot resolve the parent directory of {path}"));
    };

    let mut watched_lock = state
        .watched_file
        .lock()
        .map_err(|_| "DocumentWatcher lock poisoned".to_string())?;
    if watched_lock.as_ref() == Some(&watched) {
        return Ok(());
    }

    let mut debouncer_lock = state
        .debouncer
        .lock()
        .map_err(|_| "DocumentWatcher lock poisoned".to_string())?;
    *debouncer_lock = None;

    let app_handle = app.clone();
    let event_file_name: OsString = watched
        .file_name()
        .map(OsStr::to_os_string)
        .ok_or_else(|| format!("Cannot watch a document path without a file name: {path}"))?;
    let emit_path = path.clone();
    let mut debouncer = new_debouncer(DOCUMENT_DEBOUNCE, move |result: DebounceEventResult| {
        let Ok(events) = result else {
            return;
        };
        let touched = events
            .iter()
            .any(|event| is_event_for_watched_file(&event.path, &event_file_name));
        if touched {
            let _ = app_handle.emit(DOCUMENT_CHANGED_EVENT, emit_path.clone());
        }
    })
    .map_err(|error| format!("Failed to create document debouncer: {error}"))?;

    debouncer
        .watcher()
        .watch(&parent, RecursiveMode::NonRecursive)
        .map_err(|error| {
            format!(
                "Failed to watch the directory of {path} ({}): {error}",
                parent.display()
            )
        })?;

    *debouncer_lock = Some(debouncer);
    *watched_lock = Some(watched);
    Ok(())
}

/// 停止监听当前文档。
#[tauri::command]
pub(crate) fn unwatch_markdown_document(
    state: tauri::State<'_, DocumentWatcherState>,
) -> Result<(), String> {
    let mut debouncer_lock = state
        .debouncer
        .lock()
        .map_err(|_| "DocumentWatcher lock poisoned".to_string())?;
    *debouncer_lock = None;
    let mut watched_lock = state
        .watched_file
        .lock()
        .map_err(|_| "DocumentWatcher lock poisoned".to_string())?;
    *watched_lock = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_the_watched_file_inside_the_directory() {
        let watched = OsStr::new("post.md");
        assert!(is_event_for_watched_file(
            Path::new("/notes/post.md"),
            watched
        ));
        assert!(!is_event_for_watched_file(
            Path::new("/notes/.post.md.tmp-1"),
            watched
        ));
        assert!(!is_event_for_watched_file(
            Path::new("/notes/other.md"),
            watched
        ));
        assert!(!is_event_for_watched_file(Path::new("/notes"), watched));
    }

    #[test]
    fn matches_replacement_events_that_only_keep_the_file_name() {
        // 外部编辑器常用「临时文件 + rename」替换：事件可能来自临时名，
        // 但真正落到目标文件后的事件仍按文件名匹配。
        assert!(is_event_for_watched_file(
            Path::new("/Users/me/notes/post.md"),
            OsStr::new("post.md")
        ));
    }
}
