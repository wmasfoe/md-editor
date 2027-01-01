//! App-level ownership and delivery of document and workspace opens.

mod identity;
mod registry;

use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

use tauri::{
    webview::{PageLoadEvent, PageLoadPayload},
    AppHandle, Emitter, EventTarget, Manager, State, Webview, WebviewWindow, WebviewWindowBuilder,
    Window, WindowEvent,
};
use uuid::Uuid;

use crate::platform_contract::MAIN_WINDOW_LABEL;
pub(crate) use identity::OpenKind;
use identity::{Locator, OpenTarget};
use registry::{
    Completion, ObservedPaths, OpenDelivery, OutcomeReceiver, Plan, Registry, RouteOutcome,
    RouteResponse, Snapshot, SnapshotInput, WindowSession, STALE_OPEN,
};

const OPEN_EVENT: &str = "md-editor:editor-window-open";
const OPEN_TIMEOUT: Duration = Duration::from_secs(120);
const WINDOW_READY_TIMEOUT: Duration = Duration::from_secs(20);
const OPEN_WAIT_TIMEOUT: &str = "Timed out waiting for the editor to complete the open request";

#[derive(Default)]
pub(crate) struct EditorWindows(Mutex<Registry>);

impl EditorWindows {
    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

struct OpenAdmission<'a> {
    windows: &'a EditorWindows,
    assigned: Option<(String, Uuid)>,
}

impl<'a> OpenAdmission<'a> {
    fn begin(windows: &'a EditorWindows, source: Option<(&str, u64)>) -> Result<Self, String> {
        let mut registry = windows.lock();
        if let Some((label, generation)) = source {
            registry.require_ready(label, generation)?;
        }
        registry.begin_open()?;
        Ok(Self {
            windows,
            assigned: None,
        })
    }
}

impl Drop for OpenAdmission<'_> {
    fn drop(&mut self) {
        let mut registry = self.windows.lock();
        if let Some((label, request_id)) = &self.assigned {
            registry.abort_before_apply(label, *request_id, "The open operation was interrupted");
        }
        registry.end_open();
    }
}

pub(crate) fn is_editor_label(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL
        || label
            .strip_prefix("editor-")
            .and_then(|suffix| {
                Uuid::parse_str(suffix)
                    .ok()
                    .map(|id| id.to_string() == suffix)
            })
            .unwrap_or(false)
}

pub(crate) fn register_main(app: &AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Err("The main editor window is missing".into());
    };
    let focused = window.is_focused().unwrap_or(false);
    let state = app.state::<EditorWindows>();
    let mut registry = state.lock();
    registry.register(window.label().into(), false);
    if focused {
        registry.record_focus(window.label());
    }
    Ok(())
}

pub(crate) fn on_page_load(webview: &Webview, payload: &PageLoadPayload<'_>) {
    if payload.event() != PageLoadEvent::Started || !is_editor_label(webview.label()) {
        return;
    }
    let app = webview.app_handle();
    let started = if let Some(windows) = app.try_state::<EditorWindows>() {
        let mut registry = windows.lock();
        if registry.page_started(webview.label()) {
            // Keep cleanup and ready activation serialized with generation changes.
            crate::document_watcher::cleanup_window(app, webview.label());
            crate::folder_watcher::cleanup_window(app, webview.label());
            app.state::<crate::style_learning::StyleLearningScopes>()
                .release_window(webview.label());
            app.state::<crate::save_runtime::WindowSaveRuntimes>()
                .release_window(webview.label());
            if let Ok(generation) = registry.generation(webview.label()) {
                crate::session_storage::window_leases()
                    .advance_generation(webview.label(), generation);
            }
            if let Some(updater) = app.try_state::<crate::app_updater::AppUpdater>() {
                updater.release_window(webview.label());
            }
            true
        } else {
            false
        }
    } else {
        false
    };
    if started {
        let _ = app.emit("md-editor:editor-window-closed", ());
    }
}

