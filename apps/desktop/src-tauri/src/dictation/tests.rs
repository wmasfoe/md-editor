//! Native-layer tests for the macOS dictation state machine.
//!
//! These tests never touch the microphone, never prompt for permission and
//! never run real speech recognition: they drive a mock [`Backend`] that
//! replays synthetic events, so the permission/terminal/cancel/race behavior is
//! verifiable on any machine (including non-macOS CI).

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::{Duration, Instant};

#[path = "macos_bridge/build_support.rs"]
mod build_support;

use super::service::{
    Backend, DictationService, EventEmitter, EventSink, PrepareCompletion, ResourceProgressSink,
    StartCancelSignal, Timeouts,
};
use super::types::{
    compute_pauses, is_plausible_bcp47_locale, is_valid_session_id, DictationError, DictationEvent,
    DictationStatus, NativeEvent, TranscriptionSegment,
};
use std::sync::mpsc;

/// Lets a test suspend a `start` call in flight to exercise startup races.
struct StartGate {
    entered: Mutex<bool>,
    entered_cv: Condvar,
    release: Mutex<bool>,
    release_cv: Condvar,
}

impl StartGate {
    fn new() -> Self {
        Self {
            entered: Mutex::new(false),
            entered_cv: Condvar::new(),
            release: Mutex::new(false),
            release_cv: Condvar::new(),
        }
    }

    fn enter_and_wait(&self) {
        *self.entered.lock().unwrap() = true;
        self.entered_cv.notify_all();
        let mut released = self.release.lock().unwrap();
        while !*released {
            released = self.release_cv.wait(released).unwrap();
        }
    }

    fn wait_entered(&self) {
        let mut entered = self.entered.lock().unwrap();
        while !*entered {
            entered = self.entered_cv.wait(entered).unwrap();
        }
    }

    fn release(&self) {
        *self.release.lock().unwrap() = true;
        self.release_cv.notify_all();
    }
}

struct MockShared {
    status: Mutex<DictationStatus>,
    /// Status delivered to a `request_access` completion.
    access_status: Mutex<DictationStatus>,
    /// How many times `request_access` was invoked.
    access_calls: AtomicUsize,
    /// Locales observed by `status`/`start`.
    locales: Mutex<Vec<String>>,
    /// Tokens passed to `stop_capture`.
    stopped: Mutex<Vec<u64>>,
    /// Tokens passed to `cancel`.
    cancelled: Mutex<Vec<u64>>,
    /// Emitter of the most recent successful start.
    emitter: Mutex<Option<EventEmitter>>,
    /// Deferred prepare completions (when `defer_access` is set).
    deferred: Mutex<Vec<PrepareCompletion>>,
    defer_access: Mutex<bool>,
    /// Start results to return; `None` means success.
    start_error: Mutex<Option<DictationError>>,
    /// Optional gate that suspends `start` mid-flight.
    start_gate: Mutex<Option<Arc<StartGate>>>,
    /// Optional gate that suspends `cancel` mid-flight.
    cancel_gate: Mutex<Option<Arc<StartGate>>>,
    /// Number of `start` calls that have returned (Ok or Err).
    start_finished: AtomicUsize,
    /// Number of times `backend.start` was entered.
    start_calls: AtomicUsize,
    /// Locales passed to `download_resources`.
    download_calls: Mutex<Vec<String>>,
    /// Request ids passed to `download_resources`.
    download_request_ids: Mutex<Vec<u64>>,
    /// Timeouts passed to `download_resources`.
    download_timeouts: Mutex<Vec<Duration>>,
    /// Optional error returned by `download_resources`.
    download_error: Mutex<Option<DictationError>>,
    /// Progress values emitted by `download_resources`.
    download_progress: Mutex<Vec<Option<f64>>>,
    /// Request ids passed to `cancel_resource_download`.
    cancel_download_ids: Mutex<Vec<u64>>,
}

impl Default for MockShared {
    fn default() -> Self {
        Self {
            status: Mutex::new(DictationStatus::Ready),
            access_status: Mutex::new(DictationStatus::Ready),
            access_calls: AtomicUsize::new(0),
            locales: Mutex::new(Vec::new()),
            stopped: Mutex::new(Vec::new()),
            cancelled: Mutex::new(Vec::new()),
            emitter: Mutex::new(None),
            deferred: Mutex::new(Vec::new()),
            defer_access: Mutex::new(false),
            start_error: Mutex::new(None),
            start_gate: Mutex::new(None),
            cancel_gate: Mutex::new(None),
            start_finished: AtomicUsize::new(0),
            start_calls: AtomicUsize::new(0),
            download_calls: Mutex::new(Vec::new()),
            download_request_ids: Mutex::new(Vec::new()),
            download_timeouts: Mutex::new(Vec::new()),
            download_error: Mutex::new(None),
            download_progress: Mutex::new(Vec::new()),
            cancel_download_ids: Mutex::new(Vec::new()),
        }
    }
}

#[derive(Clone)]
struct MockBackend {
    shared: Arc<MockShared>,
}

impl MockBackend {
    fn new() -> Self {
        Self {
            shared: Arc::new(MockShared::default()),
        }
    }

    fn with_status(status: DictationStatus) -> Self {
        let backend = Self::new();
        *backend.shared.status.lock().unwrap() = status;
        backend
    }

    fn set_status(&self, status: DictationStatus) {
        *self.shared.status.lock().unwrap() = status;
    }

    fn set_access_status(&self, status: DictationStatus) {
        *self.shared.access_status.lock().unwrap() = status;
    }

    fn defer_access(&self) {
        *self.shared.defer_access.lock().unwrap() = true;
    }

    fn take_deferred(&self) -> Vec<PrepareCompletion> {
        let mut deferred = self.shared.deferred.lock().unwrap();
        std::mem::take(&mut *deferred)
    }

    fn resolve_deferred(&self) {
        let pending = self.take_deferred();
        let status = *self.shared.access_status.lock().unwrap();
        for completion in pending {
            completion(status);
        }
    }

    fn set_start_error(&self, error: DictationError) {
        *self.shared.start_error.lock().unwrap() = Some(error);
    }

    fn clear_start_error(&self) {
        *self.shared.start_error.lock().unwrap() = None;
    }

    fn install_start_gate(&self) -> Arc<StartGate> {
        let gate = Arc::new(StartGate::new());
        *self.shared.start_gate.lock().unwrap() = Some(Arc::clone(&gate));
        gate
    }

    fn install_cancel_gate(&self) -> Arc<StartGate> {
        let gate = Arc::new(StartGate::new());
        *self.shared.cancel_gate.lock().unwrap() = Some(Arc::clone(&gate));
        gate
    }

    fn start_calls(&self) -> usize {
        self.shared.start_calls.load(Ordering::SeqCst)
    }

    fn emit(&self, token: u64, event: NativeEvent) {
        let emitter = self.shared.emitter.lock().unwrap().clone();
        if let Some(emitter) = emitter {
            emitter(token, event);
        }
    }

    fn access_calls(&self) -> usize {
        self.shared.access_calls.load(Ordering::SeqCst)
    }

    fn start_finished(&self) -> usize {
        self.shared.start_finished.load(Ordering::SeqCst)
    }

    fn stopped(&self) -> Vec<u64> {
        self.shared.stopped.lock().unwrap().clone()
    }

    fn cancelled(&self) -> Vec<u64> {
        self.shared.cancelled.lock().unwrap().clone()
    }

    fn locales(&self) -> Vec<String> {
        self.shared.locales.lock().unwrap().clone()
    }

    fn set_download_error(&self, error: DictationError) {
        *self.shared.download_error.lock().unwrap() = Some(error);
    }

    fn download_calls(&self) -> Vec<String> {
        self.shared.download_calls.lock().unwrap().clone()
    }

    fn download_progress(&self) -> Vec<Option<f64>> {
        self.shared.download_progress.lock().unwrap().clone()
    }

    fn download_request_ids(&self) -> Vec<u64> {
        self.shared.download_request_ids.lock().unwrap().clone()
    }

    fn download_timeouts(&self) -> Vec<Duration> {
        self.shared.download_timeouts.lock().unwrap().clone()
    }

    fn cancel_download_ids(&self) -> Vec<u64> {
        self.shared.cancel_download_ids.lock().unwrap().clone()
    }
}

impl Backend for MockBackend {
    fn status(&self, locale: &str) -> DictationStatus {
        self.shared
            .locales
            .lock()
            .unwrap()
            .push(format!("status:{locale}"));
        *self.shared.status.lock().unwrap()
    }

    fn request_access(&self, _locale: &str, completion: PrepareCompletion) {
        self.shared.access_calls.fetch_add(1, Ordering::SeqCst);
        if *self.shared.defer_access.lock().unwrap() {
            self.shared.deferred.lock().unwrap().push(completion);
            return;
        }
        completion(*self.shared.access_status.lock().unwrap());
    }

    fn download_resources(
        &self,
        request_id: u64,
        locale: &str,
        timeout: Duration,
        progress: ResourceProgressSink,
    ) -> Result<(), DictationError> {
        self.shared
            .download_request_ids
            .lock()
            .unwrap()
            .push(request_id);
        self.shared.download_timeouts.lock().unwrap().push(timeout);
        self.shared
            .download_calls
            .lock()
            .unwrap()
            .push(locale.to_owned());
        progress(Some(0.4));
        progress(None);
        self.shared
            .download_progress
            .lock()
            .unwrap()
            .push(Some(0.4));
        self.shared.download_progress.lock().unwrap().push(None);
        match *self.shared.download_error.lock().unwrap() {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    fn cancel_resource_download(&self, request_id: u64) -> bool {
        self.shared
            .cancel_download_ids
            .lock()
            .unwrap()
            .push(request_id);
        request_id != 999
    }

    fn start(
        &self,
        token: u64,
        locale: &str,
        _cancel: StartCancelSignal,
        emitter: EventEmitter,
    ) -> Result<(), DictationError> {
        self.shared.start_calls.fetch_add(1, Ordering::SeqCst);
        self.shared
            .locales
            .lock()
            .unwrap()
            .push(format!("start:{locale}"));
        *self.shared.emitter.lock().unwrap() = Some(emitter);
        let _ = token;
        let gate = self.shared.start_gate.lock().unwrap().clone();
        if let Some(gate) = gate {
            gate.enter_and_wait();
        }
        let error = *self.shared.start_error.lock().unwrap();
        self.shared.start_finished.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = error {
            return Err(error);
        }
        Ok(())
    }

    fn stop_capture(&self, token: u64) {
        self.shared.stopped.lock().unwrap().push(token);
    }

    fn cancel(&self, token: u64) {
        let gate = self.shared.cancel_gate.lock().unwrap().clone();
        if let Some(gate) = gate {
            gate.enter_and_wait();
        }
        self.shared.cancelled.lock().unwrap().push(token);
    }
}

fn recorder() -> (EventSink, Arc<Mutex<Vec<DictationEvent>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink_events = Arc::clone(&events);
    let sink: EventSink = Arc::new(move |event| {
        sink_events.lock().unwrap().push(event);
    });
    (sink, events)
}

fn business_events(events: &Arc<Mutex<Vec<DictationEvent>>>) -> Vec<DictationEvent> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|event| !matches!(event, DictationEvent::Stopped { .. }))
        .cloned()
        .collect()
}

fn stopped_session_ids(events: &Arc<Mutex<Vec<DictationEvent>>>) -> Vec<String> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match event {
            DictationEvent::Stopped { session_id } => Some(session_id.clone()),
            _ => None,
        })
        .collect()
}

/// Long timeouts for tests that must not race the safety timers.
fn service(backend: &MockBackend) -> DictationService<MockBackend> {
    DictationService::new(backend.clone(), Timeouts::default())
}

/// Short safety timers for the timeout-specific tests only.
fn fast_timeout_service(backend: &MockBackend) -> DictationService<MockBackend> {
    DictationService::new(
        backend.clone(),
        Timeouts {
            hard: Duration::from_millis(150),
            finalization: Duration::from_millis(120),
            ..Timeouts::default()
        },
    )
}

fn prepare_timeout_service(
    backend: &MockBackend,
    prepare_wait: Duration,
) -> DictationService<MockBackend> {
    DictationService::new(
        backend.clone(),
        Timeouts {
            prepare_wait,
            ..Timeouts::default()
        },
    )
}

