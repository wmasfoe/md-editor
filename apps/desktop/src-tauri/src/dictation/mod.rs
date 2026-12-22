use std::sync::Arc;

use tauri::ipc::Channel;
use tauri::Manager;

use crate::platform_contract::MAIN_WINDOW_LABEL;
use crate::settings_window::SETTINGS_WINDOW_LABEL;

#[cfg(target_os = "macos")]
mod macos;
mod service;
#[cfg(not(target_os = "macos"))]
mod stub;
#[cfg(test)]
mod tests;
mod types;

#[cfg(target_os = "macos")]
pub(crate) use macos::NativeBackend as PlatformBackend;
#[cfg(not(target_os = "macos"))]
pub(crate) use stub::StubBackend as PlatformBackend;

pub(crate) use service::{DictationService, ResourceProgressSink, Timeouts};
pub(crate) use types::{
    DictationError, DictationEvent, DictationResourceEvent, DictationSystemSettingsTarget,
};

pub(crate) type DictationState = DictationService<PlatformBackend>;

pub(crate) fn create_state() -> DictationState {
    DictationService::new(PlatformBackend::new(), Timeouts::default())
}

/// Only the main editor window, while focused, may drive dictation. Auxiliary
/// windows (settings/about) and background windows are rejected.
pub(crate) fn is_authorized_caller_window(label: &str, focused: bool) -> bool {
    label == MAIN_WINDOW_LABEL && focused
}

/// Permission probing is also driven from the standalone settings window, so
/// `dictation_prepare` accepts both `main` and `settings`. Only the explicit
/// `request_access` path may surface a native TCC prompt and therefore requires
/// a focused caller; passive status queries never prompt or touch the
/// microphone, so they are allowed while the window is still unfocused (for
/// example before the cold/hot-reused settings window is revealed, or when the
/// main window rechecks after the settings window broadcasts saved config).
pub(crate) fn is_dictation_prepare_allowed(
    label: &str,
    focused: bool,
    request_access: bool,
) -> bool {
    let allowed_window = label == MAIN_WINDOW_LABEL || label == SETTINGS_WINDOW_LABEL;
    allowed_window && (!request_access || focused)
}

/// Opening a macOS System Settings pane surfaces system UI, so it follows the
/// same foreground rule as explicit permission requests: only a focused main
/// or settings window may call it.
pub(crate) fn is_dictation_system_settings_allowed(label: &str, focused: bool) -> bool {
    is_dictation_prepare_allowed(label, focused, true)
}

/// Cancel is allowed from either owning window without requiring focus: a
/// closing/unmounting settings window may already have lost focus when it asks
/// native to cancel its in-flight app-initiated resource request.
pub(crate) fn is_dictation_cancel_download_allowed(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL || label == SETTINGS_WINDOW_LABEL
}

#[cfg(target_os = "macos")]
fn open_system_settings(target: DictationSystemSettingsTarget) -> Result<(), DictationError> {
    macos::open_system_settings(target)
}

#[cfg(not(target_os = "macos"))]
fn open_system_settings(target: DictationSystemSettingsTarget) -> Result<(), DictationError> {
    stub::open_system_settings(target)
}

fn sink_from_channel(channel: Channel<DictationEvent>) -> service::EventSink {
    Arc::new(move |event| {
        let _ = channel.send(event);
    })
}

fn require_foreground_editor(window: &tauri::WebviewWindow) -> Result<String, String> {
    let label = window.label();
    let focused = window.is_focused().unwrap_or(false);
    if is_authorized_caller_window(label, focused) {
        Ok(label.to_owned())
    } else {
        Err(DictationError::Failed.as_str().to_string())
    }
}

fn require_dictation_prepare_window(
    window: &tauri::WebviewWindow,
    request_access: bool,
) -> Result<String, String> {
    let label = window.label();
    let focused = window.is_focused().unwrap_or(false);
    if is_dictation_prepare_allowed(label, focused, request_access) {
        Ok(label.to_owned())
    } else {
        Err(DictationError::Failed.as_str().to_string())
    }
}

/// Stopping is always allowed from the main editor window (even if focus was
/// just lost) so the microphone can be released promptly. The service still
/// binds the session to its originating window label.
fn require_editor_window(window: &tauri::WebviewWindow) -> Result<String, String> {
    let label = window.label();
    if label == MAIN_WINDOW_LABEL {
        Ok(label.to_owned())
    } else {
        Err(DictationError::Failed.as_str().to_string())
    }
}

/// Hang guard for `dictation_prepare`. Kept just above the service's bounded
/// prepare-flow timeout so the service normally completes waiters and releases
/// the slot first; this guard is only a safety net for a lost completion or
/// timer. On expiry it also asks the service to release the stale flow so the
/// next explicit prepare can start fresh.
const PREPARE_ANSWER_GUARD: std::time::Duration =
    service::DEFAULT_PREPARE_TIMEOUT.saturating_add(std::time::Duration::from_secs(5));