pub(crate) fn require_current_generation(
    window: &WebviewWindow,
    generation: u64,
) -> Result<(), String> {
    let windows = window.state::<EditorWindows>();
    let state = windows.lock();
    state.require_ready(window.label(), generation)
}

pub(crate) fn app_window_generation_is_current(
    app: &AppHandle,
    label: &str,
    generation: u64,
) -> bool {
    app.try_state::<EditorWindows>()
        .is_some_and(|windows| windows.lock().require_ready(label, generation).is_ok())
}

pub(crate) fn on_window_event(window: &Window, event: &WindowEvent) {
    if !is_editor_label(window.label()) {
        return;
    }
    if let Some(windows) = window.app_handle().try_state::<EditorWindows>() {
        match event {
            WindowEvent::Focused(true) => windows.lock().record_focus(window.label()),
            WindowEvent::Destroyed => windows.lock().unregister(
                window.label(),
                "The target editor closed before completing the open request",
            ),
            _ => {}
        }
    }
}

pub(crate) fn most_recent_editor(app: &AppHandle) -> Option<WebviewWindow> {
    let label = app.state::<EditorWindows>().lock().most_recent(true)?;
    app.get_webview_window(&label)
}

pub(crate) fn with_current_generation<T>(
    window: &WebviewWindow,
    generation: u64,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let windows = window.state::<EditorWindows>();
    let state = windows.lock();
    state.require_ready(window.label(), generation)?;
    action()
}

pub(crate) fn try_freeze_opens(app: &AppHandle) -> Result<(), String> {
    app.state::<EditorWindows>().lock().freeze()
}

pub(crate) fn thaw_opens(app: &AppHandle) {
    app.state::<EditorWindows>().lock().thaw();
}

pub(crate) async fn reopen_or_create(app: &AppHandle) -> Result<String, String> {
    let windows = app.state::<EditorWindows>();
    let _admission = OpenAdmission::begin(&windows, None)?;
    let (label, create) = windows.lock().reopen();
    if create {
        create_editor_window(app, &label).await?;
    }
    if let Err(error) = wait_for_ready(&windows, &label).await {
        if create {
            close_unready_window(app, &label, &error);
        }
        return Err(error);
    }
    restore_focus(app, &label)?;
    Ok(label)
}

#[tauri::command]
pub(crate) async fn editor_window_new(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
) -> Result<String, String> {
    create_independent(
        window.app_handle(),
        &windows,
        Some((window.label(), generation)),
    )
    .await
}

/// A native application menu can explicitly open a new editor with an auxiliary focused.
pub(crate) async fn create_independent_from_app(app: &AppHandle) -> Result<String, String> {
    create_independent(app, &app.state::<EditorWindows>(), None).await
}

async fn create_independent(
    app: &AppHandle,
    windows: &EditorWindows,
    source: Option<(&str, u64)>,
) -> Result<String, String> {
    let _admission = OpenAdmission::begin(windows, source)?;
    let label = windows.lock().new_window();
    create_editor_window(app, &label).await?;
    if let Err(error) = wait_for_ready(windows, &label).await {
        close_unready_window(app, &label, &error);
        return Err(error);
    }
    Ok(label)
}

#[tauri::command]
pub(crate) async fn editor_window_ready(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    snapshot: SnapshotInput,
) -> Result<WindowSession, String> {
    // Recheck this native generation after filesystem work. A ready call from
    // before a reload cannot activate subscriptions for the replacement page.
    let label = window.label();
    let generation = windows.lock().generation(label)?;
    let snapshot = read_snapshot(snapshot).await?;
    let extra = snapshot_paths(&snapshot);
    let app = window.app_handle();
    let reveal = with_observations(&windows, extra, |registry, observed| {
        let Some(reveal) = registry.ready(label, generation, snapshot, observed)? else {
            return Ok(false);
        };
        crate::document_watcher::activate_window_generation(app, label, generation);
        crate::folder_watcher::activate_window_generation(app, label, generation);
        Ok(reveal)
    })
    .await?;
    if reveal {
        restore_focus(app, label)?;
    }
    Ok(WindowSession {
        label: label.into(),
        generation,
    })
}