fn wait_until(mut predicate: impl FnMut() -> bool, what: &str) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !predicate() {
        if Instant::now() >= deadline {
            panic!("timed out waiting for {what}");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Starts after an abandoned native startup has finished its cleanup barrier.
fn start_session_after_busy_clears(
    service: &DictationService<MockBackend>,
    session_id: &str,
) -> Arc<Mutex<Vec<DictationEvent>>> {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let (sink, events) = recorder();
        let epoch = service.focus_epoch("main");
        match service.start(session_id, "main", "zh-CN", epoch, sink) {
            Ok(()) => return events,
            Err(DictationError::Busy) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("unexpected start error while waiting for cleanup: {error:?}"),
        }
    }
}

/// Starts `session_id` on `main` with a fresh recorder. Tokens are assigned
/// sequentially by the service starting at 1, so the Nth session owns token N.
fn start_session(
    service: &DictationService<MockBackend>,
    session_id: &str,
) -> Arc<Mutex<Vec<DictationEvent>>> {
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    service
        .start(session_id, "main", "zh-CN", epoch, sink)
        .expect("start should succeed");
    events
}

// ---------------------------------------------------------------------------
// Locale / session id validation
// ---------------------------------------------------------------------------

#[test]
fn accepts_supported_bcp47_tags() {
    for locale in ["zh-CN", "en-US", "de-CH", "zh-Hans-CN", "es-419", "en"] {
        assert!(
            is_plausible_bcp47_locale(locale),
            "{locale} should be valid"
        );
    }
}

#[test]
fn rejects_malformed_locale_tags() {
    for locale in [
        "",
        "-",
        "zh--CN",
        "zh CN",
        "toolongprimarytag",
        "中文",
        "en-US\n",
    ] {
        assert!(
            !is_plausible_bcp47_locale(locale),
            "{locale:?} should be rejected"
        );
    }
}

#[test]
fn rejects_invalid_session_ids() {
    assert!(!is_valid_session_id(""));
    assert!(!is_valid_session_id("has\u{1f}control"));
    assert!(is_valid_session_id("a1b2c3d4-0000-4000-8000-000000000000"));
}

#[test]
fn start_rejects_unsupported_locale_without_touching_backend() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let (sink, events) = recorder();
    let error = service
        .start(
            "session-1",
            "main",
            "not a locale",
            service.focus_epoch("main"),
            sink,
        )
        .expect_err("must reject");
    assert_eq!(error, DictationError::Unsupported);
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty());
}

#[test]
fn start_rejects_empty_session_id() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let (sink, _events) = recorder();
    assert_eq!(
        service
            .start("", "main", "zh-CN", service.focus_epoch("main"), sink)
            .unwrap_err(),
        DictationError::Failed
    );
}

// ---------------------------------------------------------------------------
// Prepare / permissions
// ---------------------------------------------------------------------------

#[test]
fn prepare_without_request_reports_status_and_never_prompts() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    let service = service(&backend);
    let seen = Arc::new(Mutex::new(None));
    let seen_clone = Arc::clone(&seen);
    let _ = service.prepare(
        "zh-CN",
        false,
        Box::new(move |status| *seen_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(
        *seen.lock().unwrap(),
        Some(DictationStatus::PermissionRequired)
    );
    assert_eq!(backend.access_calls(), 0, "false must never prompt");
}

#[test]
fn prepare_with_request_coalesces_concurrent_callers_into_one_prompt() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = service(&backend);
    let results = Arc::new(Mutex::new(Vec::new()));
    for _ in 0..3 {
        let results = Arc::clone(&results);
        let _ = service.prepare(
            "en-US",
            true,
            Box::new(move |status| results.lock().unwrap().push(status)),
        );
    }
    assert_eq!(backend.access_calls(), 1, "one sequential prompt only");
    assert!(results.lock().unwrap().is_empty());
    backend.resolve_deferred();
    let collected = results.lock().unwrap().clone();
    assert_eq!(collected.len(), 3);
    assert!(collected
        .iter()
        .all(|status| *status == DictationStatus::Ready));
}

#[test]
fn prepare_with_request_does_not_prompt_when_already_ready() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let seen = Arc::new(Mutex::new(None));
    let seen_clone = Arc::clone(&seen);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *seen_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(*seen.lock().unwrap(), Some(DictationStatus::Ready));
    assert_eq!(backend.access_calls(), 0);
}

#[test]
fn prepare_reports_denial_after_the_user_declines() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.set_access_status(DictationStatus::MicrophoneDenied);
    let service = service(&backend);
    let seen = Arc::new(Mutex::new(None));
    let seen_clone = Arc::clone(&seen);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *seen_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(
        *seen.lock().unwrap(),
        Some(DictationStatus::MicrophoneDenied)
    );
    assert_eq!(backend.access_calls(), 1);

    // A denied microphone makes start refuse without prompting again.
    backend.set_status(DictationStatus::MicrophoneDenied);
    let (sink, _events) = recorder();
    assert_eq!(
        service
            .start("s1", "main", "en-US", service.focus_epoch("main"), sink)
            .unwrap_err(),
        DictationError::MicrophoneDenied
    );
    assert_eq!(backend.access_calls(), 1);
}

#[test]
fn prepare_timeout_releases_coalesced_waiters_and_retry_starts_new_flow() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = prepare_timeout_service(&backend, Duration::from_millis(80));
    let results = Arc::new(Mutex::new(Vec::new()));
    for _ in 0..2 {
        let results = Arc::clone(&results);
        let _ = service.prepare(
            "en-US",
            true,
            Box::new(move |status| results.lock().unwrap().push(status)),
        );
    }
    assert_eq!(backend.access_calls(), 1, "coalesced into one prompt");
    assert!(results.lock().unwrap().is_empty());

    wait_until(
        || results.lock().unwrap().len() == 2,
        "prepare timeout completes waiters",
    );
    assert_eq!(
        *results.lock().unwrap(),
        vec![DictationStatus::Unavailable, DictationStatus::Unavailable]
    );
    assert_eq!(
        backend.access_calls(),
        1,
        "timeout itself must not trigger another prompt"
    );

    // Explicit retry after the bounded timeout starts one fresh native request.
    let retry = Arc::new(Mutex::new(None));
    let retry_clone = Arc::clone(&retry);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *retry_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(backend.access_calls(), 2, "retry starts a new flow");
    assert!(retry.lock().unwrap().is_none());

    let deferred = backend.take_deferred();
    assert_eq!(deferred.len(), 2, "old + retry completions");
    let mut deferred = deferred.into_iter();
    let old_callback = deferred.next().unwrap();
    let new_callback = deferred.next().unwrap();
    old_callback(DictationStatus::Ready);
    assert!(
        retry.lock().unwrap().is_none(),
        "late callback from the expired flow must not take or wake the retry"
    );
    assert_eq!(
        backend.access_calls(),
        2,
        "late callback must not trigger another prompt"
    );

    new_callback(DictationStatus::Ready);
    assert_eq!(*retry.lock().unwrap(), Some(DictationStatus::Ready));
    assert_eq!(
        results.lock().unwrap().len(),
        2,
        "retry must not resurrect old waiters"
    );
}

#[test]
fn prepare_timeout_ignores_late_callback_before_retry() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = prepare_timeout_service(&backend, Duration::from_millis(60));
    let results = Arc::new(Mutex::new(Vec::new()));
    let results_clone = Arc::clone(&results);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| results_clone.lock().unwrap().push(status)),
    );
    wait_until(
        || results.lock().unwrap().len() == 1,
        "prepare timeout completes waiter",
    );
    assert_eq!(*results.lock().unwrap(), vec![DictationStatus::Unavailable]);
    let deferred = backend.take_deferred();
    assert_eq!(deferred.len(), 1);
    deferred.into_iter().next().unwrap()(DictationStatus::Ready);
    assert_eq!(
        *results.lock().unwrap(),
        vec![DictationStatus::Unavailable],
        "late callback after timeout must not wake or replace the expired batch"
    );
    assert_eq!(backend.access_calls(), 1);

    // Retrying after the late stale callback still works.
    let retry = Arc::new(Mutex::new(None));
    let retry_clone = Arc::clone(&retry);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *retry_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(backend.access_calls(), 2);
    backend.resolve_deferred();
    assert_eq!(*retry.lock().unwrap(), Some(DictationStatus::Ready));
}

#[test]
fn shutdown_releases_prepare_waiters_and_allows_retry() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = prepare_timeout_service(&backend, Duration::from_secs(60));
    let results = Arc::new(Mutex::new(Vec::new()));
    let results_clone = Arc::clone(&results);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| results_clone.lock().unwrap().push(status)),
    );
    assert_eq!(backend.access_calls(), 1);
    service.shutdown();
    wait_until(
        || results.lock().unwrap().len() == 1,
        "shutdown releases prepare waiters",
    );
    assert_eq!(*results.lock().unwrap(), vec![DictationStatus::Unavailable]);
    let old_callback = backend.take_deferred().into_iter().next().unwrap();
    old_callback(DictationStatus::Ready);
    assert_eq!(
        *results.lock().unwrap(),
        vec![DictationStatus::Unavailable],
        "late callback after shutdown must be ignored"
    );
    assert_eq!(backend.access_calls(), 1);

    let retry = Arc::new(Mutex::new(None));
    let retry_clone = Arc::clone(&retry);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *retry_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(backend.access_calls(), 2, "retry after shutdown is allowed");
    backend.resolve_deferred();
    assert_eq!(*retry.lock().unwrap(), Some(DictationStatus::Ready));
}

#[test]
fn expire_prepare_flow_is_bounded_idempotent_and_retryable() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = prepare_timeout_service(&backend, Duration::from_secs(60));
    let results = Arc::new(Mutex::new(Vec::new()));
    let results_clone = Arc::clone(&results);
    let flow_id = service
        .prepare(
            "en-US",
            true,
            Box::new(move |status| results_clone.lock().unwrap().push(status)),
        )
        .expect("flow must be created");
    assert!(service.expire_prepare_flow(flow_id));
    assert_eq!(*results.lock().unwrap(), vec![DictationStatus::Unavailable]);
    assert!(
        !service.expire_prepare_flow(flow_id),
        "expiring an already released flow is a no-op"
    );
    let old_callback = backend.take_deferred().into_iter().next().unwrap();
    old_callback(DictationStatus::Ready);
    assert_eq!(*results.lock().unwrap(), vec![DictationStatus::Unavailable]);

    let retry = Arc::new(Mutex::new(None));
    let retry_clone = Arc::clone(&retry);
    let _ = service.prepare(
        "en-US",
        true,
        Box::new(move |status| *retry_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(backend.access_calls(), 2);
    backend.resolve_deferred();
    assert_eq!(*retry.lock().unwrap(), Some(DictationStatus::Ready));
}

#[test]
fn late_guard_expiry_for_old_flow_does_not_clear_new_active_prepare() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    backend.defer_access();
    let service = prepare_timeout_service(&backend, Duration::from_millis(250));

    let old_results = Arc::new(Mutex::new(Vec::new()));
    let old_results_clone = Arc::clone(&old_results);
    let old_flow_id = service
        .prepare(
            "en-US",
            true,
            Box::new(move |status| old_results_clone.lock().unwrap().push(status)),
        )
        .expect("old flow id");
    wait_until(
        || old_results.lock().unwrap().len() == 1,
        "old prepare flow times out",
    );
    assert_eq!(
        *old_results.lock().unwrap(),
        vec![DictationStatus::Unavailable]
    );

    let new_results = Arc::new(Mutex::new(Vec::new()));
    let new_results_clone = Arc::clone(&new_results);
    let new_flow_id = service
        .prepare(
            "en-US",
            true,
            Box::new(move |status| new_results_clone.lock().unwrap().push(status)),
        )
        .expect("new flow id");
    assert_ne!(old_flow_id, new_flow_id);
    assert_eq!(backend.access_calls(), 2);
    assert!(new_results.lock().unwrap().is_empty());

    // The old command's answer guard finally expires late: it must be bound to
    // the old flow id and must not clear or wake the new active flow.
    assert!(!service.expire_prepare_flow(old_flow_id));
    assert!(
        new_results.lock().unwrap().is_empty(),
        "old guard expiry must not release the new flow's waiters"
    );
    assert_eq!(backend.access_calls(), 2);

    let deferred = backend.take_deferred();
    assert_eq!(deferred.len(), 2, "old + new native completions");
    let mut deferred = deferred.into_iter();
    let old_callback = deferred.next().unwrap();
    let new_callback = deferred.next().unwrap();
    old_callback(DictationStatus::Unavailable);
    assert!(new_results.lock().unwrap().is_empty());
    new_callback(DictationStatus::Ready);
    assert_eq!(
        *new_results.lock().unwrap(),
        vec![DictationStatus::Ready],
        "new active authorization still completes normally"
    );
    assert_eq!(
        *old_results.lock().unwrap(),
        vec![DictationStatus::Unavailable],
        "old waiters are not disturbed by the new flow"
    );
}

