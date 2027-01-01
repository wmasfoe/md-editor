//! Coordinates one application-wide quit or updater transaction across editor webviews.
use std::{collections::HashMap, sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

use crate::{editor_windows, file_open, platform_contract::is_editor_webview};

const EXIT_EVENT: &str = "md-editor:app-exit";
const FREEZE_TIMEOUT: Duration = Duration::from_secs(12);
const INSTALL_RESULT_UNKNOWN: &str = "update-install-result-unknown";

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ExitPhase {
    Freeze,
    Prepare,
    Thaw,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitRequest<'a> {
    id: &'a str,
    phase: ExitPhase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TransactionStage {
    Preparing,
    Prepared,
    Installing,
    InstallResultUnknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EditorStart {
    Allowed,
    Installing,
    InstallResultUnknown,
}

#[derive(Debug, PartialEq, Eq)]
enum QuitDisposition {
    Prepare,
    Wait,
    Exit,
}

struct Transaction {
    id: String,
    owner: Option<String>,
    windows: Vec<String>,
    pending: HashMap<String, (ExitPhase, oneshot::Sender<Result<bool, String>>)>,
    failed: bool,
    stage: TransactionStage,
}

#[derive(Default)]
struct ExitState {
    transaction: Option<Transaction>,
    admitted: bool,
}

impl ExitState {
    fn take_for_thaw(&mut self, id: &str, installation_failed: bool) -> Option<Transaction> {
        if self.admitted
            || !self.transaction.as_ref().is_some_and(|tx| {
                tx.id == id
                    && match tx.stage {
                        TransactionStage::Preparing | TransactionStage::Prepared => {
                            !installation_failed
                        }
                        TransactionStage::Installing => installation_failed,
                        TransactionStage::InstallResultUnknown => false,
                    }
            })
        {
            return None;
        }
        self.transaction.take()
    }

    fn window_changed(&mut self, label: &str) -> Option<String> {
        if self.admitted {
            return None;
        }
        let tx = self.transaction.as_mut()?;
        if !matches!(
            tx.stage,
            TransactionStage::Preparing | TransactionStage::Prepared
        ) || !tx.windows.iter().any(|item| item == label)
        {
            return None;
        }
        tx.failed = true;
        tx.pending.clear();
        (tx.stage == TransactionStage::Prepared).then(|| tx.id.clone())
    }

    fn admit_unknown_install_exit(&mut self, id: Option<&str>) -> bool {
        if self.admitted
            || !self.transaction.as_ref().is_some_and(|tx| {
                tx.stage == TransactionStage::InstallResultUnknown
                    && id.map_or(true, |expected| tx.id == expected)
            })
        {
            return false;
        }
        // All participants already verified their durable drafts before installing.
        // Exit through the regular app shutdown path with the write freeze still held.
        self.admitted = true;
        true
    }

    fn request_quit(&mut self) -> QuitDisposition {
        if self.admit_unknown_install_exit(None) {
            QuitDisposition::Exit
        } else if self.transaction.is_some() || self.admitted {
            QuitDisposition::Wait
        } else {
            QuitDisposition::Prepare
        }
    }
}

pub(crate) struct AppExit {
    state: Mutex<ExitState>,
    install_barrier: watch::Sender<EditorStart>,
}

impl Default for AppExit {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            install_barrier: watch::channel(EditorStart::Allowed).0,
        }
    }
}

impl AppExit {
    pub(crate) fn admitted(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.admitted)
    }

    pub(crate) fn active(&self) -> bool {
        self.state
            .lock()
            .map_or(true, |state| state.transaction.is_some())
    }

    fn begin_install(&self, id: &str, owner: &str) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|error| error.to_string())?;
        let tx = state
            .transaction
            .as_mut()
            .filter(|tx| {
                tx.id == id
                    && tx.owner.as_deref() == Some(owner)
                    && tx.stage == TransactionStage::Prepared
                    && !tx.failed
            })
            .ok_or("Verify and settle every editor window before installing an update.")?;
        tx.stage = TransactionStage::Installing;
        self.install_barrier.send_replace(EditorStart::Installing);
        Ok(())
    }

    async fn wait_for_editor_start(&self) -> Result<(), String> {
        let mut barrier = self.install_barrier.subscribe();
        let start = *barrier
            .wait_for(|start| *start != EditorStart::Installing)
            .await
            .map_err(|error| error.to_string())?;
        match start {
            EditorStart::Allowed => Ok(()),
            EditorStart::InstallResultUnknown => Err(INSTALL_RESULT_UNKNOWN.into()),
            EditorStart::Installing => unreachable!("the startup barrier is still closed"),
        }
    }

    fn record_unknown_install(&self, id: &str) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        if state.admitted {
            return false;
        }
        let Some(tx) = state
            .transaction
            .as_mut()
            .filter(|tx| tx.id == id && tx.stage == TransactionStage::Installing)
        else {
            return false;
        };
        tx.stage = TransactionStage::InstallResultUnknown;
        self.install_barrier
            .send_replace(EditorStart::InstallResultUnknown);
        true
    }

    fn complete_install_for_restart(&self, id: &str) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|error| error.to_string())?;
        if state.admitted
            || !state
                .transaction
                .as_ref()
                .is_some_and(|tx| tx.id == id && tx.stage == TransactionStage::Installing)
        {
            return Err("The application update transaction expired.".into());
        }
        state.admitted = true;
        Ok(())
    }

    fn release(&self, id: &str, installation_failed: bool, on_thaw: impl FnOnce(Transaction)) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let Some(transaction) = state.take_for_thaw(id, installation_failed) else {
            return;
        };
        on_thaw(transaction);
        self.install_barrier.send_replace(EditorStart::Allowed);
    }
}