#[tauri::command]
pub(crate) async fn editor_window_update(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
    snapshot: SnapshotInput,
) -> Result<(), String> {
    windows.lock().require_ready(window.label(), generation)?;
    let snapshot = read_snapshot(snapshot).await?;
    let extra = snapshot_paths(&snapshot);
    with_observations(&windows, extra, |registry, observed| {
        registry.update(window.label(), generation, snapshot, observed)
    })
    .await
}

#[tauri::command]
pub(crate) fn editor_window_take_open(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
) -> Result<Option<OpenDelivery>, String> {
    windows
        .lock()
        .take(window.label(), generation, Instant::now())
}

#[tauri::command]
pub(crate) async fn editor_window_reserve_document(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
    request_id: String,
    path: PathBuf,
) -> Result<bool, String> {
    let request_id = Uuid::parse_str(&request_id).map_err(|_| STALE_OPEN.to_owned())?;
    let session = WindowSession {
        label: window.label().into(),
        generation,
    };
    windows
        .lock()
        .require_before_apply(&session.label, generation, request_id, Instant::now())?;
    let document =
        tauri::async_runtime::spawn_blocking(move || OpenTarget::resolve(OpenKind::Document, path))
            .await
            .map_err(|error| error.to_string())??;
    let extra = vec![document.locator.clone()];
    with_observations(&windows, extra, |registry, observed| {
        registry.reserve_initial_document(&session, request_id, document, observed, Instant::now())
    })
    .await
}

#[tauri::command]
pub(crate) fn editor_window_begin_apply(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
    request_id: String,
) -> Result<(), String> {
    let request_id = Uuid::parse_str(&request_id).map_err(|_| STALE_OPEN.to_owned())?;
    windows
        .lock()
        .begin_apply(window.label(), generation, request_id, Instant::now())
}

