//! The updater package and its downloaded bytes live for the application lifetime.
use std::{sync::Arc, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

use crate::{app_exit, platform_contract::is_editor_webview};

const STATUS_EVENT: &str = "md-editor:app-update-status";
const COMMAND_EVENT: &str = "md-editor-update-command";

#[derive(Clone, Debug, Eq, PartialEq)]
struct UpdateLeader {
    label: String,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct AppUpdater {
    state: Mutex<UpdaterState>,
    leader: std::sync::Mutex<Option<UpdateLeader>>,
}

impl AppUpdater {
    pub(crate) fn release_window(&self, label: &str) {
        if let Ok(mut leader) = self.leader.lock() {
            if leader.as_ref().is_some_and(|leader| leader.label == label) {
                *leader = None;
            }
        }
    }

    fn leader_snapshot(&self) -> Option<UpdateLeader> {
        self.leader.lock().ok().and_then(|leader| leader.clone())
    }

    fn active_leader(&self, app: &AppHandle) -> Option<UpdateLeader> {
        let leader = self.leader_snapshot()?;
        crate::editor_windows::app_window_generation_is_current(
            app,
            &leader.label,
            leader.generation,
        )
        .then_some(leader)
    }
}

#[derive(Default)]
struct UpdaterState {
    update: Option<Update>,
    bytes: Option<Arc<Vec<u8>>>,
    status: Option<UpdateStatus>,
    checked_at: Option<std::time::Instant>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateStatus {
    current_version: String,
    state: &'static str,
    latest_version: Option<String>,
    release_notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    downloaded_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_bytes: Option<u64>,
}

impl UpdateStatus {
    fn new(app: &AppHandle, update: Option<&Update>, state: &'static str) -> Self {
        Self {
            current_version: app.package_info().version.to_string(),
            state,
            latest_version: update.map(|candidate| candidate.version.clone()),
            release_notes: update.and_then(|candidate| candidate.body.clone()),
            downloaded_bytes: None,
            total_bytes: None,
        }
    }
}

fn publish(app: &AppHandle, state: &mut UpdaterState, status: UpdateStatus) -> UpdateStatus {
    state.status = Some(status.clone());
    let _ = app.emit(STATUS_EVENT, &status);
    status
}

#[tauri::command]
pub(crate) async fn read_app_update_status(
    updater: tauri::State<'_, AppUpdater>,
) -> Result<Option<UpdateStatus>, String> {
    Ok(updater.state.lock().await.status.clone())
}

#[tauri::command]
pub(crate) async fn check_app_update(
    app: AppHandle,
    window: WebviewWindow,
    updater: tauri::State<'_, AppUpdater>,
) -> Result<UpdateStatus, String> {
    require_editor(&window)?;
    let started = std::time::Instant::now();
    let mut state = updater.state.lock().await;
    if let Some(status) = state.status.as_ref() {
        if state.bytes.is_some() || state.checked_at.is_some_and(|when| when >= started) {
            return Ok(status.clone());
        }
    }
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())?;
    let disposition = if update.is_some() {
        "available"
    } else {
        "up-to-date"
    };
    let status = UpdateStatus::new(&app, update.as_ref(), disposition);
    state.checked_at = Some(std::time::Instant::now());
    state.update = update;
    Ok(publish(&app, &mut state, status))
}

#[tauri::command]
pub(crate) async fn download_app_update(
    app: AppHandle,
    window: WebviewWindow,
    updater: tauri::State<'_, AppUpdater>,
) -> Result<UpdateStatus, String> {
    require_editor(&window)?;
    let mut state = updater.state.lock().await;
    if let Some(status) = state.status.as_ref().filter(|_| state.bytes.is_some()) {
        return Ok(status.clone());
    }
    let mut update = state.update.clone().ok_or("missing-pending-update")?;
    update.timeout = Some(Duration::from_secs(30 * 60));
    let mut status = UpdateStatus::new(&app, Some(&update), "downloading");
    let mut last_progress = None;
    let mut downloaded = 0;
    let _ = app.emit(STATUS_EVENT, &status);
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk;
                status.downloaded_bytes = Some(downloaded);
                status.total_bytes = total;
                let now = std::time::Instant::now();
                if last_progress.map_or(true, |last| {
                    now.duration_since(last) >= Duration::from_millis(100)
                }) {
                    last_progress = Some(now);
                    let _ = app.emit(STATUS_EVENT, &status);
                }
            },
            || {},
        )
        .await;
    match bytes {
        Ok(bytes) => {
            status.state = "downloaded";
            state.bytes = Some(Arc::new(bytes));
            Ok(publish(&app, &mut state, status))
        }
        Err(error) => {
            // Retain the update metadata and let any editor retry the download.
            status.state = "available";
            publish(&app, &mut state, status);
            Err(error.to_string())
        }
    }
}