#[tauri::command]
pub(crate) async fn dictation_prepare(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    locale: String,
    request_access: bool,
) -> Result<String, String> {
    require_dictation_prepare_window(&window, request_access)?;
    let service = state.inner().clone();
    let guard_service = service.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel::<types::DictationStatus>(1);
    let flow_id = tauri::async_runtime::spawn_blocking(move || {
        service.prepare(
            &locale,
            request_access,
            Box::new(move |status| {
                let _ = sender.try_send(status);
            }),
        )
    })
    .await
    .map_err(|_| DictationError::Failed.as_str().to_string())?;
    match tokio::time::timeout(PREPARE_ANSWER_GUARD, receiver.recv()).await {
        Ok(Some(status)) => Ok(status.as_str().to_string()),
        Ok(None) => Err(DictationError::Failed.as_str().to_string()),
        Err(_) => {
            if let Some(flow_id) = flow_id {
                guard_service.expire_prepare_flow(flow_id);
            }
            Err(DictationError::Unavailable.as_str().to_string())
        }
    }
}

#[tauri::command]
pub(crate) async fn dictation_start(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    session_id: String,
    locale: String,
    on_event: Channel<DictationEvent>,
) -> Result<(), String> {
    let service = state.inner().clone();
    // Capture the focus generation before checking focus, then pass it into the
    // blocking start: a blur that lands while startup is queued invalidates the
    // generation and prevents the microphone from opening in the background.
    let focus_epoch = service.focus_epoch(window.label());
    let source_label = require_foreground_editor(&window)?;
    let sink = sink_from_channel(on_event);
    tauri::async_runtime::spawn_blocking(move || {
        service.start(&session_id, &source_label, &locale, focus_epoch, sink)
    })
    .await
    .map_err(|_| DictationError::Failed.as_str().to_string())?
    .map_err(|error| error.as_str().to_string())
}

/// Explicit user-triggered speech asset download (macOS 26+ only).
///
/// Only the focused main/settings window may call it; passive status queries
/// and dictation starts never reach this command. The work runs on a blocking
/// worker so neither the Tauri main thread nor the short `dictation_prepare`
/// flow waits on the system asset download.
#[tauri::command]
pub(crate) async fn dictation_download_resources(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    request_id: u64,
    locale: String,
    on_event: Channel<DictationResourceEvent>,
) -> Result<(), String> {
    require_dictation_prepare_window(&window, true)?;
    let service = state.inner().clone();
    let channel = Arc::new(on_event);
    let progress: ResourceProgressSink = Arc::new(move |fraction| {
        let _ = channel.send(DictationResourceEvent::Progress { fraction });
    });
    tauri::async_runtime::spawn_blocking(move || {
        service.download_resources(request_id, &locale, progress)
    })
    .await
    .map_err(|_| DictationError::Failed.as_str().to_string())?
    .map_err(|error| error.as_str().to_string())
}

/// Cancels an app-initiated speech resource preparation by request id. Safe to
/// call while its download command is in flight; does not wait for or attempt
/// to force-stop the shared system download.
#[tauri::command]
pub(crate) async fn dictation_cancel_resource_download(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    request_id: u64,
) -> Result<(), String> {
    if !is_dictation_cancel_download_allowed(window.label()) {
        return Err(DictationError::Failed.as_str().to_string());
    }
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.cancel_resource_download(request_id))
        .await
        .map_err(|_| DictationError::Failed.as_str().to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn dictation_stop(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    session_id: String,
    cancel: bool,
) -> Result<bool, String> {
    let source_label = require_editor_window(&window)?;
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.stop(&session_id, &source_label, cancel))
        .await
        .map_err(|_| DictationError::Failed.as_str().to_string())?
        .map_err(|error| error.as_str().to_string())
}

/// Coalesced recovery query: returns which of the requested session ids have
/// confirmed native cleanup completion. Never starts recording or re-issues a
/// stop; only the main editor window may query.
#[tauri::command]
pub(crate) fn dictation_confirm_stopped(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, DictationState>,
    session_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    require_editor_window(&window)?;
    Ok(state.inner().confirm_stopped(&session_ids))
}

/// Opens a whitelisted macOS System Settings pane for a dictation problem.
///
/// Only the closed [`DictationSystemSettingsTarget`] enum crosses IPC; the
/// native bridge maps it to fixed `x-apple.systempreferences:` candidates and
/// never accepts a caller-supplied URL, keeping the command shell-free.
#[tauri::command]
pub(crate) fn dictation_open_system_settings(
    window: tauri::WebviewWindow,
    target: DictationSystemSettingsTarget,
) -> Result<(), String> {
    let label = window.label();
    let focused = window.is_focused().unwrap_or(false);
    if !is_dictation_system_settings_allowed(label, focused) {
        return Err(DictationError::Failed.as_str().to_string());
    }
    open_system_settings(target).map_err(|error| error.as_str().to_string())
}

/// Called from window focus-loss / destroy events; runs off the main thread.
/// Dictation only opens capture on macOS, so non-macOS event handlers skip the
/// spawn entirely.
#[cfg(target_os = "macos")]
pub(crate) fn cancel_for_window(state: &DictationState, source_label: String) {
    let service = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.cancel_for_source(&source_label);
    });
}

/// Called from the app exit event to release the microphone before quitting.
pub(crate) fn shutdown_for_app(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<DictationState>() {
        state.shutdown();
    }
}