#[test]
fn prepare_rejects_invalid_locale_without_prompting() {
    let backend = MockBackend::with_status(DictationStatus::PermissionRequired);
    let service = service(&backend);
    let seen = Arc::new(Mutex::new(None));
    let seen_clone = Arc::clone(&seen);
    let _ = service.prepare(
        "",
        true,
        Box::new(move |status| *seen_clone.lock().unwrap() = Some(status)),
    );
    assert_eq!(*seen.lock().unwrap(), Some(DictationStatus::Unsupported));
    assert_eq!(backend.access_calls(), 0);
}

#[test]
fn start_never_requests_permission() {
    let backend = MockBackend::with_status(DictationStatus::SpeechDenied);
    let service = service(&backend);
    let (sink, _events) = recorder();
    let error = service
        .start("s1", "main", "en-US", service.focus_epoch("main"), sink)
        .unwrap_err();
    assert_eq!(error, DictationError::SpeechDenied);
    assert_eq!(backend.access_calls(), 0, "start must not prompt");
}

// ---------------------------------------------------------------------------
// Session lifecycle
// ---------------------------------------------------------------------------

#[test]
fn successful_start_emits_listening_then_partial_then_final() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    assert_eq!(events.lock().unwrap().len(), 1);
    assert_eq!(events.lock().unwrap()[0], DictationEvent::Listening);

    backend.emit(1, NativeEvent::Level(0.42));
    backend.emit(1, NativeEvent::Partial("你好".to_string()));
    backend.emit(
        1,
        NativeEvent::Final {
            text: "你好世界".to_string(),
            segments: vec![],
        },
    );

    let raw_events = events.clone();
    let events = business_events(&raw_events);
    assert_eq!(events[1], DictationEvent::Level { level: 0.42 });
    assert_eq!(
        events[2],
        DictationEvent::Partial {
            text: "你好".to_string()
        }
    );
    assert_eq!(
        events[3],
        DictationEvent::Final {
            text: "你好世界".to_string(),
            pauses: None
        }
    );
    assert_eq!(events.len(), 4, "exactly one terminal event");
    assert_eq!(stopped_session_ids(&raw_events), vec!["s1"]);
    assert_eq!(backend.cancelled().len(), 1, "native cleanup after final");
}

#[test]
fn level_is_clamped_and_ignored_when_not_running() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    backend.emit(1, NativeEvent::Level(-3.0));
    backend.emit(1, NativeEvent::Level(9.0));
    backend.emit(1, NativeEvent::Level(f64::NAN));
    let levels: Vec<f64> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match event {
            DictationEvent::Level { level } => Some(*level),
            _ => None,
        })
        .collect();
    assert_eq!(levels, vec![0.0, 1.0]);
}

#[test]
fn empty_final_is_reported_as_no_speech_not_final() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    backend.emit(
        1,
        NativeEvent::Final {
            text: "   ".to_string(),
            segments: vec![],
        },
    );
    let business = business_events(&events);
    assert!(matches!(
        business.last(),
        Some(DictationEvent::Error { code: "noSpeech" })
    ));
    assert!(!business
        .iter()
        .any(|event| matches!(event, DictationEvent::Final { .. })));
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn second_start_while_active_is_busy() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _events = start_session(&service, "s1");
    let (sink, _other) = recorder();
    assert_eq!(
        service
            .start("s2", "main", "en-US", service.focus_epoch("main"), sink)
            .unwrap_err(),
        DictationError::Busy
    );
}

#[test]
fn stop_then_final_finishes_session_and_repeated_stop_is_noop() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    assert!(
        service.stop("s1", "main", false).unwrap(),
        "first stop is confirmed once native stop_capture returns"
    );
    assert_eq!(backend.stopped(), vec![1], "capture stopped immediately");
    assert!(
        service.stop("s1", "main", false).unwrap(),
        "idempotent stop reports the already-confirmed session"
    );
    assert_eq!(backend.stopped(), vec![1], "second stop must not re-stop");
    backend.emit(
        1,
        NativeEvent::Final {
            text: "done".to_string(),
            segments: vec![],
        },
    );
    assert!(matches!(
        events.lock().unwrap().last(),
        Some(DictationEvent::Final { .. })
    ));
    // Stale stop after completion is idempotent and never touches a new session.
    assert!(service.stop("s1", "main", false).unwrap());
    assert_eq!(backend.stopped(), vec![1]);
}

#[test]
fn cancel_discards_results_and_emits_single_cancelled_error() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    service.stop("s1", "main", true).unwrap();
    assert_eq!(backend.cancelled(), vec![1]);
    assert!(
        backend.stopped().is_empty(),
        "cancel must not wait for final"
    );

    backend.emit(1, NativeEvent::Partial("late".to_string()));
    backend.emit(
        1,
        NativeEvent::Final {
            text: "late".to_string(),
            segments: vec![],
        },
    );
    let events = events.lock().unwrap().clone();
    assert_eq!(events.len(), 3);
    assert_eq!(events[1], DictationEvent::Error { code: "cancelled" });
    assert_eq!(
        events[2],
        DictationEvent::Stopped {
            session_id: "s1".to_string()
        }
    );
}

#[test]
fn confirm_stopped_query_returns_only_confirmed_session_ids() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let first = start_session(&service, "s1");
    assert!(service
        .confirm_stopped(&["s1".to_string(), "missing".to_string()])
        .is_empty());
    assert!(service.stop("s1", "main", true).unwrap());
    assert_eq!(
        service.confirm_stopped(&["missing".to_string(), "s1".to_string()]),
        vec!["s1".to_string()]
    );

    let second = start_session(&service, "s2");
    assert!(service.stop("s2", "main", false).unwrap());
    assert_eq!(
        service.confirm_stopped(&[
            "s1".to_string(),
            "s2".to_string(),
            "missing".to_string(),
            "s1".to_string()
        ]),
        vec!["s1".to_string(), "s2".to_string()]
    );
    assert_eq!(stopped_session_ids(&first), vec!["s1"]);
    assert_eq!(stopped_session_ids(&second), vec!["s2"]);
}

#[test]
fn concurrent_cancel_stop_emits_single_stopped_after_cleanup_returns() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    let cancel_gate = backend.install_cancel_gate();
    let stop_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(stop_service.stop("s1", "main", true)).unwrap();
    });
    cancel_gate.wait_entered();
    assert!(
        !service.stop("s1", "main", true).unwrap(),
        "concurrent retry cannot claim cleanup while native cancel is blocked"
    );
    assert!(stopped_session_ids(&events).is_empty());

    cancel_gate.release();
    assert!(rx.recv_timeout(Duration::from_secs(2)).unwrap().unwrap());
    join.join().expect("stop thread must not panic");
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "single stopped notification after concurrent cancel cleanup",
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert_eq!(
        business_events(&events),
        vec![
            DictationEvent::Listening,
            DictationEvent::Error { code: "cancelled" }
        ]
    );

    assert!(service.stop("s1", "main", true).unwrap());
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn stop_for_unknown_session_is_idempotent() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _events = start_session(&service, "s1");
    assert!(
        !service.stop("other-session", "main", true).unwrap(),
        "never-seen session ids cannot report native stop confirmation"
    );
    assert!(backend.cancelled().is_empty());
    assert!(backend.stopped().is_empty());
}

#[test]
fn stop_from_a_different_window_is_rejected() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _events = start_session(&service, "s1");
    assert_eq!(
        service.stop("s1", "settings", false).unwrap_err(),
        DictationError::Failed
    );
    assert!(backend.stopped().is_empty());
}

#[test]
fn late_callbacks_from_a_previous_session_do_not_affect_the_new_one() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _first = start_session(&service, "s1");
    service.stop("s1", "main", true).unwrap();

    let second_events = {
        let (sink, events) = recorder();
        service
            .start("s2", "main", "en-US", service.focus_epoch("main"), sink)
            .unwrap();
        events
    };
    // Old token (1) events must be dropped; the new session owns token 2.
    backend.emit(1, NativeEvent::Partial("stale".to_string()));
    backend.emit(
        1,
        NativeEvent::Final {
            text: "stale".to_string(),
            segments: vec![],
        },
    );
    assert_eq!(second_events.lock().unwrap().len(), 1);
    assert_eq!(second_events.lock().unwrap()[0], DictationEvent::Listening);

    backend.emit(2, NativeEvent::Partial("fresh".to_string()));
    let events = second_events.lock().unwrap().clone();
    assert_eq!(
        events[1],
        DictationEvent::Partial {
            text: "fresh".to_string()
        }
    );
}