#[tauri::command]
pub(crate) async fn install_app_update(
    app: AppHandle,
    window: WebviewWindow,
    updater: tauri::State<'_, AppUpdater>,
    transaction: String,
) -> Result<UpdateStatus, String> {
    require_editor(&window)?;
    let mut state = updater.state.lock().await;
    let update = state.update.clone().ok_or("missing-downloaded-update")?;
    let bytes = state.bytes.clone().ok_or("missing-downloaded-update")?;
    app_exit::begin_install(&app, &transaction, window.label())?;
    // The process owns the install outcome. A reload can disconnect the IPC
    // response but cannot cancel this task or allow a new editor to start.
    let task = supervise_install(
        move || update.install(bytes.as_slice()),
        move |outcome| match outcome {
            InstallOutcome::Installed => app_exit::restart_after_install(&app, &transaction),
            InstallOutcome::Failed(error) => {
                app_exit::installation_failed(&app, &transaction);
                Err(error.to_string())
            }
            InstallOutcome::Unknown(error) => {
                app_exit::installation_result_unknown(&app, &transaction, &error);
                Err("The installer did not report a result. Inkpoint can be quit safely.".into())
            }
        },
    );
    task.await.map_err(|error| error.to_string())??;
    let app = window.app_handle();
    let status = UpdateStatus::new(app, state.update.as_ref(), "installed");
    state.bytes = None;
    state.update = None;
    Ok(publish(app, &mut state, status))
}

pub(super) enum InstallOutcome<E> {
    Installed,
    Failed(E),
    Unknown(String),
}

pub(super) fn supervise_install<E: Send + 'static, R: Send + 'static>(
    install: impl FnOnce() -> Result<(), E> + Send + 'static,
    settle: impl FnOnce(InstallOutcome<E>) -> R + Send + 'static,
) -> tauri::async_runtime::JoinHandle<R> {
    // Dropping an IPC's handle leaves the supervisor running on Tauri's runtime.
    tauri::async_runtime::spawn(async move {
        let outcome = match tauri::async_runtime::spawn_blocking(install).await {
            Ok(Ok(())) => InstallOutcome::Installed,
            Ok(Err(error)) => InstallOutcome::Failed(error),
            Err(error) => InstallOutcome::Unknown(error.to_string()),
        };
        settle(outcome)
    })
}

#[tauri::command]
pub(crate) fn is_app_update_owner(
    window: WebviewWindow,
    updater: tauri::State<'_, AppUpdater>,
    generation: u64,
) -> bool {
    if !is_editor_webview(window.label()) {
        return false;
    }
    let app = window.app_handle();
    if !crate::editor_windows::app_window_generation_is_current(app, window.label(), generation) {
        return false;
    }
    let candidate = UpdateLeader {
        label: window.label().to_owned(),
        generation,
    };
    for _ in 0..3 {
        let existing = updater.leader_snapshot();
        if let Some(existing) = existing.as_ref() {
            if existing == &candidate {
                return true;
            }
            if crate::editor_windows::app_window_generation_is_current(
                app,
                &existing.label,
                existing.generation,
            ) {
                return false;
            }
        }
        let Ok(mut leader) = updater.leader.lock() else {
            return false;
        };
        match leader.as_ref() {
            Some(current) if current == &candidate => return true,
            Some(current) if existing.as_ref() != Some(current) => continue,
            _ => {
                *leader = Some(candidate);
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub(crate) fn send_app_update_command(
    window: WebviewWindow,
    updater: tauri::State<'_, AppUpdater>,
    command: String,
) -> Result<(), String> {
    if window.label() != crate::settings_window::SETTINGS_WINDOW_LABEL
        && !is_editor_webview(window.label())
    {
        return Err("Update controls are unavailable in this window.".into());
    }
    if !matches!(command.as_str(), "sync" | "check" | "download" | "apply") {
        return Err("Unsupported update command.".into());
    }
    let app = window.app_handle();
    let label = updater
        .active_leader(app)
        .map(|leader| leader.label)
        .ok_or("Open an editor window to manage updates.")?;
    if command == "apply" {
        let target = app
            .get_webview_window(&label)
            .ok_or("The editor window closed.")?;
        target.unminimize().map_err(|error| error.to_string())?;
        target.show().map_err(|error| error.to_string())?;
        target.set_focus().map_err(|error| error.to_string())?;
    }
    app.emit_to(
        tauri::EventTarget::webview_window(label),
        COMMAND_EVENT,
        command,
    )
    .map_err(|error| error.to_string())
}

fn require_editor(window: &WebviewWindow) -> Result<(), String> {
    if is_editor_webview(window.label()) {
        Ok(())
    } else {
        Err("An editor window must manage the update.".into())
    }
}
