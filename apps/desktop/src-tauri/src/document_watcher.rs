//! Each editor observes its active document through a shared, non-recursive parent watch.
//! Native events identify a subscription. Disk content and versions come from document_sync.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use notify_debouncer_mini::notify::RecursiveMode;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

use crate::file_commands::path_utils::canonicalize_existing_path;
use crate::watcher_registry::{Recipient, WatchRegistry};

pub const DOCUMENT_CHANGED_EVENT: &str = "md-editor-document-changed";
const DOCUMENT_DEBOUNCE: Duration = Duration::from_millis(200);

#[derive(Default)]
pub(crate) struct DocumentWatcherState(WatchRegistry<DocumentWatchOwner>);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentWatchOwner {
    path: String,
    watch_id: String,
}

#[derive(Clone, Serialize)]
struct DocumentWatchEvent<'a> {
    #[serde(flatten)]
    owner: &'a DocumentWatchOwner,
    generation: u64,
}

fn document_parent(owner: &DocumentWatchOwner) -> Result<PathBuf, String> {
    let path = Path::new(&owner.path);
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(format!(
            "Expected an absolute document path: {}",
            owner.path
        ));
    }
    let parent = path
        .parent()
        .and_then(Path::to_str)
        .ok_or_else(|| format!("Cannot resolve the parent directory of {}", owner.path))?;
    let parent = canonicalize_existing_path(parent, "document directory")?;
    if !parent.is_dir() {
        return Err(format!(
            "Document parent is not a directory: {}",
            parent.display()
        ));
    }
    Ok(parent)
}

#[tauri::command]
pub(crate) fn watch_markdown_document(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, DocumentWatcherState>,
    owner: DocumentWatchOwner,
    generation: u64,
) -> Result<(), String> {
    install_watch(
        &state,
        window.label(),
        generation,
        owner,
        move |recipient| {
            let _ = app.emit_to(
                EventTarget::webview_window(recipient.window),
                DOCUMENT_CHANGED_EVENT,
                DocumentWatchEvent {
                    owner: &recipient.owner,
                    generation: recipient.generation,
                },
            );
        },
    )
}

fn install_watch(
    state: &DocumentWatcherState,
    window: &str,
    generation: u64,
    owner: DocumentWatchOwner,
    emit: impl Fn(Recipient<DocumentWatchOwner>) + Send + 'static,
) -> Result<(), String> {
    state.0.install(
        Recipient {
            window: window.into(),
            generation,
            owner,
        },
        document_parent,
        DOCUMENT_DEBOUNCE,
        RecursiveMode::NonRecursive,
        move |root, replaced, result, recipients| {
            for recipient in recipients {
                let file_name = Path::new(&recipient.owner.path).file_name().unwrap();
                let touched = replaced
                    || result.as_ref().map_or(true, |events| {
                        events.iter().any(|event| {
                            event.path == root || event.path.file_name() == Some(file_name)
                        })
                    });
                if touched {
                    emit(recipient);
                }
            }
        },
    )
}

#[tauri::command]
pub(crate) fn unwatch_markdown_document(
    window: WebviewWindow,
    state: tauri::State<'_, DocumentWatcherState>,
    owner: DocumentWatchOwner,
    generation: u64,
) -> Result<bool, String> {
    state.0.stop(window.label(), generation, &owner)
}

/// Called with the native editor generation before that page can subscribe.
pub(crate) fn activate_window_generation(app: &AppHandle, window: &str, generation: u64) {
    app.state::<DocumentWatcherState>()
        .0
        .activate(window, generation);
}

/// Called at navigation start and again on window destruction as a fallback.
pub(crate) fn cleanup_window(app: &AppHandle, window: &str) {
    app.state::<DocumentWatcherState>().0.cleanup(window);
}

#[cfg(test)]
#[path = "../tests/watchers/document.rs"]
mod tests;
