use std::{
    collections::VecDeque,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::Mutex,
};

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::{
    editor_windows::{self, OpenKind},
    file_commands::path_utils::{is_markdown_path, path_to_string, MARKDOWN_EXTENSIONS},
    platform_contract::is_editor_webview,
};

#[derive(Default)]
pub(crate) struct SystemOpenQueue(Mutex<Queue>);

#[derive(Default)]
struct Queue {
    pending: VecDeque<SystemOpen>,
    draining: bool,
    ready: bool,
}

enum SystemOpen {
    Path(OpenKind, PathBuf),
    Activate,
}

pub(crate) fn start(app: &AppHandle) {
    let state = app.state::<SystemOpenQueue>();
    let mut queue = state.0.lock().unwrap_or_else(|error| error.into_inner());
    queue.ready = true;
    start_draining(app, &mut queue);
}

pub(crate) fn activate(app: &AppHandle) {
    let state = app.state::<SystemOpenQueue>();
    let mut queue = state.0.lock().unwrap_or_else(|error| error.into_inner());
    queue.pending.push_back(SystemOpen::Activate);
    start_draining(app, &mut queue);
}

pub(crate) fn enqueue_args(
    app: &AppHandle,
    args: impl IntoIterator<Item = OsString>,
    cwd: &Path,
) -> bool {
    enqueue(app, args.into_iter().filter_map(|arg| cli_path(arg, cwd)))
}

#[cfg(target_os = "macos")]
pub(crate) fn enqueue_urls(app: &AppHandle, urls: Vec<tauri::Url>) {
    enqueue(
        app,
        urls.into_iter()
            .filter_map(|url| url.to_file_path().ok())
            .filter_map(classify_path),
    );
}

fn enqueue(app: &AppHandle, opens: impl IntoIterator<Item = (OpenKind, PathBuf)>) -> bool {
    let opens: Vec<_> = opens.into_iter().collect();
    if opens.is_empty() {
        return false;
    }
    let state = app.state::<SystemOpenQueue>();
    let mut queue = state.0.lock().unwrap_or_else(|error| error.into_inner());
    queue.pending.extend(
        opens
            .into_iter()
            .map(|(kind, path)| SystemOpen::Path(kind, path)),
    );
    start_draining(app, &mut queue);
    true
}

fn start_draining(app: &AppHandle, queue: &mut Queue) {
    if queue.ready && !queue.draining && !queue.pending.is_empty() {
        queue.draining = true;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // Complete requests in arrival order. A second OS delivery for the same target
            // reaches the router after the original has established the window identity.
            while let Some(request) = take_open(&app.state::<SystemOpenQueue>()) {
                let result = match request {
                    SystemOpen::Path(kind, path) => editor_windows::route_open(&app, kind, path)
                        .await
                        .map(|_| ()),
                    SystemOpen::Activate => {
                        editor_windows::reopen_or_create(&app).await.map(|_| ())
                    }
                };
                if let Err(error) = result {
                    report_error(&app, &error);
                }
            }
        });
    }
}

fn take_open(state: &SystemOpenQueue) -> Option<SystemOpen> {
    let mut queue = state.0.lock().unwrap_or_else(|error| error.into_inner());
    let result = queue.pending.pop_front();
    if result.is_none() {
        queue.draining = false;
    }
    result
}

pub(crate) fn system_open_busy(app: &AppHandle) -> bool {
    app.state::<SystemOpenQueue>()
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .draining
}

pub(crate) fn report_error(app: &AppHandle, error: &str) {
    app.dialog()
        .message(error)
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

fn cli_path(arg: OsString, cwd: &Path) -> Option<(OpenKind, PathBuf)> {
    let text = arg.to_string_lossy();
    if text.starts_with('-') {
        return None;
    }
    // Desktop launchers may pass either a path or a percent-encoded file URL.
    let path = if text.contains("://") {
        tauri::Url::parse(&text).ok()?.to_file_path().ok()?
    } else {
        let path = PathBuf::from(arg);
        if path.is_absolute() {
            path
        } else {
            cwd.join(path)
        }
    };
    classify_path(path)
}

fn classify_path(path: PathBuf) -> Option<(OpenKind, PathBuf)> {
    if path.is_dir() {
        Some((OpenKind::Workspace, path))
    } else if is_markdown_path(&path) {
        Some((OpenKind::Document, path))
    } else {
        None
    }
}

#[tauri::command]
pub(crate) async fn pick_editor_open_path(
    window: WebviewWindow,
    kind: OpenKind,
) -> Result<Option<String>, String> {
    if !is_editor_webview(window.label()) {
        return Err("Only an editor window can choose a document or workspace".into());
    }
    let dialog = window.dialog().file().set_parent(&window);
    let selected = match kind {
        OpenKind::Document => dialog
            .set_title("Open Markdown")
            .add_filter("Markdown", MARKDOWN_EXTENSIONS)
            .blocking_pick_file(),
        OpenKind::Workspace => dialog
            .set_title("Open Markdown Folder")
            .blocking_pick_folder(),
    };
    selected
        .map(|path| path.into_path().map(|path| path_to_string(&path)))
        .transpose()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwarded_relative_paths_use_the_second_process_working_directory() {
        let cwd = std::env::temp_dir();
        let path = cli_path("notes/a.md".into(), &cwd).unwrap();
        assert!(matches!(path.0, OpenKind::Document));
        assert_eq!(path.1, cwd.join("notes/a.md"));
        let folder = cli_path(".".into(), &cwd).unwrap();
        assert!(matches!(folder.0, OpenKind::Workspace));
        assert!(cli_path("--flag".into(), &cwd).is_none());
        assert!(cli_path("image.png".into(), &cwd).is_none());
    }

    #[test]
    fn file_urls_decode_paths_and_ignore_remote_urls() {
        let path = std::env::temp_dir().join("中文 #1.md");
        let url = tauri::Url::from_file_path(&path).unwrap().to_string();
        assert_eq!(cli_path(url.into(), Path::new("")).unwrap().1, path);
        assert!(cli_path("https://example.com/notes.md".into(), Path::new("")).is_none());
    }
}