#[test]
fn cancel_for_source_only_affects_the_owning_window() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    service.cancel_for_source("settings");
    assert!(backend.cancelled().is_empty());
    assert_eq!(events.lock().unwrap().len(), 1);

    service.cancel_for_source("main");
    assert_eq!(backend.cancelled(), vec![1]);
    let business = business_events(&events);
    assert_eq!(
        business.last(),
        Some(&DictationEvent::Error { code: "cancelled" })
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn start_failure_reports_error_and_releases_state() {
    let backend = MockBackend::new();
    backend.set_start_error(DictationError::MicrophoneDenied);
    let service = service(&backend);
    let (sink, events) = recorder();
    let error = service
        .start("s1", "main", "en-US", service.focus_epoch("main"), sink)
        .unwrap_err();
    assert_eq!(error, DictationError::MicrophoneDenied);
    assert_eq!(
        *events.lock().unwrap(),
        vec![DictationEvent::Stopped {
            session_id: "s1".to_string()
        }],
        "failed native startup still confirms no capture remains"
    );

    backend.set_start_error(DictationError::Failed);
    let (sink, _events) = recorder();
    // The state machine must not be stuck in "busy" after a failed start.
    let error = service
        .start("s2", "main", "en-US", service.focus_epoch("main"), sink)
        .unwrap_err();
    assert_eq!(error, DictationError::Failed);
    assert!(
        backend.cancelled().is_empty(),
        "backend owns its own cleanup"
    );
}

#[test]
fn shutdown_releases_active_session_without_events() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    service.shutdown();
    assert_eq!(backend.cancelled(), vec![1]);
    assert_eq!(business_events(&events), vec![DictationEvent::Listening]);
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    backend.emit(
        1,
        NativeEvent::Final {
            text: "ignored".to_string(),
            segments: vec![],
        },
    );
    assert_eq!(business_events(&events), vec![DictationEvent::Listening]);
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn hard_timeout_cancels_and_reports_timeout() {
    let backend = MockBackend::new();
    let service = fast_timeout_service(&backend);
    let events = start_session(&service, "s1");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        if events.lock().unwrap().len() >= 3 || std::time::Instant::now() > deadline {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let business = business_events(&events);
    assert!(
        matches!(
            business.last(),
            Some(DictationEvent::Error { code: "timeout" })
        ),
        "unexpected events: {:?}",
        events.lock().unwrap()
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert_eq!(backend.cancelled(), vec![1], "hard timeout releases native");
}

#[test]
fn finalization_timeout_fires_when_final_never_arrives() {
    let backend = MockBackend::new();
    let service = fast_timeout_service(&backend);
    let events = start_session(&service, "s1");
    service.stop("s1", "main", false).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let done = events
            .lock()
            .unwrap()
            .iter()
            .any(|event| matches!(event, DictationEvent::Error { code: "timeout" }));
        if done || std::time::Instant::now() > deadline {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let business = business_events(&events);
    assert!(
        matches!(
            business.last(),
            Some(DictationEvent::Error { code: "timeout" })
        ),
        "unexpected events: {:?}",
        events.lock().unwrap()
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert_eq!(backend.cancelled(), vec![1]);
}

#[test]
fn final_arriving_before_stop_returns_does_not_duplicate_terminal() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    backend.emit(
        1,
        NativeEvent::Final {
            text: "done".to_string(),
            segments: vec![],
        },
    );
    // The user releases the key after recognition already finished.
    service.stop("s1", "main", false).unwrap();
    service.stop("s1", "main", true).unwrap();
    let events = events.lock().unwrap().clone();
    let terminals = events
        .iter()
        .filter(|event| {
            matches!(
                event,
                DictationEvent::Final { .. } | DictationEvent::Error { .. }
            )
        })
        .count();
    assert_eq!(terminals, 1, "exactly one terminal event: {events:?}");
}

#[test]
fn events_are_delivered_only_to_the_owning_channel() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let first = start_session(&service, "s1");
    backend.emit(1, NativeEvent::Partial("a".to_string()));
    service.stop("s1", "main", true).unwrap();

    let (sink, second) = recorder();
    service
        .start("s2", "main", "en-US", service.focus_epoch("main"), sink)
        .unwrap();
    backend.emit(2, NativeEvent::Partial("b".to_string()));

    assert_eq!(
        business_events(&first).len(),
        3,
        "first channel only saw its own business events"
    );
    assert_eq!(stopped_session_ids(&first), vec!["s1"]);
    assert_eq!(second.lock().unwrap().len(), 2);
}

#[test]
fn locales_reach_the_backend_verbatim() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _events = start_session(&service, "s1");
    assert_eq!(
        backend.locales(),
        vec!["status:zh-CN".to_string(), "start:zh-CN".to_string()],
        "start checks capability and then forwards the requested locale"
    );
}

// ---------------------------------------------------------------------------
// Pause computation
// ---------------------------------------------------------------------------

fn segment(offset: usize, timestamp: f64, duration: f64) -> TranscriptionSegment {
    TranscriptionSegment {
        utf16_offset: offset,
        timestamp,
        duration,
    }
}

#[test]
fn computes_pauses_only_for_gaps_of_at_least_350ms() {
    let text = "你好世界，今天很好";
    let segments = vec![
        segment(0, 0.0, 0.4),
        segment(2, 0.6, 0.2), // gap 0.2s -> ignored
        segment(5, 1.2, 0.3), // gap 0.4s -> 400 ms
        segment(8, 1.5, 0.3), // gap 0.0s -> ignored
    ];
    let pauses = compute_pauses(text, &segments);
    assert_eq!(pauses.len(), 1);
    assert_eq!(pauses[0].offset, 5);
    assert_eq!(pauses[0].ms, 400);
}

#[test]
fn ignores_pauses_whose_offset_cannot_be_mapped() {
    let text = "abc";
    let segments = vec![
        segment(0, 0.0, 0.2),
        segment(99, 1.0, 0.2), // offset beyond the transcript
        segment(0, 2.0, 0.2),  // offset not increasing
    ];
    assert!(compute_pauses(text, &segments).is_empty());
}

#[test]
fn ignores_malformed_segment_timings() {
    let text = "abcdef";
    let segments = vec![
        segment(0, f64::NAN, 0.2),
        segment(1, 0.0, -1.0),
        segment(2, f64::INFINITY, 0.2),
    ];
    assert!(compute_pauses(text, &segments).is_empty());
}

#[test]
fn final_event_carries_pauses_from_native_segments() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    backend.emit(
        1,
        NativeEvent::Final {
            text: "第一句。第二句".to_string(),
            segments: vec![segment(0, 0.0, 0.5), segment(4, 1.2, 0.4)],
        },
    );
    let business = business_events(&events);
    match business.last().unwrap() {
        DictationEvent::Final { pauses, .. } => {
            let pauses = pauses.as_ref().expect("pauses should be present");
            assert_eq!(pauses.len(), 1);
            assert_eq!(pauses[0].offset, 4);
            assert_eq!(pauses[0].ms, 700);
        }
        other => panic!("expected final, got {other:?}"),
    }
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

// ---------------------------------------------------------------------------
// Focus / startup races
// ---------------------------------------------------------------------------

#[test]
fn start_is_rejected_when_focus_was_lost_after_the_command_checked_it() {
    let backend = MockBackend::new();
    let service = service(&backend);
    // The command captured the epoch, then the window lost focus before the
    // blocking start task registered the session.
    let stale_epoch = service.focus_epoch("main");
    service.cancel_for_source("main");
    let (sink, events) = recorder();
    let error = service
        .start("s1", "main", "zh-CN", stale_epoch, sink)
        .unwrap_err();
    assert_eq!(error, DictationError::Cancelled);
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty(), "capture never started");
    assert!(
        backend
            .locales()
            .iter()
            .all(|entry| !entry.starts_with("start:")),
        "native capture must not be started after blur"
    );
}

#[test]
fn focus_loss_during_native_startup_cancels_the_session() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    service.cancel_for_source("main");
    // The caller rejects promptly while the native startup is still blocked.
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("start caller must be notified of focus-loss abort");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Cancelled);
    assert!(
        events.lock().unwrap().is_empty(),
        "no listening event when cancelled during startup"
    );
    assert_eq!(
        backend.cancelled().len(),
        0,
        "native cleanup waits for the safe point after startup returns"
    );

    gate.release();
    wait_until(|| backend.cancelled() == vec![1], "late startup cleanup");
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "stopped notification after late startup cleanup",
    );
    assert!(backend.stopped().is_empty());
    assert!(business_events(&events).is_empty());
}

#[test]
fn stop_during_startup_is_unconfirmed_until_pending_stop_completes() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    assert!(
        !service.stop("s1", "main", false).unwrap(),
        "pending startup stop is not yet confirmed"
    );
    assert!(
        !service.stop("s1", "main", false).unwrap(),
        "duplicate pending stop still must not report confirmation"
    );
    gate.release();
    rx.recv_timeout(Duration::from_secs(2))
        .expect("start finishes after pending stop")
        .expect("pending stop is applied before start returns");
    join.join().expect("start thread must not panic");
    assert!(
        service.stop("s1", "main", false).unwrap(),
        "pending stop_capture completion confirms the session"
    );
    assert_eq!(backend.stopped(), vec![1], "stop is not re-issued");
    assert_eq!(
        *events.lock().unwrap(),
        vec![
            DictationEvent::Listening,
            DictationEvent::Stopped {
                session_id: "s1".to_string()
            }
        ]
    );
    assert!(service.stop("s1", "main", false).unwrap());
    assert_eq!(backend.stopped(), vec![1]);
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn cancel_during_startup_releases_resources_and_allows_next_session() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    // Dictation activated and deactivated before native startup finished.
    assert!(
        !service.stop("s1", "main", true).unwrap(),
        "startup cancellation cannot claim native cleanup before it runs"
    );
    // The start caller is released immediately instead of hanging on the
    // blocked native call.
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("stop(cancel=true) must release the blocked start caller");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Cancelled);
    assert_eq!(
        backend.cancelled().len(),
        0,
        "native cleanup waits for the blocked startup to return at its safe point"
    );
    assert!(events.lock().unwrap().is_empty());

    gate.release();
    wait_until(|| backend.cancelled() == vec![1], "late startup cleanup");
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "late cancel stopped notification",
    );
    assert!(business_events(&events).is_empty());
    assert!(
        service.stop("s1", "main", true).unwrap(),
        "late native cleanup completion is observable by idempotent stop"
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);

    let second = start_session_after_busy_clears(&service, "s2");
    assert_eq!(second.lock().unwrap()[0], DictationEvent::Listening);
    backend.emit(
        2,
        NativeEvent::Final {
            text: "ok".to_string(),
            segments: vec![],
        },
    );
    assert!(matches!(
        business_events(&second).last(),
        Some(DictationEvent::Final { .. })
    ));
    assert_eq!(stopped_session_ids(&second), vec!["s2"]);
}

#[test]
fn blocked_native_start_times_out_and_cleans_late_success() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = fast_timeout_service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("blocked native start must reject on hard timeout");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Timeout);
    assert!(
        events.lock().unwrap().is_empty(),
        "no event before startup succeeds; start rejection is the single terminal"
    );
    assert!(
        backend.cancelled().is_empty(),
        "native cleanup waits for the blocked startup to return at a safe point"
    );
    assert!(backend.stopped().is_empty());

    // Hardware exclusivity: while the abandoned native startup is still in
    // flight, a new start must not run a second native startup concurrently.
    let (second_sink, second_events) = recorder();
    let error = service
        .start(
            "s2",
            "main",
            "zh-CN",
            service.focus_epoch("main"),
            second_sink,
        )
        .unwrap_err();
    assert_eq!(error, DictationError::Busy);
    assert!(second_events.lock().unwrap().is_empty());

    // The old startup eventually returns success: it must be cancelled
    // immediately at the safe point, never emit listening, and never affect a
    // later session.
    gate.release();
    wait_until(
        || backend.cancelled() == vec![1],
        "late native start success cleanup",
    );
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "late timed out startup stopped notification",
    );
    assert!(business_events(&events).is_empty());
    backend.emit(1, NativeEvent::Partial("stale".to_string()));
    backend.emit(
        1,
        NativeEvent::Final {
            text: "stale".to_string(),
            segments: vec![],
        },
    );
    assert!(business_events(&events).is_empty());

    let fresh = start_session_after_busy_clears(&service, "s3");
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
    backend.emit(2, NativeEvent::Partial("fresh".to_string()));
    assert_eq!(
        *fresh.lock().unwrap(),
        vec![
            DictationEvent::Listening,
            DictationEvent::Partial {
                text: "fresh".to_string()
            }
        ]
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert!(business_events(&events).is_empty());
    assert_eq!(backend.cancelled(), vec![1], "late success cleaned once");
}

#[test]
fn cancel_during_blocked_native_start_rejects_once_and_cleans_late_success() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    service.stop("s1", "main", true).unwrap();
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("cancel must release the blocked start caller");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Cancelled);
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty());

    let (busy_sink, busy_events) = recorder();
    assert_eq!(
        service
            .start(
                "busy",
                "main",
                "zh-CN",
                service.focus_epoch("main"),
                busy_sink
            )
            .unwrap_err(),
        DictationError::Busy
    );
    assert!(busy_events.lock().unwrap().is_empty());

    gate.release();
    wait_until(
        || backend.cancelled() == vec![1],
        "cancelled late native start cleanup",
    );
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "cancelled blocked startup stopped notification",
    );
    assert!(business_events(&events).is_empty());

    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
    backend.emit(2, NativeEvent::Partial("fresh".to_string()));
    assert_eq!(fresh.lock().unwrap().len(), 2);
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert!(business_events(&events).is_empty());
}

#[test]
fn shutdown_during_blocked_native_start_rejects_once_and_cleans_late_success() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    service.shutdown();
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("shutdown must release the blocked start caller");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Cancelled);
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty());

    let (busy_sink, busy_events) = recorder();
    assert_eq!(
        service
            .start(
                "busy",
                "main",
                "zh-CN",
                service.focus_epoch("main"),
                busy_sink
            )
            .unwrap_err(),
        DictationError::Busy
    );
    assert!(busy_events.lock().unwrap().is_empty());

    gate.release();
    wait_until(
        || backend.cancelled() == vec![1],
        "shutdown late native start cleanup",
    );
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "shutdown late cleanup stopped notification",
    );
    assert!(business_events(&events).is_empty());

    // Shutdown is not a permanent lock-out: subsequent explicit start works
    // once the abandoned native startup has been cleaned up.
    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
    backend.emit(
        2,
        NativeEvent::Final {
            text: "ok".to_string(),
            segments: vec![],
        },
    );
    assert!(matches!(
        business_events(&fresh).last(),
        Some(DictationEvent::Final { .. })
    ));
    assert_eq!(stopped_session_ids(&fresh), vec!["s2"]);
}

#[test]
fn blocked_native_start_late_error_clears_busy_without_cancel() {
    let backend = MockBackend::new();
    let gate = backend.install_start_gate();
    let service = fast_timeout_service(&backend);
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("blocked start must reject on hard timeout");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Timeout);
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty());

    backend.set_start_error(DictationError::Failed);
    gate.release();
    wait_until(
        || backend.start_finished() == 1,
        "late native failure returned",
    );
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "late failed startup stopped notification",
    );
    backend.clear_start_error();

    // The abandoned native start failed on its own: no handle exists, so no
    // cancel is required, and the startup barrier must clear so a new session
    // can start with a fresh token.
    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
    assert!(
        backend.cancelled().is_empty(),
        "late native failure must not trigger cancel"
    );
    assert_eq!(backend.start_finished(), 2, "fresh start ran");

    backend.emit(2, NativeEvent::Partial("fresh".to_string()));
    assert_eq!(
        *fresh.lock().unwrap(),
        vec![
            DictationEvent::Listening,
            DictationEvent::Partial {
                text: "fresh".to_string()
            }
        ]
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    assert!(business_events(&events).is_empty());
}