pub(crate) fn request_quit(app: &AppHandle) {
    let disposition = app
        .state::<AppExit>()
        .state
        .lock()
        .map_or(QuitDisposition::Wait, |mut state| state.request_quit());
    match disposition {
        QuitDisposition::Exit => return app.exit(0),
        QuitDisposition::Wait => return,
        QuitDisposition::Prepare => {}
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match prepare(&app, None).await {
            Ok(Some(id)) => {
                if let Err(error) = finish(&app, &id, None, true) {
                    thaw(&app, &id);
                    file_open::report_error(&app, &error);
                }
            }
            Ok(None) => {}
            Err(error) => file_open::report_error(&app, &error),
        }
    });
}

#[tauri::command]
pub(crate) fn request_app_quit(window: WebviewWindow) {
    request_quit(window.app_handle());
}

async fn prepare(app: &AppHandle, owner: Option<String>) -> Result<Option<String>, String> {
    let owned = app.state::<AppExit>();
    let id = Uuid::new_v4().to_string();
    let windows = {
        let mut state = owned.state.lock().map_err(|error| error.to_string())?;
        if state.transaction.is_some() || state.admitted {
            return Err("An application exit is already in progress.".into());
        }
        if file_open::system_open_busy(app) {
            return Err("Inkpoint is opening a file or folder. Try again when it finishes.".into());
        }
        editor_windows::try_freeze_opens(app)?;
        let mut windows: Vec<_> = app
            .webview_windows()
            .into_keys()
            .filter(|label| is_editor_webview(label))
            .collect();
        let recent = crate::recent_editor_label(app);
        windows.sort_by_key(|label| (recent.as_deref() != Some(label.as_str()), label.clone()));
        state.transaction = Some(Transaction {
            id: id.clone(),
            owner,
            windows: windows.clone(),
            pending: HashMap::new(),
            failed: false,
            stage: TransactionStage::Preparing,
        });
        windows
    };

    let result = prepare_windows(app, &id, &windows).await;
    if !matches!(result, Ok(true)) {
        thaw(app, &id);
    }
    result.map(|ready| ready.then_some(id))
}