#[tauri::command]
pub(crate) async fn editor_window_verify_navigation_target(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
    request_id: String,
    path: PathBuf,
) -> Result<bool, String> {
    let request_id = Uuid::parse_str(&request_id).map_err(|_| STALE_OPEN.to_owned())?;
    windows.lock().require_ready(window.label(), generation)?;
    let live = Locator::document(path);
    with_observations(&windows, vec![live.clone()], |registry, observed| {
        registry.verify_navigation_target(
            window.label(),
            generation,
            request_id,
            &live,
            observed,
            Instant::now(),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn editor_window_complete_open(
    window: WebviewWindow,
    windows: State<'_, EditorWindows>,
    generation: u64,
    request_id: String,
    outcome: Completion,
    snapshot: SnapshotInput,
) -> Result<(), String> {
    let request_id = Uuid::parse_str(&request_id).map_err(|_| STALE_OPEN.to_owned())?;
    let session = WindowSession {
        label: window.label().into(),
        generation,
    };
    windows
        .lock()
        .validate_completion(&session, request_id, outcome, Instant::now())?;
    let result = async {
        let snapshot = read_snapshot(snapshot).await?;
        let extra = snapshot_paths(&snapshot);
        with_observations(&windows, extra, |registry, observed| {
            registry.complete(
                &session,
                request_id,
                outcome,
                snapshot,
                observed,
                Instant::now(),
            )
        })
        .await
    }
    .await;
    if let Err(error) = &result {
        // Invalid or unreadable completion snapshots cannot strand an applying reservation.
        windows.lock().fail_completion(&session, request_id, error);
    }
    result
}

#[tauri::command]
pub(crate) async fn editor_window_open(
    window: WebviewWindow,
    generation: u64,
    kind: OpenKind,
    path: PathBuf,
    navigation: Option<serde_json::Value>,
) -> Result<RouteResponse, String> {
    route(
        window.app_handle(),
        Some((window.label(), generation)),
        kind,
        path,
        navigation,
    )
    .await
}

pub(crate) async fn route_open(
    app: &AppHandle,
    kind: OpenKind,
    path: PathBuf,
) -> Result<RouteResponse, String> {
    route(app, None, kind, path, None).await
}

async fn route(
    app: &AppHandle,
    source: Option<(&str, u64)>,
    kind: OpenKind,
    path: PathBuf,
    navigation: Option<serde_json::Value>,
) -> Result<RouteResponse, String> {
    let windows = app.state::<EditorWindows>();
    let mut admission = OpenAdmission::begin(&windows, source)?;
    let deadline = Instant::now() + OPEN_TIMEOUT;
    let mut path = path;
    loop {
        let target = tokio::time::timeout_at(
            deadline.into(),
            tauri::async_runtime::spawn_blocking(move || OpenTarget::resolve(kind, path)),
        )
        .await
        .map_err(|_| "Timed out resolving the requested path")?
        .map_err(|error| error.to_string())??;
        path = target.locator.path.clone();
        let (plan, mut changes) = tokio::time::timeout_at(
            deadline.into(),
            with_observations(&windows, Vec::new(), |registry, observed| {
                let plan = registry.plan(&target, observed, deadline, navigation.as_ref());
                Ok((plan, registry.subscribe()))
            }),
        )
        .await
        .map_err(|_| "Timed out assigning the editor open request")??;
        match plan {
            Plan::Focus(label) => {
                restore_focus(app, &label)?;
                return Ok(RouteResponse {
                    label,
                    outcome: RouteOutcome::Focused,
                });
            }
            Plan::Join(mut outcome) => {
                return wait_for_outcome(&mut outcome, deadline)
                    .await
                    .unwrap_or_else(|| Err(OPEN_WAIT_TIMEOUT.into()));
            }
            Plan::Wait => {
                tokio::time::timeout_at(deadline.into(), changes.changed())
                    .await
                    .map_err(|_| "Timed out waiting for the target editor")?
                    .map_err(|_| "The editor registry closed")?;
            }
            Plan::Assigned(mut assignment) => {
                let label = &assignment.label;
                admission.assigned = Some((label.clone(), assignment.request_id));
                if assignment.create {
                    create_editor_window(app, label).await?;
                }
                if assignment.ready {
                    // Delivery is retained in the registry until the receiver claims it.
                    if let Err(error) = restore_focus(app, label).and_then(|()| wake(app, label)) {
                        windows
                            .lock()
                            .abort_before_apply(label, assignment.request_id, &error);
                    }
                } else if let Err(error) = wait_for_ready(&windows, label).await {
                    windows
                        .lock()
                        .abort_before_apply(label, assignment.request_id, &error);
                    if assignment.create {
                        close_unready_window(app, label, &error);
                    }
                }
                if let Some(result) = wait_for_outcome(&mut assignment.outcome, deadline).await {
                    return result;
                }
                let mut registry = windows.lock();
                registry.abort_before_apply(label, assignment.request_id, OPEN_WAIT_TIMEOUT);
                // A receipt may have won the timeout race. A request still applying
                // remains reserved, even though this caller has stopped waiting.
                return assignment.outcome.borrow().clone().unwrap_or_else(|| {
                    Err("The editor is still applying the open request".into())
                });
            }
        }
    }
}

async fn read_snapshot(input: SnapshotInput) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || Snapshot::try_from(input))
        .await
        .map_err(|error| error.to_string())?
}

fn snapshot_paths(snapshot: &Snapshot) -> Vec<Locator> {
    snapshot
        .document
        .iter()
        .chain(snapshot.workspace.iter())
        .cloned()
        .collect()
}

async fn with_observations<T>(
    windows: &EditorWindows,
    extra: Vec<Locator>,
    apply: impl FnOnce(&mut Registry, &ObservedPaths) -> Result<T, String>,
) -> Result<T, String> {
    loop {
        let (changes, mut locators) = windows.lock().observe();
        locators.extend(extra.iter().cloned());
        let observed = tauri::async_runtime::spawn_blocking(move || {
            locators
                .into_iter()
                .map(|locator| {
                    let path = locator.inspect();
                    (locator, path)
                })
                .collect()
        })
        .await
        .map_err(|error| error.to_string())?;
        let mut registry = windows.lock();
        // Disk inspection and native window APIs run without the routing lock.
        // Replan if ownership or reservations changed while IDs were resolved.
        if !changes
            .has_changed()
            .map_err(|_| "The editor registry closed")?
        {
            return apply(&mut registry, &observed);
        }
    }
}

async fn wait_for_ready(windows: &EditorWindows, label: &str) -> Result<(), String> {
    let deadline = Instant::now() + WINDOW_READY_TIMEOUT;
    loop {
        let mut changes = {
            let registry = windows.lock();
            match registry.is_ready(label) {
                Some(true) => return Ok(()),
                None => return Err("The target editor closed before it was ready".into()),
                Some(false) => registry.subscribe(),
            }
        };
        tokio::time::timeout_at(deadline.into(), changes.changed())
            .await
            .map_err(|_| "Timed out waiting for the editor window to become ready")?
            .map_err(|_| "The editor registry closed")?;
    }
}

async fn wait_for_outcome(
    outcome: &mut OutcomeReceiver,
    deadline: Instant,
) -> Option<Result<RouteResponse, String>> {
    match tokio::time::timeout_at(deadline.into(), outcome.wait_for(Option::is_some)).await {
        Ok(Ok(result)) => result.clone(),
        Ok(Err(_)) => Some(Err("The editor open request ended without a result".into())),
        Err(_) => None,
    }
}

async fn create_editor_window(app: &AppHandle, label: &str) -> Result<(), String> {
    let handle = app.clone();
    let window_label = label.to_owned();
    let result =
        tauri::async_runtime::spawn_blocking(move || build_editor_window(&handle, &window_label))
            .await
            .map_err(|error| error.to_string())
            .and_then(|result| result);
    if let Err(error) = &result {
        app.state::<EditorWindows>().lock().unregister(label, error);
    }
    result
}

fn build_editor_window(app: &AppHandle, label: &str) -> Result<(), String> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == MAIN_WINDOW_LABEL)
        .cloned()
        .ok_or("The main editor window configuration is missing")?;
    config.label = label.into();
    config.visible = false;
    config.focus = false;
    let theme = crate::settings::resolved_window_theme(&crate::settings::load_app_settings());
    let mut builder = WebviewWindowBuilder::from_config(app, &config)
        .map_err(|error| error.to_string())?
        .theme(theme);
    if let Some(background) = crate::settings::initial_window_background(theme) {
        builder = builder.background_color(background);
    }
    builder.build().map_err(|error| error.to_string())?;
    Ok(())
}

fn close_unready_window(app: &AppHandle, label: &str, reason: &str) {
    {
        let windows = app.state::<EditorWindows>();
        let mut registry = windows.lock();
        if registry.is_ready(label) != Some(false) {
            return;
        }
        registry.unregister(label, reason);
    }
    if let Some(window) = app.get_webview_window(label) {
        if let Err(error) = window.destroy() {
            eprintln!("Failed to close editor {label} after startup failure: {error}");
        }
    }
}

fn restore_focus(app: &AppHandle, label: &str) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or("The target editor window closed")?;
    if window.is_minimized().map_err(|error| error.to_string())? {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    if !window.is_visible().map_err(|error| error.to_string())? {
        window.show().map_err(|error| error.to_string())?;
    }
    window.set_focus().map_err(|error| error.to_string())
}

fn wake(app: &AppHandle, label: &str) -> Result<(), String> {
    app.emit_to(EventTarget::webview_window(label), OPEN_EVENT, ())
        .map_err(|error| error.to_string())
}