#[test]
fn cancel_before_worker_enters_backend_start_skips_native_start() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let gate = service.install_start_entry_gate();
    let (sink, events) = recorder();
    let epoch = service.focus_epoch("main");
    let start_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let join = std::thread::spawn(move || {
        tx.send(start_service.start("s1", "main", "zh-CN", epoch, sink))
            .unwrap();
    });
    gate.wait_entered();
    // Cancelled while the worker is spawned but paused before backend.start.
    service.stop("s1", "main", true).unwrap();
    let result = rx
        .recv_timeout(Duration::from_secs(2))
        .expect("cancel must release the start caller");
    join.join().expect("start thread must not panic");
    assert_eq!(result.unwrap_err(), DictationError::Cancelled);
    assert_eq!(
        backend.start_calls(),
        0,
        "cancelled startup must not enter backend.start at all"
    );
    assert!(events.lock().unwrap().is_empty());
    assert!(backend.cancelled().is_empty());

    // Releasing the paused worker runs its pre-start check, skips native start
    // and frees the startup barrier so a fresh session can start.
    gate.release();
    wait_until(
        || stopped_session_ids(&events) == vec!["s1"],
        "expired startup stopped notification",
    );
    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(
        backend.start_calls(),
        1,
        "only the fresh session enters start"
    );
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
    backend.emit(2, NativeEvent::Partial("fresh".to_string()));
    assert_eq!(
        *fresh.lock().unwrap(),
        vec![
            DictationEvent::Listening,
            DictationEvent::Partial {
                text: "fresh".to_string()
            }
        ]
    );
    assert!(business_events(&events).is_empty());
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn new_start_does_not_overlap_previous_terminal_cancel() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let _first = start_session(&service, "s1");
    assert_eq!(backend.start_calls(), 1);

    let cancel_gate = backend.install_cancel_gate();
    let stop_service = service.clone();
    let (tx, rx) = mpsc::channel();
    let stop_thread = std::thread::spawn(move || {
        tx.send(stop_service.stop("s1", "main", true)).unwrap();
    });
    cancel_gate.wait_entered();

    // Active session is already taken and the native cancel is still running:
    // a new start must be rejected instead of overlapping hardware cleanup.
    let (sink, events) = recorder();
    let error = service
        .start("s2", "main", "zh-CN", service.focus_epoch("main"), sink)
        .unwrap_err();
    assert_eq!(error, DictationError::Busy);
    assert_eq!(
        backend.start_calls(),
        1,
        "new native start must not enter while old cancel is in flight"
    );
    assert!(events.lock().unwrap().is_empty());

    cancel_gate.release();
    rx.recv_timeout(Duration::from_secs(2))
        .expect("stop must finish")
        .unwrap();
    stop_thread.join().expect("stop thread must not panic");
    wait_until(
        || backend.cancelled() == vec![1],
        "old cancel finishes once",
    );

    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(backend.start_calls(), 2);
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
}

#[test]
fn terminal_callback_cleanup_blocks_new_start_until_cancel_returns() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let first = start_session(&service, "s1");
    let cancel_gate = backend.install_cancel_gate();
    let emit_backend = backend.clone();
    let emit_thread = std::thread::spawn(move || {
        emit_backend.emit(
            1,
            NativeEvent::Final {
                text: "done".to_string(),
                segments: vec![],
            },
        );
    });
    cancel_gate.wait_entered();

    let (sink, events) = recorder();
    let error = service
        .start("s2", "main", "zh-CN", service.focus_epoch("main"), sink)
        .unwrap_err();
    assert_eq!(error, DictationError::Busy);
    assert_eq!(backend.start_calls(), 1);
    assert!(events.lock().unwrap().is_empty());

    cancel_gate.release();
    emit_thread.join().expect("emit thread must not panic");
    wait_until(
        || backend.cancelled() == vec![1],
        "terminal callback cleanup cancel",
    );
    wait_until(
        || stopped_session_ids(&first) == vec!["s1"],
        "final and stopped event delivered after cleanup",
    );
    assert!(matches!(
        business_events(&first).last(),
        Some(DictationEvent::Final { .. })
    ));

    let fresh = start_session_after_busy_clears(&service, "s2");
    assert_eq!(backend.start_calls(), 2);
    assert_eq!(fresh.lock().unwrap()[0], DictationEvent::Listening);
}