async fn prepare_windows(app: &AppHandle, id: &str, windows: &[String]) -> Result<bool, String> {
    // Send freeze to every editor before any editor can ask the user to save.
    for label in windows {
        crate::mcp_bridge::abandon_window_requests(app, label);
        #[cfg(target_os = "macos")]
        if let Some(dictation) = app.try_state::<crate::dictation::DictationState>() {
            crate::dictation::cancel_for_window(&dictation, label.clone());
        }
    }
    let freezes: Vec<_> = windows
        .iter()
        .map(|label| ask(app, id, label, ExitPhase::Freeze))
        .collect();
    for freeze in freezes {
        let frozen = tokio::time::timeout(FREEZE_TIMEOUT, freeze?)
            .await
            .map_err(|_| "An editor window did not acknowledge the exit request. Try again.")?
            .map_err(|_| "An editor window closed during exit preparation.")??;
        if !frozen {
            return Ok(false);
        }
    }
    for label in windows {
        let window = app
            .get_webview_window(label)
            .ok_or("An editor window closed during exit preparation.")?;
        window.unminimize().map_err(|error| error.to_string())?;
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        if !ask(app, id, label, ExitPhase::Prepare)?
            .await
            .map_err(|_| "An editor window closed during exit preparation.")??
        {
            return Ok(false);
        }
    }
    let owned = app.state::<AppExit>();
    let mut state = owned.state.lock().map_err(|error| error.to_string())?;
    let transaction = state
        .transaction
        .as_mut()
        .filter(|tx| tx.id == id && !tx.failed)
        .ok_or("An editor window changed during exit preparation.")?;
    transaction.stage = TransactionStage::Prepared;
    Ok(true)
}

type ExitReply = oneshot::Receiver<Result<bool, String>>;

fn ask(app: &AppHandle, id: &str, label: &str, phase: ExitPhase) -> Result<ExitReply, String> {
    let (send, receive) = oneshot::channel();
    {
        let owned = app.state::<AppExit>();
        let mut state = owned.state.lock().map_err(|error| error.to_string())?;
        let transaction = state
            .transaction
            .as_mut()
            .filter(|tx| tx.id == id && !tx.failed)
            .ok_or("The application exit request expired.")?;
        transaction.pending.insert(label.to_string(), (phase, send));
    }
    emit(app, label, id, phase)?;
    Ok(receive)
}

fn emit(app: &AppHandle, label: &str, id: &str, phase: ExitPhase) -> Result<(), String> {
    app.emit_to(
        tauri::EventTarget::webview_window(label),
        EXIT_EVENT,
        ExitRequest { id, phase },
    )
    .map_err(|error| error.to_string())
}

fn thaw(app: &AppHandle, id: &str) {
    release_transaction(app, id, false);
}

fn release_transaction(app: &AppHandle, id: &str, installation_failed: bool) {
    let owned = app.state::<AppExit>();
    owned.release(id, installation_failed, |transaction| {
        for label in transaction.windows {
            let _ = emit(app, &label, &transaction.id, ExitPhase::Thaw);
        }
        editor_windows::thaw_opens(app);
    });
}

fn finish(app: &AppHandle, id: &str, owner: Option<&str>, proceed: bool) -> Result<(), String> {
    {
        let owned = app.state::<AppExit>();
        let mut state = owned.state.lock().map_err(|error| error.to_string())?;
        let tx = state
            .transaction
            .as_ref()
            .filter(|tx| tx.id == id && tx.owner.as_deref() == owner);
        let Some(tx) = tx else {
            return if proceed {
                Err("The application exit request expired.".into())
            } else {
                Ok(())
            };
        };
        if proceed {
            if tx.failed || tx.stage != TransactionStage::Prepared {
                return Err("An editor window changed during exit preparation.".into());
            }
            state.admitted = true;
        }
    }
    if !proceed {
        thaw(app, id);
    } else if owner.is_some() {
        app.request_restart();
    } else {
        app.exit(0);
    }
    Ok(())
}

pub(crate) fn window_changed(app: &AppHandle, label: &str) {
    let owned = app.state::<AppExit>();
    let abort = owned
        .state
        .lock()
        .ok()
        .and_then(|mut state| state.window_changed(label));
    if let Some(id) = abort {
        thaw(app, &id);
    }
}

#[tauri::command]
pub(crate) async fn wait_for_editor_start(
    window: WebviewWindow,
    exit: tauri::State<'_, AppExit>,
) -> Result<(), String> {
    if !is_editor_webview(window.label()) {
        return Err("This command applies to editor windows.".into());
    }
    // After an install starts, a page reload must not create an unfrozen editor.
    exit.wait_for_editor_start().await
}

#[tauri::command]
pub(crate) fn reply_app_exit(
    window: WebviewWindow,
    exit: tauri::State<'_, AppExit>,
    id: String,
    phase: String,
    ready: bool,
    error: Option<String>,
) -> Result<(), String> {
    let mut state = exit.state.lock().map_err(|error| error.to_string())?;
    let Some(tx) = state.transaction.as_mut().filter(|tx| tx.id == id) else {
        return Ok(());
    };
    let Some((expected, _)) = tx.pending.get(window.label()) else {
        return Ok(());
    };
    if !matches!(
        (*expected, phase.as_str()),
        (ExitPhase::Freeze, "freeze") | (ExitPhase::Prepare, "prepare")
    ) {
        return Err("Invalid application exit reply.".into());
    }
    if let Some((_, reply)) = tx.pending.remove(window.label()) {
        let _ = reply.send(error.map_or(Ok(ready), Err));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn prepare_app_update(window: WebviewWindow) -> Result<Option<String>, String> {
    if !is_editor_webview(window.label()) {
        return Err("An editor window must initiate the application update.".into());
    }
    prepare(window.app_handle(), Some(window.label().to_owned())).await
}

#[tauri::command]
pub(crate) fn finish_app_update(
    window: WebviewWindow,
    id: String,
    restart: bool,
) -> Result<(), String> {
    let app = window.app_handle();
    finish(app, &id, Some(window.label()), restart)
}

pub(crate) fn begin_install(app: &AppHandle, id: &str, owner: &str) -> Result<(), String> {
    app.state::<AppExit>().begin_install(id, owner)
}

pub(crate) fn restart_after_install(app: &AppHandle, id: &str) -> Result<(), String> {
    app.state::<AppExit>().complete_install_for_restart(id)?;
    app.request_restart();
    Ok(())
}

pub(crate) fn installation_failed(app: &AppHandle, id: &str) {
    release_transaction(app, id, true);
}

pub(crate) fn installation_result_unknown(app: &AppHandle, id: &str, error: &str) {
    if !app.state::<AppExit>().record_unknown_install(id) {
        return;
    }
    eprintln!("The Inkpoint installer did not report a result: {error}");
    let handle = app.clone();
    let transaction = id.to_owned();
    app.dialog()
        .message("Inkpoint could not confirm whether the update completed. Your verified drafts are kept on disk and editing remains locked. You can quit Inkpoint safely.")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Quit Inkpoint".into(), "Keep Open".into()))
        .show(move |quit| {
            if quit
                && handle.state::<AppExit>().state.lock().is_ok_and(|mut state| {
                    state.admit_unknown_install_exit(Some(&transaction))
                })
            {
                handle.exit(0);
            }
        });
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::app_updater::{supervise_install, InstallOutcome};

    fn prepared() -> AppExit {
        let exit = AppExit::default();
        exit.state.lock().unwrap().transaction = Some(Transaction {
            id: "update".into(),
            owner: Some("main".into()),
            windows: vec!["main".into(), "editor-other".into()],
            pending: HashMap::new(),
            failed: false,
            stage: TransactionStage::Prepared,
        });
        exit
    }

    #[test]
    fn a_reload_before_install_cancels_prepare_and_prevents_admission() {
        let exit = prepared();
        let invalidated = exit.state.lock().unwrap().window_changed("editor-other");
        assert_eq!(invalidated.as_deref(), Some("update"));
        assert!(exit.begin_install("update", "main").is_err());
        assert!(exit
            .state
            .lock()
            .unwrap()
            .take_for_thaw("update", false)
            .is_some());
        assert_eq!(*exit.install_barrier.borrow(), EditorStart::Allowed);
    }

    #[test]
    fn reloading_either_window_cannot_thaw_an_admitted_install() {
        let exit = prepared();
        exit.begin_install("update", "main").unwrap();
        for label in ["editor-other", "main"] {
            let mut state = exit.state.lock().unwrap();
            assert!(state.window_changed(label).is_none());
            assert!(state.take_for_thaw("update", false).is_none());
        }
        assert_eq!(*exit.install_barrier.borrow(), EditorStart::Installing);
        exit.complete_install_for_restart("update").unwrap();
        assert!(exit.admitted());
        assert_eq!(*exit.install_barrier.borrow(), EditorStart::Installing);
        assert!(exit
            .state
            .lock()
            .unwrap()
            .take_for_thaw("update", true)
            .is_none());
    }

    #[test]
    fn a_reported_install_failure_can_release_the_barrier_after_reload() {
        let exit = prepared();
        exit.begin_install("update", "main").unwrap();
        assert!(exit
            .state
            .lock()
            .unwrap()
            .window_changed("editor-other")
            .is_none());
        tauri::async_runtime::block_on(async {
            let result =
                tokio::time::timeout(Duration::from_millis(5), exit.wait_for_editor_start()).await;
            assert!(result.is_err());
            let mut released = false;
            exit.release("update", true, |tx| {
                assert_eq!(tx.windows, ["main", "editor-other"]);
                released = true;
            });
            assert!(released);
            exit.wait_for_editor_start().await.unwrap();
            assert!(!exit.admitted());
        });
    }

    pub(crate) fn simulate_unknown_install_and_quit() {
        let exit = std::sync::Arc::new(prepared());
        exit.begin_install("update", "main").unwrap();
        tauri::async_runtime::block_on(async {
            let (crash, crash_signal) = std::sync::mpsc::channel();
            let (settled, result) = tokio::sync::oneshot::channel();
            let supervisor_exit = exit.clone();
            let ipc = supervise_install(
                move || -> Result<(), ()> {
                    crash_signal.recv().unwrap();
                    panic!("simulated updater worker panic");
                },
                move |outcome| {
                    assert!(matches!(outcome, InstallOutcome::Unknown(_)));
                    assert!(supervisor_exit.record_unknown_install("update"));
                    settled.send(()).unwrap();
                },
            );
            {
                let mut state = exit.state.lock().unwrap();
                assert_eq!(state.request_quit(), QuitDisposition::Wait);
                assert!(state.window_changed("main").is_none());
                assert!(state.window_changed("editor-other").is_none());
            }
            let startup = tokio::spawn({
                let exit = exit.clone();
                async move { exit.wait_for_editor_start().await }
            });
            drop(ipc);
            crash.send(()).unwrap();
            tokio::time::timeout(Duration::from_secs(1), result)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(startup.await.unwrap(), Err(INSTALL_RESULT_UNKNOWN.into()));
            assert_eq!(
                exit.wait_for_editor_start().await,
                Err(INSTALL_RESULT_UNKNOWN.into())
            );
        });
        assert!(exit.active());
        assert!(exit.begin_install("update", "main").is_err());
        assert!(exit.complete_install_for_restart("update").is_err());
        let mut state = exit.state.lock().unwrap();
        assert!(state.take_for_thaw("update", false).is_none());
        assert!(state.take_for_thaw("update", true).is_none());
        assert!(!state.admit_unknown_install_exit(Some("older-update")));
        assert_eq!(state.request_quit(), QuitDisposition::Exit);
        assert!(state.admitted);
        assert_eq!(
            *exit.install_barrier.borrow(),
            EditorStart::InstallResultUnknown
        );
    }

    #[test]
    fn delayed_installer_outcomes_cannot_release_or_finish_a_later_transaction() {
        let exit = prepared();
        exit.begin_install("update", "main").unwrap();
        let mut next = None;
        exit.release("update", true, |tx| next = Some(tx));
        let mut next = next.unwrap();
        next.id = "next-update".into();
        next.stage = TransactionStage::Prepared;
        exit.state.lock().unwrap().transaction = Some(next);
        exit.begin_install("next-update", "main").unwrap();

        assert!(!exit.record_unknown_install("update"));
        assert!(exit.complete_install_for_restart("update").is_err());
        exit.release("update", true, |_| {
            panic!("a stale failure released the current transaction")
        });
        assert!(!exit.admitted());
        assert_eq!(*exit.install_barrier.borrow(), EditorStart::Installing);
        exit.complete_install_for_restart("next-update").unwrap();
        assert!(exit.admitted());
    }
}