#[test]
fn focus_loss_while_capturing_emits_cancelled_and_releases_native() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    service.cancel_for_source("main");
    assert_eq!(backend.cancelled(), vec![1]);
    let business = business_events(&events);
    assert_eq!(
        business.last(),
        Some(&DictationEvent::Error { code: "cancelled" })
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
    // A refocus does not revive the old session; callbacks stay ignored.
    let new_epoch = service.focus_epoch("main");
    let (sink, second) = recorder();
    service
        .start("s2", "main", "zh-CN", new_epoch, sink)
        .unwrap();
    backend.emit(
        1,
        NativeEvent::Final {
            text: "stale".to_string(),
            segments: vec![],
        },
    );
    assert_eq!(second.lock().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------
// Window authorization
// ---------------------------------------------------------------------------

#[test]
fn only_the_focused_main_window_may_drive_dictation() {
    use super::is_authorized_caller_window;
    // `dictation_start` and `dictation_stop` keep the strict foreground editor
    // guard: settings/about windows must never open capture or release it.
    for label in ["main", "settings", "about", "unknown"] {
        for focused in [true, false] {
            assert_eq!(
                is_authorized_caller_window(label, focused),
                label == "main" && focused,
                "unexpected start authorization for label={label} focused={focused}"
            );
        }
    }
}

#[test]
fn dictation_prepare_allows_main_and_settings_but_requires_focus_for_prompts() {
    use super::is_dictation_prepare_allowed;
    // Full matrix: (label, focused, request_access, allowed).
    let cases = [
        ("main", true, true, true),
        ("main", true, false, true),
        ("main", false, false, true),
        ("main", false, true, false),
        ("settings", true, true, true),
        ("settings", true, false, true),
        ("settings", false, false, true),
        ("settings", false, true, false),
        ("about", true, true, false),
        ("about", true, false, false),
        ("about", false, true, false),
        ("about", false, false, false),
        ("unknown", true, true, false),
        ("unknown", true, false, false),
        ("unknown", false, true, false),
        ("unknown", false, false, false),
    ];
    for (label, focused, request_access, expected) in cases {
        assert_eq!(
            is_dictation_prepare_allowed(label, focused, request_access),
            expected,
            "unexpected prepare authorization for label={label} focused={focused} request_access={request_access}"
        );
    }
}

// ---------------------------------------------------------------------------
// Event serialization contract
// ---------------------------------------------------------------------------

#[test]
fn event_payload_matches_the_frontend_contract() {
    let listening = serde_json::to_value(DictationEvent::Listening).unwrap();
    assert_eq!(listening, serde_json::json!({"type": "listening"}));

    let level = serde_json::to_value(DictationEvent::Level { level: 0.5 }).unwrap();
    assert_eq!(level, serde_json::json!({"type": "level", "level": 0.5}));

    let partial = serde_json::to_value(DictationEvent::Partial {
        text: "hi".to_string(),
    })
    .unwrap();
    assert_eq!(
        partial,
        serde_json::json!({"type": "partial", "text": "hi"})
    );

    let final_event = serde_json::to_value(DictationEvent::Final {
        text: "hi".to_string(),
        pauses: None,
    })
    .unwrap();
    assert_eq!(
        final_event,
        serde_json::json!({"type": "final", "text": "hi"})
    );

    let final_with_pauses = serde_json::to_value(DictationEvent::Final {
        text: "hi".to_string(),
        pauses: Some(vec![super::types::DictationPause { offset: 2, ms: 500 }]),
    })
    .unwrap();
    assert_eq!(
        final_with_pauses,
        serde_json::json!({
            "type": "final",
            "text": "hi",
            "pauses": [{"offset": 2, "ms": 500}]
        })
    );

    let error = serde_json::to_value(DictationEvent::Error { code: "noSpeech" }).unwrap();
    assert_eq!(
        error,
        serde_json::json!({"type": "error", "code": "noSpeech"})
    );

    let stopped = serde_json::to_value(DictationEvent::Stopped {
        session_id: "s1".to_string(),
    })
    .unwrap();
    assert_eq!(
        stopped,
        serde_json::json!({"type": "stopped", "sessionId": "s1"})
    );
}

#[test]
fn status_and_error_strings_match_the_fixed_contract() {
    let statuses = [
        (DictationStatus::Ready, "ready"),
        (DictationStatus::PermissionRequired, "permissionRequired"),
        (DictationStatus::MicrophoneDenied, "microphoneDenied"),
        (DictationStatus::SpeechDenied, "speechDenied"),
        (DictationStatus::Unsupported, "unsupported"),
        (DictationStatus::Unavailable, "unavailable"),
    ];
    for (status, expected) in statuses {
        assert_eq!(status.as_str(), expected);
    }
    let errors = [
        (DictationError::PermissionRequired, "permissionRequired"),
        (DictationError::MicrophoneDenied, "microphoneDenied"),
        (DictationError::SpeechDenied, "speechDenied"),
        (DictationError::Unsupported, "unsupported"),
        (DictationError::Unavailable, "unavailable"),
        (DictationError::Busy, "busy"),
        (DictationError::NoSpeech, "noSpeech"),
        (DictationError::Timeout, "timeout"),
        (DictationError::Failed, "failed"),
        (DictationError::Cancelled, "cancelled"),
    ];
    for (error, expected) in errors {
        assert_eq!(error.as_str(), expected);
    }
}

#[test]
fn macos_usage_descriptions_and_audio_input_entitlement_are_declared() {
    let info_plist = include_str!("../../Info.plist");
    assert!(
        info_plist.contains("<key>NSMicrophoneUsageDescription</key>"),
        "microphone usage description must be present"
    );
    assert!(
        info_plist.contains("<key>NSSpeechRecognitionUsageDescription</key>"),
        "speech recognition usage description must be present"
    );
    let entitlements = include_str!("../../entitlements.plist");
    assert!(
        entitlements.contains("<key>com.apple.security.device.audio-input</key>"),
        "hardened runtime audio-input entitlement must be present"
    );
    // The signing configuration itself must never be relaxed to bypass TCC.
    let macos_config = include_str!("../../tauri.macos.conf.json");
    assert!(macos_config.contains("\"entitlements\": \"entitlements.plist\""));
    assert!(!macos_config.contains("\"resources\""));
    assert!(
        macos_config.contains(
            "\"Frameworks/libink_dictation_speech.dylib\": \"binaries/libink_dictation_speech.dylib\""
        ),
        "macOS 26+ Swift dictation dylib must be mapped into Contents/Frameworks"
    );

    // Permission prompts are localized through macOS-only exact file mappings.
    for locale in ["en", "zh-Hans", "zh-Hant", "ja"] {
        let target = format!("Resources/{locale}.lproj/InfoPlist.strings");
        let source = format!("infoplist/{locale}.lproj/InfoPlist.strings");
        assert!(macos_config.contains(&format!("\"{target}\": \"{source}\"")));
    }
    for strings in [
        include_str!("../../infoplist/en.lproj/InfoPlist.strings"),
        include_str!("../../infoplist/zh-Hans.lproj/InfoPlist.strings"),
        include_str!("../../infoplist/zh-Hant.lproj/InfoPlist.strings"),
        include_str!("../../infoplist/ja.lproj/InfoPlist.strings"),
    ] {
        assert!(strings.contains("NSMicrophoneUsageDescription"));
        assert!(strings.contains("NSSpeechRecognitionUsageDescription"));
    }
}

#[test]
fn native_codes_map_to_the_shared_strings() {
    assert_eq!(
        DictationStatus::from_native_code(1),
        DictationStatus::PermissionRequired
    );
    assert_eq!(
        DictationStatus::from_native_code(4),
        DictationStatus::Unsupported
    );
    assert_eq!(DictationError::from_native_code(6), DictationError::Busy);
    assert_eq!(
        DictationError::from_native_code(10),
        DictationError::Cancelled
    );
    assert_eq!(DictationError::from_native_code(-1), DictationError::Failed);
}

#[test]
fn modern_status_and_error_codes_stay_distinct_and_round_trip() {
    for (code, status, expected) in [
        (11, DictationStatus::LocaleUnsupported, "localeUnsupported"),
        (12, DictationStatus::ResourcesRequired, "resourcesRequired"),
        (
            13,
            DictationStatus::BackendUnavailable,
            "backendUnavailable",
        ),
        (14, DictationStatus::NoAudioDevice, "noAudioDevice"),
    ] {
        assert_eq!(DictationStatus::from_native_code(code), status);
        assert_eq!(status.as_str(), expected);
        let error = status.to_error().expect("non-ready status maps to error");
        assert_eq!(error.as_str(), expected);
        assert_eq!(DictationError::from_native_code(code), error);
    }
    assert_eq!(
        DictationError::from_native_code(15),
        DictationError::ResourceDownloadFailed
    );
    assert_eq!(
        DictationStatus::from_native_code(9),
        DictationStatus::TransientFailure
    );
    assert_eq!(
        DictationStatus::TransientFailure.as_str(),
        "transientFailure"
    );
    assert_eq!(
        DictationStatus::TransientFailure.to_error(),
        Some(DictationError::Failed)
    );
    assert_eq!(
        DictationError::ResourceDownloadFailed.as_str(),
        "resourceDownloadFailed"
    );
}

#[test]
fn resource_download_progress_events_serialize_determinate_and_indeterminate() {
    let determinate = serde_json::to_string(&super::DictationResourceEvent::Progress {
        fraction: Some(0.42),
    })
    .unwrap();
    assert_eq!(determinate, r#"{"type":"progress","fraction":0.42}"#);
    let indeterminate =
        serde_json::to_string(&super::DictationResourceEvent::Progress { fraction: None }).unwrap();
    assert_eq!(indeterminate, r#"{"type":"progress"}"#);
}

#[test]
fn explicit_resource_download_is_validated_delegated_and_reports_progress() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let observed = Arc::new(Mutex::new(Vec::new()));
    let progress_sink: ResourceProgressSink = {
        let observed = Arc::clone(&observed);
        Arc::new(move |fraction| observed.lock().unwrap().push(fraction))
    };
    service
        .download_resources(7, "zh-CN", Arc::clone(&progress_sink))
        .expect("download succeeds");
    assert_eq!(backend.download_calls(), vec!["zh-CN"]);
    assert_eq!(backend.download_request_ids(), vec![7]);
    assert_eq!(
        backend.download_timeouts(),
        vec![super::service::DEFAULT_RESOURCE_DOWNLOAD_TIMEOUT]
    );
    assert_eq!(backend.download_progress(), vec![Some(0.4), None]);
    assert_eq!(observed.lock().unwrap().clone(), vec![Some(0.4), None]);

    let error_sink: ResourceProgressSink = Arc::new(|_| {});
    backend.set_download_error(DictationError::ResourceDownloadFailed);
    assert_eq!(
        service.download_resources(8, "en-US", error_sink),
        Err(DictationError::ResourceDownloadFailed)
    );
    assert_eq!(backend.download_calls(), vec!["zh-CN", "en-US"]);
    assert_eq!(backend.download_request_ids(), vec![7, 8]);
    // Invalid BCP-47 tags and request id zero never reach the backend.
    let calls_before = backend.download_calls().len();
    let sink: ResourceProgressSink = Arc::new(|_| {});
    assert_eq!(
        service.download_resources(9, "not a locale", sink),
        Err(DictationError::Unsupported)
    );
    assert_eq!(
        service.download_resources(0, "zh-CN", Arc::new(|_| {})),
        Err(DictationError::Failed)
    );
    assert_eq!(backend.download_calls().len(), calls_before);

    // Cancel is delegated by request id and idempotent/validated.
    assert!(service.cancel_resource_download(7));
    assert_eq!(backend.cancel_download_ids(), vec![7]);
    assert!(!service.cancel_resource_download(0));
    assert!(!service.cancel_resource_download(999));
    assert_eq!(backend.cancel_download_ids(), vec![7, 999]);
}

// ---------------------------------------------------------------------------
// Build-script target selection (executable shared-plan regression)
// ---------------------------------------------------------------------------

#[test]
fn build_support_selects_macos_bridge_by_target_os_and_early_returns_otherwise() {
    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    for target_os in ["linux", "windows", "freebsd", "ios", ""] {
        let mut simulated_builds = 0usize;
        let ran = build_support::run_macos_bridge_build(target_os, manifest_dir, |_plan| {
            simulated_builds += 1;
        });
        assert!(!ran, "target {target_os:?} must early-return");
        assert_eq!(
            simulated_builds, 0,
            "target {target_os:?} must not invoke the bridge build step"
        );
        assert!(
            build_support::macos_bridge_build_plan(target_os, manifest_dir).is_none(),
            "target {target_os:?} must have no macOS bridge build plan"
        );
    }

    let mut captured_plan = None;
    let ran = build_support::run_macos_bridge_build("macos", manifest_dir, |plan| {
        captured_plan = Some(plan.clone());
    });
    assert!(ran, "macOS target must run the bridge build step");
    let plan = captured_plan.expect("macOS target must provide a build plan");
    assert_eq!(
        plan.bridge_dir,
        manifest_dir.join("src/dictation/macos_bridge")
    );
    assert_eq!(
        plan.source,
        manifest_dir.join("src/dictation/macos_bridge/ink_dictation.m")
    );
    assert_eq!(
        plan.header,
        manifest_dir.join("src/dictation/macos_bridge/ink_dictation.h")
    );
    assert_eq!(plan.library_name, "ink_dictation_bridge");
    assert!(plan.compile_flags.contains(&"-fobjc-arc"));
    assert!(plan.compile_flags.contains(&"-fblocks"));
    assert!(plan.compile_flags.contains(&"-mmacosx-version-min=10.13"));
    assert!(plan
        .link_directives
        .contains(&"cargo:rustc-link-lib=framework=Foundation"));
    assert!(plan
        .link_directives
        .contains(&"cargo:rustc-link-lib=framework=AVFoundation"));
    assert!(plan
        .link_directives
        .contains(&"cargo:rustc-link-arg=-weak_framework"));
    assert!(plan
        .link_directives
        .contains(&"cargo:rustc-link-arg=Speech"));

    // macOS 26+ Swift backend is a standalone universal dylib with a 26.0
    // deployment target, loaded lazily by the 10.13 ObjC bridge via dlopen.
    assert_eq!(
        plan.swift_source,
        manifest_dir.join("src/dictation/macos_bridge/ink_dictation_speech.swift")
    );
    assert_eq!(plan.swift_library_name, "libink_dictation_speech.dylib");
    assert_eq!(
        plan.swift_install_name,
        "@rpath/libink_dictation_speech.dylib"
    );
    assert!(plan.swift_targets.contains(&"arm64-apple-macos26.0"));
    assert!(plan.swift_targets.contains(&"x86_64-apple-macos26.0"));
    assert!(plan
        .swift_targets
        .iter()
        .all(|target| !target.contains("macos27") && !target.contains("macos10.")));
    assert!(plan.swift_frameworks.contains(&"Speech"));
    assert!(plan.swift_frameworks.contains(&"AVFoundation"));
    assert!(plan.swift_frameworks.contains(&"Foundation"));
}

#[test]
fn swift_build_requirement_is_explicit_for_release_and_ci() {
    assert!(build_support::swift_build_required("release", None));
    assert!(build_support::swift_build_required("debug", Some("1")));
    assert!(build_support::swift_build_required("debug", Some("true")));
    assert!(build_support::swift_build_required("debug", Some("YES")));
    assert!(!build_support::swift_build_required("debug", None));
    assert!(!build_support::swift_build_required("test", None));
    assert!(!build_support::swift_build_required("debug", Some("0")));
    assert!(!build_support::sdk_supports_modern_speech(15));
    assert!(!build_support::sdk_supports_modern_speech(25));
    assert!(build_support::sdk_supports_modern_speech(26));
    assert!(build_support::sdk_supports_modern_speech(27));
}

#[test]
fn atomic_publish_file_never_exposes_partial_or_mixed_artifact() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    let dir = std::env::temp_dir().join(format!(
        "md-editor-atomic-publish-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let source_a = dir.join("a.bin");
    let source_b = dir.join("b.bin");
    let destination = dir.join("published.bin");
    let bytes_a = vec![b'A'; 64 * 1024];
    let bytes_b = vec![b'B'; 96 * 1024];
    std::fs::write(&source_a, &bytes_a).unwrap();
    std::fs::write(&source_b, &bytes_b).unwrap();
    build_support::atomic_publish_file(&source_a, &destination).unwrap();

    let stop = Arc::new(AtomicBool::new(false));
    let reader_destination = destination.clone();
    let reader_stop = Arc::clone(&stop);
    let reader = std::thread::spawn(move || {
        let mut reads = 0usize;
        while !reader_stop.load(Ordering::SeqCst) || reads < 8 {
            if let Ok(content) = std::fs::read(&reader_destination) {
                let all_a = content.len() == bytes_a.len() && content.iter().all(|b| *b == b'A');
                let all_b = content.len() == bytes_b.len() && content.iter().all(|b| *b == b'B');
                assert!(
                    all_a || all_b,
                    "reader observed partial/mixed publish length={}",
                    content.len()
                );
                reads += 1;
            }
            std::thread::yield_now();
        }
    });
    let mut writers = Vec::new();
    for index in 0..4 {
        let source = if index % 2 == 0 {
            source_a.clone()
        } else {
            source_b.clone()
        };
        let destination = destination.clone();
        writers.push(std::thread::spawn(move || {
            for _ in 0..70 {
                build_support::atomic_publish_file(&source, &destination).unwrap();
            }
        }));
    }
    for writer in writers {
        writer.join().unwrap();
    }
    stop.store(true, Ordering::SeqCst);
    reader.join().unwrap();
    let leftovers: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "temporary publish files must be renamed away"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------------
// TCC prompt guard for non-`.app` hosts (compiled from the real ObjC source)
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
extern "C" {
    fn ink_bundle_supports_tcc_prompt(
        bundle_path: *const std::os::raw::c_char,
        bundle_id: *const std::os::raw::c_char,
        has_microphone_usage: bool,
        has_speech_usage: bool,
    ) -> bool;
    fn ink_bundle_supports_microphone_prompt(
        bundle_path: *const std::os::raw::c_char,
        bundle_id: *const std::os::raw::c_char,
        has_microphone_usage: bool,
    ) -> bool;
    fn ink_dictation_status_for_recognition_error(
        domain: *const std::os::raw::c_char,
        code: i64,
        description: *const std::os::raw::c_char,
        user_stopped: bool,
        had_partial_text: bool,
    ) -> i32;
    fn ink_dictation_system_settings_url(
        target: i32,
        candidate_index: i32,
    ) -> *const std::os::raw::c_char;
}

/// Safe wrapper so the matrix test reads as data, not as unsafe plumbing.
/// `None` maps to a NULL pointer.
#[cfg(target_os = "macos")]
fn prompt_allowed(
    bundle_path: Option<&str>,
    bundle_id: Option<&str>,
    has_microphone_usage: bool,
    has_speech_usage: bool,
) -> bool {
    let path = bundle_path.map(c_string);
    let id = bundle_id.map(c_string);
    let path_ptr = path
        .as_ref()
        .map_or(std::ptr::null(), |value| value.as_ptr());
    let id_ptr = id.as_ref().map_or(std::ptr::null(), |value| value.as_ptr());
    // SAFETY: the pure C helper only reads the NUL-terminated strings, which
    // stay alive for the whole call; NULL is an explicitly handled input.
    unsafe {
        ink_bundle_supports_tcc_prompt(path_ptr, id_ptr, has_microphone_usage, has_speech_usage)
    }
}

/// Builds a C string that lives as long as the returned value.
#[cfg(target_os = "macos")]
fn c_string(value: &str) -> std::ffi::CString {
    std::ffi::CString::new(value).expect("test strings must not contain NUL")
}

#[cfg(target_os = "macos")]
#[test]
fn tcc_prompt_guard_requires_a_real_app_bundle_with_both_usage_descriptions() {
    let app_path = Some("/Applications/Inkpoint.app");
    let debug_bundle =
        Some("/Users/someone/repo/apps/desktop/src-tauri/target/debug/bundle/macos/Inkpoint.app");
    let bundle_id = Some("dev.md-editor.app");

    // Allowed: a real `.app` bundle with an identifier and both usage strings.
    assert!(prompt_allowed(app_path, bundle_id, true, true));
    // Allowed: the debug bundle produced by `tauri build --debug --bundles app`.
    assert!(prompt_allowed(debug_bundle, bundle_id, true, true));

    // Rejected: bare binary — the `tauri dev` case that used to SIGABRT.
    let bare_binary = Some("/Users/someone/repo/apps/desktop/src-tauri/target/debug/md-editor");
    assert!(!prompt_allowed(bare_binary, bundle_id, true, true));
    // Rejected: `.app` appears in the path but not as its suffix.
    assert!(!prompt_allowed(
        Some("/Applications/Inkpoint.app/Contents/MacOS/md-editor"),
        bundle_id,
        true,
        true
    ));
    // Rejected: missing or empty bundle identifier.
    assert!(!prompt_allowed(app_path, Some(""), true, true));
    assert!(!prompt_allowed(app_path, None, true, true));
    // Rejected: either usage description missing.
    assert!(!prompt_allowed(app_path, bundle_id, true, false));
    assert!(!prompt_allowed(app_path, bundle_id, false, true));
    assert!(!prompt_allowed(app_path, bundle_id, false, false));
    // Rejected: missing path, and degenerate paths shorter than the suffix.
    assert!(!prompt_allowed(None, bundle_id, true, true));
    for short in ["", ".app", "app", "App.appx"] {
        assert!(
            !prompt_allowed(Some(short), bundle_id, true, true),
            "degenerate path {short:?} must be rejected"
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn modern_microphone_prompt_guard_only_requires_microphone_usage() {
    let path = c_string("/Applications/Inkpoint.app");
    let id = c_string("dev.md-editor.app");
    unsafe {
        assert!(ink_bundle_supports_microphone_prompt(
            path.as_ptr(),
            id.as_ptr(),
            true
        ));
        assert!(!ink_bundle_supports_microphone_prompt(
            path.as_ptr(),
            id.as_ptr(),
            false
        ));
        let bare = c_string("/Users/someone/repo/target/debug/md-editor");
        assert!(!ink_bundle_supports_microphone_prompt(
            bare.as_ptr(),
            id.as_ptr(),
            true
        ));
        let empty_id = c_string("");
        assert!(!ink_bundle_supports_microphone_prompt(
            path.as_ptr(),
            empty_id.as_ptr(),
            true
        ));
        assert!(!ink_bundle_supports_microphone_prompt(
            std::ptr::null(),
            id.as_ptr(),
            true
        ));
    }
}

#[test]
fn macos_26_swift_backend_route_is_isolated_and_uses_only_26_apis() {
    let objc = include_str!("macos_bridge/ink_dictation.m");
    let swift = include_str!("macos_bridge/ink_dictation_speech.swift");
    // Modern path is selected by OS availability before legacy, and a missing
    // dylib maps to backendUnavailable instead of falling back.
    assert!(objc.contains(
        "if (@available(macOS 26.0, *)) {\n            return INKModernStatusForLocale(locale);"
    ));
    assert!(objc.contains(
        "return INKModernStart(token, locale, event_callback, destroy_callback, context,"
    ));
    assert!(objc.contains("return INK_DICTATION_STATUS_BACKEND_UNAVAILABLE;"));
    assert!(objc.contains("dlopen(candidate.fileSystemRepresentation, RTLD_NOW | RTLD_LOCAL)"));
    // Modern path requests only microphone access, never speech recognition.
    let modern_start = objc
        .split("API_AVAILABLE(macos(26.0))\nstatic int32_t INKModernStart")
        .nth(1)
        .expect("modern start must exist");
    let modern_section = objc
        .split("/* -------------------------------------------------------------------------\n * macOS 26+ SpeechAnalyzer modern path")
        .nth(1)
        .and_then(|rest| rest.split("int32_t ink_dictation_status(").next())
        .expect("modern section must exist");
    assert!(!modern_section.contains("[SFSpeechRecognizer"));
    assert!(!modern_section.contains("requestAuthorization"));
    assert!(modern_section.contains("requestAccessForMediaType:AVMediaTypeAudio"));
    assert!(modern_start.contains("bridge->start("));
    // Swift backend uses SpeechAnalyzer + DictationTranscriber with the
    // progressiveShortDictation preset and nothing from macOS 27.
    assert!(swift.contains("import Speech"));
    assert!(swift.contains("DictationTranscriber("));
    assert!(swift.contains(".progressiveShortDictation"));
    assert!(swift.contains("SpeechAnalyzer(modules:"));
    assert!(swift.contains("AVAudioConverter("));
    assert!(swift.contains("AsyncStream<AnalyzerInput>"));
    assert!(swift.contains("AVAudioEngine()"));
    assert!(swift.contains("AssetInventory.status(forModules:"));
    assert!(swift.contains("DictationTranscriber.installedLocales"));
    assert!(swift.contains("prepareToAnalyze(in:"));
    for forbidden in [
        "CaptureInputSequenceProvider",
        "AnalyzerInputConverter",
        "SFSpeechRecognizer",
        "ignoresResourceLimits",
        "bufferDuration",
    ] {
        assert!(
            !swift.contains(forbidden),
            "macOS 26 Swift backend must not reference {forbidden}"
        );
    }
    // Passive metadata status must not prepare analyzers, reserve, release or
    // trigger downloads; only the explicit download pipeline calls
    // downloadAndInstall() and only it releases newly-added reservations.
    let status_section = swift
        .split("func metadataStatus(_ localeId: String) async -> Int32 {")
        .nth(1)
        .and_then(|rest| rest.split("func resourceStatus(_ localeId: String)").next())
        .expect("metadata status function must exist");
    assert!(!status_section.contains("prepareToAnalyze"));
    assert!(!status_section.contains("downloadAndInstall"));
    assert!(!status_section.contains("assetInstallationRequest"));
    assert!(!status_section.contains("driver.reserve"));
    assert!(!status_section.contains("driver.release"));
    let download_section = swift
        .split("private func performDownload(_ request: InkDownloadRequest) async -> Int32 {")
        .nth(1)
        .and_then(|rest| rest.split("// MARK: - Speech analyzer abstraction").next())
        .expect("download pipeline must exist");
    assert!(download_section.contains("downloadAndInstall()"));
    assert!(swift.contains("ink_swift_cancel_resource_download"));
    assert!(swift.contains("func cancelDownload(requestId: UInt64, status: Int32) async -> Bool"));
    assert!(swift
        .contains("func settleReservation(_ request: InkDownloadRequest, success: Bool) async"));
    assert!(swift.contains("pendingOwnedLocales"));
    assert!(swift.contains("retainedReservedLocales"));
    assert!(swift.contains("func beginSession(localeKey: String) async -> Bool"));
    assert!(swift.contains("endCoordinatorSessionOnce"));
    assert!(swift.contains("InkSwiftTestSupport") || swift.contains("testRunSyntheticFile"));
    assert!(swift.contains("activeEventCallbacks"));
    assert!(swift.contains("func invalidate()"));
    assert!(swift.contains("cancelledBeforeRegister"));
    assert!(swift.contains("maxTombstoneCount"));
    assert!(swift.contains("audioControlLock"));
    assert!(swift.contains("makeAudioEngine"));
    assert!(objc.contains("progress_destroy_callback"));
    assert!(objc.contains("INKFinishResourceDownloadBeforeStart"));
    let macos = include_str!("macos.rs");
    assert!(macos.contains("ResourceProgressContext"));
    assert!(macos.contains("resource_progress_destroy"));
    let swift_tests = include_str!("macos_bridge/swift_tests/ink_dictation_speech_tests.swift");
    assert!(swift_tests.contains("testRealModuleSyntheticFileIfAvailable"));
    assert!(swift_tests.contains("INKPOINT_SWIFT_REAL_MODULE"));
    assert!(swift_tests.contains("SKIP_REAL_MODULE"));
    assert!(swift_tests.contains("testPrepareCountAndTimeoutCancellation"));
    assert!(swift_tests.contains("testCancelAndTimeoutReleaseNewReservationAndRetry"));
    assert!(swift_tests.contains("testPausedProgressCallbackTimeoutConverges"));
    assert!(swift_tests.contains("testPausedProgressCallbackCancelConverges"));
    assert!(swift_tests.contains("testEventCallbackDestroyCoordination"));
    assert!(swift_tests.contains("testCancelBeforeRegisterAndBoundedTombstones"));
    assert!(swift_tests.contains("testEngineTimeoutSerialized"));
    assert!(swift_tests.contains("testSessionCleanupReferencesPrunedAcrossCycles"));
    // Legacy TCC guard strings are preserved for the pre-26 path.
    assert_eq!(objc.matches("INKCanRequestSystemPermission()").count(), 2);
}

#[test]
fn tcc_prompt_guard_is_wired_into_both_prompting_entry_points() {
    let bridge = include_str!("macos_bridge/ink_dictation.m");
    // The guard exists exactly once and is consulted from both prompting paths.
    assert_eq!(
        bridge.matches("INKCanRequestSystemPermission()").count(),
        2,
        "both prompting entry points must consult the guard"
    );
    assert!(
        bridge.contains("requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status)"),
        "speech authorization must stay behind the guard"
    );
    assert!(
        bridge.contains("requestAccessForMediaType:AVMediaTypeAudio"),
        "microphone authorization must stay behind the guard"
    );
    // A refused prompt must finish the callback with `unavailable` instead of
    // letting tccd abort the process.
    assert_eq!(
        bridge
            .matches("[once finish:INK_DICTATION_STATUS_UNAVAILABLE];")
            .count(),
        2,
        "guard failures must finish the callback with the unavailable status"
    );
    // The non-prompting status path must stay free of prompting APIs.
    let status_fn = bridge
        .split("+ (int32_t)statusForLocale:")
        .nth(1)
        .and_then(|rest| rest.split("+ (void)requestMicrophoneWithOnce:").next())
        .expect("status implementation must exist");
    assert!(!status_fn.contains("requestAuthorization"));
    assert!(!status_fn.contains("requestAccessForMediaType"));
    // The startup path re-checks permission but must never prompt either.
    let start_fn = bridge
        .split("- (int32_t)startWithLocale:")
        .nth(1)
        .expect("start implementation must exist");
    assert!(!start_fn.contains("requestAuthorization"));
    assert!(!start_fn.contains("INKCanRequestSystemPermission"));
}

/// Safe wrapper for the pure ObjC recognition-error mapper.
/// `None` maps the corresponding pointer to NULL.
#[cfg(target_os = "macos")]
fn recognition_error_status(
    domain: Option<&str>,
    code: i64,
    description: Option<&str>,
    user_stopped: bool,
    had_partial_text: bool,
) -> i32 {
    let domain_c = domain.map(c_string);
    let description_c = description.map(c_string);
    let domain_ptr = domain_c
        .as_ref()
        .map_or(std::ptr::null(), |value| value.as_ptr());
    let description_ptr = description_c
        .as_ref()
        .map_or(std::ptr::null(), |value| value.as_ptr());
    // SAFETY: the pure C helper only reads the NUL-terminated strings, which
    // stay alive for the call; NULL is an explicitly handled input.
    unsafe {
        ink_dictation_status_for_recognition_error(
            domain_ptr,
            code,
            description_ptr,
            user_stopped,
            had_partial_text,
        )
    }
}

#[cfg(target_os = "macos")]
#[test]
fn recognition_error_mapper_maps_disabled_dictation_to_unavailable() {
    assert_eq!(
        recognition_error_status(Some("kLSRErrorDomain"), 201, None, false, false),
        5,
        "kLSRErrorDomain 201 (Siri and Dictation disabled) must surface as unavailable"
    );
    // Rule 1 has the highest priority: even a silent user-stopped session (or
    // a no-speech description) must stay UNAVAILABLE.
    assert_eq!(
        recognition_error_status(Some("kLSRErrorDomain"), 201, None, true, false),
        5
    );
    assert_eq!(
        recognition_error_status(
            Some("kLSRErrorDomain"),
            201,
            Some("No speech detected"),
            true,
            false,
        ),
        5
    );

    // Other codes in the same domain stay generic failures when no special
    // rule applies.
    for code in [-1, 0, 1, 200, 202, 1001] {
        assert_eq!(
            recognition_error_status(Some("kLSRErrorDomain"), code, None, false, false),
            9,
            "unexpected mapping for kLSRErrorDomain/{code}"
        );
    }
    // Unknown or missing domains stay generic failures for unrelated codes.
    for domain in [
        "NSCocoaErrorDomain",
        "NSURLErrorDomain",
        "",
        "kLSRErrorDomainExtra",
    ] {
        assert_eq!(
            recognition_error_status(Some(domain), 201, None, false, false),
            9,
            "unexpected mapping for domain {domain:?}"
        );
    }
    assert_eq!(recognition_error_status(None, 201, None, false, false), 9);
    assert_eq!(recognition_error_status(None, 0, None, false, false), 9);
    // kAFAssistantErrorDomain only recognizes the listed codes; 201 there is
    // not the system-dictation-disabled signal.
    assert_eq!(
        recognition_error_status(Some("kAFAssistantErrorDomain"), 201, None, false, false),
        9
    );

    // Existing noSpeech / cancelled / unavailable / failed native-code paths
    // stay intact.
    assert_eq!(
        DictationError::from_native_code(5),
        DictationError::Unavailable
    );
    assert_eq!(
        DictationError::from_native_code(7),
        DictationError::NoSpeech
    );
    assert_eq!(DictationError::from_native_code(9), DictationError::Failed);
    assert_eq!(
        DictationError::from_native_code(10),
        DictationError::Cancelled
    );
    assert_eq!(DictationError::Unavailable.as_str(), "unavailable");
    assert_eq!(DictationError::NoSpeech.as_str(), "noSpeech");
    assert_eq!(DictationError::Cancelled.as_str(), "cancelled");
    assert_eq!(DictationError::Failed.as_str(), "failed");
}

#[cfg(target_os = "macos")]
#[test]
fn recognition_error_mapper_maps_explicit_no_speech_codes_regardless_of_flags() {
    for domain in ["kAFAssistantErrorDomain", "kLSRErrorDomain"] {
        for (user_stopped, had_partial_text) in
            [(false, false), (true, false), (false, true), (true, true)]
        {
            assert_eq!(
                recognition_error_status(Some(domain), 1110, None, user_stopped, had_partial_text),
                7,
                "{domain}/1110 must map to noSpeech regardless of release flags"
            );
        }
    }
    for description in [
        "No speech detected",
        "no speech detected",
        "NO SPEECH DETECTED",
        "Recognition failed: No Speech Detected.",
    ] {
        for (user_stopped, had_partial_text) in [(false, false), (true, false), (true, true)] {
            assert_eq!(
                recognition_error_status(
                    Some("kAFAssistantErrorDomain"),
                    9999,
                    Some(description),
                    user_stopped,
                    had_partial_text,
                ),
                7,
                "description {description:?} must map to noSpeech"
            );
            assert_eq!(
                recognition_error_status(
                    Some("SomeOtherDomain"),
                    42,
                    Some(description),
                    user_stopped,
                    had_partial_text,
                ),
                7
            );
        }
    }
    // Descriptions that do not mention no speech must not trigger the rule.
    for description in [None, Some(""), Some("Service unavailable")] {
        assert_eq!(
            recognition_error_status(Some("SomeOtherDomain"), 42, description, true, false),
            9
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn recognition_error_mapper_only_treats_silent_finish_codes_as_no_speech_after_clean_release() {
    let silent_finish_codes = [
        ("kAFAssistantErrorDomain", 203_i64),
        ("kAFAssistantErrorDomain", 216_i64),
        ("kLSRErrorDomain", 301_i64),
        ("kLSRErrorDomain", 203_i64),
    ];
    for (domain, code) in silent_finish_codes {
        assert_eq!(
            recognition_error_status(Some(domain), code, None, true, false),
            7,
            "{domain}/{code} after a clean user release without text must be noSpeech"
        );
        for (user_stopped, had_partial_text) in [(true, true), (false, false), (false, true)] {
            assert_eq!(
                recognition_error_status(Some(domain), code, None, user_stopped, had_partial_text),
                9,
                "{domain}/{code} must stay failed for user_stopped={user_stopped} had_partial={had_partial_text}"
            );
        }
    }
}

#[test]
fn native_no_speech_error_is_forwarded_as_no_speech_event() {
    let backend = MockBackend::new();
    let service = service(&backend);
    let events = start_session(&service, "s1");
    backend.emit(1, NativeEvent::Error(DictationError::from_native_code(7)));
    let business = business_events(&events);
    assert_eq!(
        business.last(),
        Some(&DictationEvent::Error { code: "noSpeech" }),
        "native code 7 must reach the frontend as noSpeech"
    );
    assert_eq!(stopped_session_ids(&events), vec!["s1"]);
}

#[test]
fn recognition_error_mapper_and_diagnostics_are_wired_without_transcript_text() {
    let bridge = include_str!("macos_bridge/ink_dictation.m");
    assert!(
        bridge.contains("#import <os/log.h>"),
        "Unified Log diagnostics must use the os_log API"
    );
    assert!(
        bridge.contains(
            "os_log_with_type(OS_LOG_DEFAULT, OS_LOG_TYPE_ERROR, \"[Dictation] %{public}@\", message);"
        ),
        "diagnostic messages must be public in Unified Log instead of redacted <private>"
    );
    assert!(
        !bridge.contains("NSLog(@\"%@\", message)"),
        "NSLog(%@) redacts the whole diagnostic message as <private>"
    );
    assert!(
        bridge.contains(
            "@\"recognition error domain=%@ code=%ld userStopped=%d hadPartial=%d -> status=%d\""
        ),
        "recognition error diagnostic format must stay wired"
    );
    assert!(
        bridge.contains("@\"audio engine start failed domain=%@ code=%ld desc=%@\""),
        "audio engine start failure diagnostic format must stay wired"
    );
    assert!(
        bridge.contains("@\"unexpected exception name=%@ reason=%@\""),
        "exception diagnostic format must stay wired"
    );

    let handle_result = bridge
        .split("- (void)handleResult:")
        .nth(1)
        .expect("handleResult must exist");
    assert!(
        handle_result.contains("ink_dictation_status_for_recognition_error("),
        "handleResult must map recognition errors through the pure helper"
    );
    assert!(
        handle_result.contains("code:status"),
        "handleResult must emit the mapped status instead of hardcoded failed"
    );
    assert!(
        handle_result.contains("atomic_store(&_hadPartialText, true)")
            && handle_result.contains("atomic_load(&_userStopped)")
            && handle_result.contains("atomic_load(&_hadPartialText)"),
        "handleResult must pass the user-stopped and had-partial flags"
    );
    let stop_capture = bridge
        .split("- (void)stopCapture {")
        .nth(1)
        .and_then(|rest| rest.split("\n}").next())
        .expect("stopCapture must exist");
    assert!(
        stop_capture.contains("atomic_store(&_userStopped, true)"),
        "graceful stopCapture must mark the session as user-stopped"
    );
    let cancel_fn = bridge
        .split("- (void)cancel {")
        .nth(1)
        .and_then(|rest| rest.split("\n}").next())
        .expect("cancel must exist");
    assert!(
        !cancel_fn.contains("_userStopped"),
        "explicit cancel must not mark the session as user-stopped"
    );
    assert!(
        bridge.contains("if (![engine startAndReturnError:&startError])")
            && bridge.contains("INKLogDiagnostic([NSString"),
        "engine start failure path must log diagnostics"
    );
    assert!(
        bridge.contains("@catch (NSException *exception)"),
        "unexpected exceptions must keep a named binding so they can be logged"
    );

    // Privacy contract: diagnostic statements log only system metadata and
    // never transcript or user-derived text.
    let recognition_line = bridge
        .lines()
        .find(|line| line.contains("recognition error domain="))
        .expect("recognition error diagnostic line must exist");
    for forbidden in [
        "localizedDescription",
        "desc=",
        "formattedString",
        "bestTranscription",
        "transcription",
        "text=",
    ] {
        assert!(
            !recognition_line.contains(forbidden),
            "recognition error log must not include {forbidden}"
        );
    }
    for marker in ["audio engine start failed", "unexpected exception"] {
        let line = bridge
            .lines()
            .find(|line| line.contains(marker))
            .unwrap_or_else(|| panic!("missing diagnostic line for {marker}"));
        for forbidden in [
            "formattedString",
            "bestTranscription",
            "transcription",
            "text=",
        ] {
            assert!(
                !line.contains(forbidden),
                "diagnostic log for {marker} must not include {forbidden}"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Dictation System Settings whitelist
// ---------------------------------------------------------------------------

#[test]
fn system_settings_target_serde_matches_the_frontend_contract() {
    use super::DictationSystemSettingsTarget;
    for (target, expected, code) in [
        (DictationSystemSettingsTarget::Dictation, "\"dictation\"", 0),
        (
            DictationSystemSettingsTarget::Microphone,
            "\"microphone\"",
            1,
        ),
        (
            DictationSystemSettingsTarget::SpeechRecognition,
            "\"speechRecognition\"",
            2,
        ),
    ] {
        assert_eq!(serde_json::to_string(&target).unwrap(), expected);
        let round_trip: DictationSystemSettingsTarget = serde_json::from_str(expected).unwrap();
        assert_eq!(round_trip, target);
        assert_eq!(target.native_code(), code);
    }
    // The enum is a closed whitelist: anything else must fail deserialization.
    for rejected in ["\"keyboard\"", "\"microphoneDenied\"", "\"\"", "null", "0"] {
        assert!(
            serde_json::from_str::<DictationSystemSettingsTarget>(rejected).is_err(),
            "target {rejected} must be rejected"
        );
    }
}

#[test]
fn cancel_download_window_admission_allows_main_or_settings_without_focus() {
    use super::is_dictation_cancel_download_allowed;
    for label in ["main", "settings", "about", "unknown", ""] {
        assert_eq!(
            is_dictation_cancel_download_allowed(label),
            matches!(label, "main" | "settings"),
            "unexpected cancel admission for label={label}"
        );
    }
}

#[test]
fn system_settings_window_admission_requires_focused_main_or_settings() {
    use super::is_dictation_prepare_allowed;
    use super::is_dictation_system_settings_allowed;
    for label in ["main", "settings", "about", "unknown"] {
        for focused in [true, false] {
            let allowed = is_dictation_system_settings_allowed(label, focused);
            assert_eq!(
                allowed,
                matches!(label, "main" | "settings") && focused,
                "unexpected system settings admission for label={label} focused={focused}"
            );
            // Opening System Settings uses the same strict foreground rule as
            // explicit permission prompting (`request_access = true`).
            assert_eq!(allowed, is_dictation_prepare_allowed(label, focused, true));
        }
    }
}

#[cfg(target_os = "macos")]
fn system_settings_candidate(target: i32, candidate_index: i32) -> Option<String> {
    let pointer = unsafe { ink_dictation_system_settings_url(target, candidate_index) };
    if pointer.is_null() {
        return None;
    }
    // SAFETY: the C helper returns static string literals valid for the
    // process lifetime.
    Some(
        unsafe { std::ffi::CStr::from_ptr(pointer) }
            .to_string_lossy()
            .into_owned(),
    )
}

#[cfg(target_os = "macos")]
#[test]
fn system_settings_url_candidates_are_fixed_whitelists() {
    let dictation = vec![
        "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation".to_string(),
        "x-apple.systempreferences:com.apple.preference.keyboard?Dictation".to_string(),
        "x-apple.systempreferences:".to_string(),
    ];
    let microphone = vec![
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone".to_string(),
        "x-apple.systempreferences:".to_string(),
    ];
    let speech = vec![
        "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
            .to_string(),
        "x-apple.systempreferences:".to_string(),
    ];
    for (target, expected) in [(0, &dictation), (1, &microphone), (2, &speech)] {
        let actual: Vec<String> = (0..expected.len() as i32)
            .map(|index| {
                system_settings_candidate(target, index)
                    .unwrap_or_else(|| panic!("missing candidate {index} for target {target}"))
            })
            .collect();
        assert_eq!(&actual, expected);
        assert!(
            actual
                .iter()
                .all(|url| url.starts_with("x-apple.systempreferences:")),
            "only systempreferences whitelist URLs may be returned"
        );
        // Out-of-range indices and negative indices return NULL.
        assert_eq!(
            system_settings_candidate(target, expected.len() as i32),
            None
        );
        assert_eq!(system_settings_candidate(target, -1), None);
    }
    for invalid_target in [-2, -1, 3, 4, 99] {
        assert_eq!(system_settings_candidate(invalid_target, 0), None);
    }
}

#[test]
fn system_settings_command_uses_the_whitelisted_native_bridge() {
    let lib = include_str!("../lib.rs");
    assert!(
        lib.contains("dictation::dictation_open_system_settings,"),
        "command must be registered in lib.rs"
    );
    let bridge = include_str!("macos_bridge/ink_dictation.m");
    assert!(bridge.contains("int32_t ink_dictation_open_system_settings(int32_t target)"));
    assert!(bridge.contains("[[NSWorkspace sharedWorkspace] openURL:url]"));
    // No shell and no arbitrary URL string may cross FFI.
    assert!(!bridge.contains("system("));
    assert!(!bridge.contains("NSTask"));
}
