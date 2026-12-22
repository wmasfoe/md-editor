use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Condvar, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use super::types::{
    compute_pauses, is_plausible_bcp47_locale, is_valid_session_id, DictationError, DictationEvent,
    DictationStatus, NativeEvent,
};
use std::sync::atomic::AtomicBool;

pub(crate) type PrepareCompletion = Box<dyn FnOnce(DictationStatus) + Send + 'static>;
pub(crate) type ResourceProgressSink = Arc<dyn Fn(Option<f64>) + Send + Sync + 'static>;
pub(crate) type EventSink = Arc<dyn Fn(DictationEvent) + Send + Sync + 'static>;
/// Native backends invoke this with the owning session token; the service
/// rejects events from stale tokens so late callbacks cannot affect a newer
/// session.
pub(crate) type EventEmitter = Arc<dyn Fn(u64, NativeEvent) + Send + Sync + 'static>;

/// Single cancellation signal created when a startup is reserved and shared
/// with the startup worker and the native bridge. Abort paths (cancel, focus
/// loss, timeout, shutdown) set it once; the worker checks it before entering
/// `backend.start` and the macOS bridge checks it at checkpoints before
/// installing the audio tap / starting the engine.
#[derive(Clone)]
pub(crate) struct StartCancelSignal {
    cancelled: Arc<AtomicBool>,
}

impl StartCancelSignal {
    fn new() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Pointer to the atomic flag for the ObjC bridge's synchronous cancel
    /// probe. Only valid while this signal (or a clone) is alive on the FFI
    /// call stack.
    #[cfg(target_os = "macos")]
    pub(crate) fn probe_context(&self) -> *mut std::ffi::c_void {
        Arc::as_ptr(&self.cancelled) as *mut std::ffi::c_void
    }
}

/// Test-only pause point between spawning the startup worker and its pre-start
/// liveness check. Lets regressions deterministically cancel before
/// `backend.start` is entered.
#[cfg(test)]
pub(crate) struct StartEntryGate {
    entered: Mutex<bool>,
    entered_cv: Condvar,
    release: Mutex<bool>,
    release_cv: Condvar,
}

#[cfg(test)]
impl StartEntryGate {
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

    pub(crate) fn wait_entered(&self) {
        let mut entered = self.entered.lock().unwrap();
        while !*entered {
            entered = self.entered_cv.wait(entered).unwrap();
        }
    }

    pub(crate) fn release(&self) {
        *self.release.lock().unwrap() = true;
        self.release_cv.notify_all();
    }
}

/// Narrow contract between the dictation state machine and the platform
/// speech backend. Production uses the macOS ObjC bridge; tests use a mock.
pub(crate) trait Backend: Send + Sync + 'static {
    fn status(&self, locale: &str) -> DictationStatus;
    fn request_access(&self, locale: &str, completion: PrepareCompletion);
    fn download_resources(
        &self,
        request_id: u64,
        locale: &str,
        timeout: Duration,
        progress: ResourceProgressSink,
    ) -> Result<(), DictationError>;
    fn cancel_resource_download(&self, request_id: u64) -> bool;
    /// `Ok` only after native capture is active; on `Err` the backend must have
    /// already released any audio capture/resources it acquired before returning.
    fn start(
        &self,
        token: u64,
        locale: &str,
        cancel: StartCancelSignal,
        emitter: EventEmitter,
    ) -> Result<(), DictationError>;
    /// Must return only after the native capture/audio engine for `token` stopped.
    fn stop_capture(&self, token: u64);
    /// Must return only after native cancellation released the capture/resources.
    fn cancel(&self, token: u64);
}

/// Default upper bound for a coalesced `prepare(request_access=true)` flow.
/// Kept in sync with the command-level answer guard in `mod.rs`.
pub(crate) const DEFAULT_PREPARE_TIMEOUT: Duration = Duration::from_secs(300);
/// Upper bound for one app-initiated speech asset download wait. Cancellation
/// by request id and cleanup remain responsive independently of this timeout.
pub(crate) const DEFAULT_RESOURCE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Copy)]
pub(crate) struct Timeouts {
    pub hard: Duration,
    pub finalization: Duration,
    /// Bounded lifetime of one permission-request flow. When it expires the
    /// pending waiters are completed with `Unavailable` and the slot is freed so
    /// an explicit retry can issue a fresh native request.
    pub prepare_wait: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            hard: Duration::from_secs(60),
            finalization: Duration::from_secs(5),
            prepare_wait: DEFAULT_PREPARE_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Starting,
    Running,
    Finishing,
}

#[derive(Debug, Clone, Copy)]
enum TimerKind {
    Hard,
    Finalization,
}

struct TimerSignal {
    cancelled: Mutex<bool>,
    notify: Condvar,
}

struct TimerHandle {
    signal: Arc<TimerSignal>,
}

impl TimerHandle {
    fn schedule<F>(duration: Duration, fire: F) -> Self
    where
        F: FnOnce() + Send + 'static,
    {
        let signal = Arc::new(TimerSignal {
            cancelled: Mutex::new(false),
            notify: Condvar::new(),
        });
        let thread_signal = Arc::clone(&signal);
        let _ = std::thread::Builder::new()
            .name("inkpoint-dictation-timer".to_string())
            .spawn(move || {
                let deadline = Instant::now() + duration;
                let mut cancelled = thread_signal
                    .cancelled
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                loop {
                    if *cancelled {
                        return;
                    }
                    let now = Instant::now();
                    if now >= deadline {
                        break;
                    }
                    let wait = deadline.saturating_duration_since(now);
                    let (guard, wait_result) = thread_signal
                        .notify
                        .wait_timeout(cancelled, wait)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    cancelled = guard;
                    if *cancelled {
                        return;
                    }
                    if wait_result.timed_out() {
                        break;
                    }
                }
                drop(cancelled);
                fire();
            });
        Self { signal }
    }
}

impl Drop for TimerHandle {
    fn drop(&mut self) {
        *self
            .signal
            .cancelled
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = true;
        self.signal.notify.notify_all();
    }
}

struct ActiveSession {
    token: u64,
    session_id: String,
    source_label: String,
    sink: EventSink,
    phase: Phase,
    start_abort: Option<DictationError>,
    /// Set by the native-start worker when `backend.start` returns. While
    /// `None` and phase is `Starting`, the native call is still in flight.
    start_result: Option<Result<(), DictationError>>,
    /// Cancellation signal handed to the startup worker and native bridge.
    start_cancel: StartCancelSignal,
    pending_stop: bool,
    last_partial: Option<String>,
    pending_events: Vec<NativeEvent>,
    /// Focus generation captured when the start command verified the window.
    /// A focus loss bumps the generation so capture can never begin after blur.
    start_epoch: u64,
    _hard_timer: Option<TimerHandle>,
    final_timer: Option<TimerHandle>,
}

struct Outbound {
    sink: EventSink,
    event: DictationEvent,
}

/// One in-flight coalesced permission request. Waiters share the result of the
/// native callback; the timer bounds how long a lost native callback can pin
/// the slot. The generation id prevents a late callback from an expired flow
/// from consuming or waking a newer batch.
struct PrepareFlow {
    id: u64,
    _timer: TimerHandle,
    waiters: Vec<PrepareCompletion>,
}

struct ServiceState {
    active: Option<ActiveSession>,
    /// True from reserving a startup until the native start has either
    /// transitioned to `Running` or been abandoned and cleaned up. Keeps
    /// hardware-exclusive native startups serialized even after a timed-out
    /// session is logically finished.
    startup_busy: bool,
    /// Number of terminal native cancel/release operations still running.
    /// A new start must not overlap hardware cleanup from a previous session.
    cleanup_in_flight: usize,
    prepare_flow: Option<PrepareFlow>,
    next_prepare_id: u64,
    outbox: VecDeque<Outbound>,
    /// Per-window focus-loss generation counter.
    focus_epochs: HashMap<String, u64>,
    /// Native tokens whose session id and start channel are retained until
    /// native stop/cancel cleanup returns. Confirmed ids move to the bounded
    /// stopped set and receive a single `Stopped` notification on that channel.
    session_targets_by_token: HashMap<u64, SessionNotificationTarget>,
    /// Bounded set of recent sessions with confirmed native stop/cancel
    /// completion, so idempotent stop retries can observe a confirmation whose
    /// original IPC response was lost without re-stopping or touching a newer
    /// session.
    stopped_session_ids: HashSet<String>,
    stopped_session_order: VecDeque<String>,
}

struct ServiceInner<B: Backend> {
    backend: B,
    state: Mutex<ServiceState>,
    /// Wakes a `start` caller when the native startup finishes or is aborted.
    start_cv: Condvar,
    #[cfg(test)]
    start_entry_gate: Mutex<Option<Arc<StartEntryGate>>>,
    // Serializes channel delivery without holding the state lock while sending
    // to the webview. Order is still defined by insertion into `outbox` under
    // the state lock.
    drain_lock: Mutex<()>,
    timeouts: Timeouts,
    next_token: AtomicU64,
}

pub(crate) struct DictationService<B: Backend> {
    inner: Arc<ServiceInner<B>>,
}

impl<B: Backend> Clone for DictationService<B> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

const MAX_PENDING_EVENTS: usize = 32;
/// Small FIFO bound for idempotent stop confirmation lookups.
const MAX_STOPPED_SESSION_IDS: usize = 64;

struct SessionNotificationTarget {
    session_id: String,
    sink: EventSink,
}

fn lock_state<B: Backend>(inner: &ServiceInner<B>) -> MutexGuard<'_, ServiceState> {
    inner
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn push_outbound(state: &mut ServiceState, sink: &EventSink, event: DictationEvent) {
    state.outbox.push_back(Outbound {
        sink: Arc::clone(sink),
        event,
    });
}

/// Marks a session stopped only after its native stop/cancel or failed-start
/// cleanup has actually returned. Never called on acceptance/pending alone.
/// Queues one session-matched `Stopped` event for lock-free delivery.
fn confirm_token_stopped_locked(state: &mut ServiceState, token: u64) {
    let Some(target) = state.session_targets_by_token.remove(&token) else {
        return;
    };
    let session_id = target.session_id;
    if state.stopped_session_ids.insert(session_id.clone()) {
        state.stopped_session_order.push_back(session_id.clone());
        while state.stopped_session_order.len() > MAX_STOPPED_SESSION_IDS {
            if let Some(oldest) = state.stopped_session_order.pop_front() {
                state.stopped_session_ids.remove(&oldest);
            }
        }
    }
    push_outbound(state, &target.sink, DictationEvent::Stopped { session_id });
}

fn buffer_pending_event(session: &mut ActiveSession, event: NativeEvent) {
    let is_terminal = matches!(event, NativeEvent::Final { .. } | NativeEvent::Error(_));
    if is_terminal {
        session.pending_events.retain(|existing| {
            !matches!(existing, NativeEvent::Final { .. } | NativeEvent::Error(_))
        });
    } else if session.pending_events.len() >= MAX_PENDING_EVENTS {
        return;
    }
    session.pending_events.push(event);
}

/// Applies one native event to the state machine. Returns the token to cancel
/// when the session reached a terminal state and native cleanup is required.
fn apply_native_event_locked(
    state: &mut ServiceState,
    token: u64,
    event: NativeEvent,
) -> Option<u64> {
    let phase = match state.active.as_ref() {
        Some(session) if session.token == token => session.phase,
        _ => return None,
    };
    match event {
        NativeEvent::Level(level) => {
            if phase != Phase::Running || !level.is_finite() {
                return None;
            }
            let clamped = level.clamp(0.0, 1.0);
            let sink = Arc::clone(&state.active.as_ref().expect("active session").sink);
            push_outbound(state, &sink, DictationEvent::Level { level: clamped });
            None
        }
        NativeEvent::Partial(text) => {
            if text.is_empty() {
                return None;
            }
            if phase == Phase::Starting {
                let session = state.active.as_mut().expect("active session");
                buffer_pending_event(session, NativeEvent::Partial(text));
                return None;
            }
            if phase != Phase::Running {
                return None;
            }
            let session = state.active.as_mut().expect("active session");
            if session.last_partial.as_deref() == Some(text.as_str()) {
                return None;
            }
            session.last_partial = Some(text.clone());
            let sink = Arc::clone(&session.sink);
            push_outbound(state, &sink, DictationEvent::Partial { text });
            None
        }
        NativeEvent::Final { text, segments } => {
            if phase == Phase::Starting {
                let session = state.active.as_mut().expect("active session");
                buffer_pending_event(session, NativeEvent::Final { text, segments });
                return None;
            }
            let session = state.active.take().expect("active session");
            state.cleanup_in_flight += 1;
            if text.trim().is_empty() {
                push_outbound(
                    state,
                    &session.sink,
                    DictationEvent::Error {
                        code: DictationError::NoSpeech.as_str(),
                    },
                );
            } else {
                let pauses = compute_pauses(&text, &segments);
                let pauses = if pauses.is_empty() {
                    None
                } else {
                    Some(pauses)
                };
                push_outbound(state, &session.sink, DictationEvent::Final { text, pauses });
            }
            Some(token)
        }
        NativeEvent::Error(code) => {
            if phase == Phase::Starting {
                let session = state.active.as_mut().expect("active session");
                buffer_pending_event(session, NativeEvent::Error(code));
                return None;
            }
            let session = state.active.take().expect("active session");
            state.cleanup_in_flight += 1;
            push_outbound(
                state,
                &session.sink,
                DictationEvent::Error {
                    code: code.as_str(),
                },
            );
            Some(token)
        }
    }
}

fn schedule_timeout<B: Backend>(
    inner: &Arc<ServiceInner<B>>,
    duration: Duration,
    token: u64,
    kind: TimerKind,
) -> TimerHandle {
    let weak = Arc::downgrade(inner);
    TimerHandle::schedule(duration, move || {
        if let Some(inner) = weak.upgrade() {
            ServiceInner::<B>::handle_timeout(&inner, token, kind);
        }
    })
}

fn schedule_prepare_timeout<B: Backend>(
    inner: &Arc<ServiceInner<B>>,
    duration: Duration,
    flow_id: u64,
) -> TimerHandle {
    let weak = Arc::downgrade(inner);
    TimerHandle::schedule(duration, move || {
        if let Some(inner) = weak.upgrade() {
            ServiceInner::<B>::handle_prepare_timeout(&inner, flow_id);
        }
    })
}

fn request_start_abort(session: &mut ActiveSession, error: DictationError) {
    if session.start_abort.is_none() {
        session.start_abort = Some(error);
    }
    session.start_cancel.cancel();
}

impl<B: Backend> ServiceInner<B> {
    /// Runs a cancelled terminal session's native cleanup and releases the
    /// cleanup barrier only after `backend.cancel` returns. Callers must have
    /// incremented `cleanup_in_flight` under the state lock before handing the
    /// token here.
    fn release_session(inner: &Arc<Self>, token: u64) {
        inner.backend.cancel(token);
        let mut state = lock_state(inner);
        confirm_token_stopped_locked(&mut state, token);
        state.cleanup_in_flight = state.cleanup_in_flight.saturating_sub(1);
        inner.start_cv.notify_all();
    }

    fn drain_outbox(inner: &Arc<Self>) {
        let _guard = inner
            .drain_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        loop {
            let item = {
                let mut state = lock_state(inner);
                state.outbox.pop_front()
            };
            match item {
                Some(item) => (item.sink)(item.event),
                None => break,
            }
        }
    }

    /// Runs the blocking native start off the caller thread. When the caller
    /// already rejected the startup (timeout/cancel/shutdown), the session is
    /// gone and this worker owns the safe-point cleanup: a late native success
    /// is cancelled and released immediately, and the startup barrier is only
    /// released after that cleanup completes.
    fn run_native_start(
        inner: Arc<Self>,
        token: u64,
        locale: String,
        cancel: StartCancelSignal,
        emitter: EventEmitter,
    ) {
        // Test-only deterministic pause point between spawning the worker and
        // the pre-start liveness check, used to prove cancellation before
        // `backend.start` never enters it.
        #[cfg(test)]
        {
            let gate = {
                let mut slot = inner
                    .start_entry_gate
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                slot.take()
            };
            if let Some(gate) = gate {
                gate.enter_and_wait();
            }
        }

        // Single pre-start check: the token must still be the active Starting
        // session and the cancellation signal must not be set. If the startup
        // was already cancelled/timed out/shut down, skip backend.start entirely
        // and release the hardware barrier.
        let expired = {
            let state = lock_state(&inner);
            let still_active = state.active.as_ref().is_some_and(|session| {
                session.token == token
                    && session.phase == Phase::Starting
                    && session.start_abort.is_none()
            });
            !still_active || cancel.is_cancelled()
        };
        if expired {
            {
                let mut state = lock_state(&inner);
                // This worker never entered native start; no capture can exist for
                // the abandoned token, so its stop confirmation is now settled.
                confirm_token_stopped_locked(&mut state, token);
                state.startup_busy = false;
                inner.start_cv.notify_all();
            }
            ServiceInner::<B>::drain_outbox(&inner);
            return;
        }

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            inner.backend.start(token, &locale, cancel.clone(), emitter)
        }))
        .unwrap_or(Err(DictationError::Failed));
        let abandoned = {
            let mut state = lock_state(&inner);
            let has_starting = state
                .active
                .as_ref()
                .is_some_and(|session| session.token == token && session.phase == Phase::Starting);
            if has_starting {
                let session = state.active.as_mut().expect("checked starting session");
                session.start_result = Some(result);
                inner.start_cv.notify_all();
                false
            } else {
                true
            }
        };
        if abandoned {
            if result.is_ok() {
                // Late success for a rejected startup: stop/release immediately
                // so it can never capture in the background. `startup_busy`
                // remains set until cleanup returns, keeping new starts out.
                inner.backend.cancel(token);
            }
            {
                let mut state = lock_state(&inner);
                // Both a cancelled late success (cancel returned above) and a
                // failed native start (which cleans up before returning) have no
                // capture left; record the session confirmation for late retries.
                confirm_token_stopped_locked(&mut state, token);
                state.startup_busy = false;
                inner.start_cv.notify_all();
            }
            // Deliver the session-matched notification outside the state lock.
            ServiceInner::<B>::drain_outbox(&inner);
        }
    }

    fn handle_native_event(inner: &Arc<Self>, token: u64, event: NativeEvent) {
        let cleanup = {
            let mut state = lock_state(inner);
            apply_native_event_locked(&mut state, token, event)
        };
        if let Some(token) = cleanup {
            Self::release_session(inner, token);
        }
        Self::drain_outbox(inner);
    }

    fn handle_timeout(inner: &Arc<Self>, token: u64, kind: TimerKind) {
        let cleanup = {
            let mut state = lock_state(inner);
            let phase = match state.active.as_ref() {
                Some(session) if session.token == token => session.phase,
                _ => return,
            };
            match phase {
                Phase::Starting => {
                    let session = state.active.as_mut().expect("active session");
                    // Applies even if the native start just returned: a
                    // startup that consumed the whole hard budget must not
                    // transition into unbounded capture.
                    request_start_abort(session, DictationError::Timeout);
                    inner.start_cv.notify_all();
                    None
                }
                Phase::Running | Phase::Finishing => {
                    let session = state.active.take().expect("active session");
                    state.cleanup_in_flight += 1;
                    let _ = kind;
                    push_outbound(
                        &mut state,
                        &session.sink,
                        DictationEvent::Error {
                            code: DictationError::Timeout.as_str(),
                        },
                    );
                    Some(token)
                }
            }
        };
        if let Some(token) = cleanup {
            Self::release_session(inner, token);
        }
        Self::drain_outbox(inner);
    }

    /// Expires the current prepare flow only if it is still the one that armed
    /// this timer. A late native callback from this flow is already ignored
    /// because the flow id no longer matches.
    fn handle_prepare_timeout(inner: &Arc<Self>, flow_id: u64) {
        let waiters = {
            let mut state = lock_state(inner);
            let is_current = state
                .prepare_flow
                .as_ref()
                .is_some_and(|flow| flow.id == flow_id);
            if !is_current {
                return;
            }
            state.prepare_flow.take().map(|flow| flow.waiters)
        };
        if let Some(waiters) = waiters {
            for waiter in waiters {
                waiter(DictationStatus::Unavailable);
            }
        }
    }
}

impl<B: Backend> DictationService<B> {
    pub(crate) fn new(backend: B, timeouts: Timeouts) -> Self {
        Self {
            inner: Arc::new(ServiceInner {
                backend,
                state: Mutex::new(ServiceState {
                    active: None,
                    startup_busy: false,
                    cleanup_in_flight: 0,
                    prepare_flow: None,
                    next_prepare_id: 0,
                    outbox: VecDeque::new(),
                    focus_epochs: HashMap::new(),
                    session_targets_by_token: HashMap::new(),
                    stopped_session_ids: HashSet::new(),
                    stopped_session_order: VecDeque::new(),
                }),
                start_cv: Condvar::new(),
                #[cfg(test)]
                start_entry_gate: Mutex::new(None),
                drain_lock: Mutex::new(()),
                timeouts,
                next_token: AtomicU64::new(0),
            }),
        }
    }

    fn drain(&self) {
        ServiceInner::<B>::drain_outbox(&self.inner);
    }

    /// Explicit user-triggered resource download (macOS 26+ path only).
    /// Never called during passive status queries or dictation start.
    pub(crate) fn download_resources(
        &self,
        request_id: u64,
        locale: &str,
        progress: ResourceProgressSink,
    ) -> Result<(), DictationError> {
        if request_id == 0 {
            return Err(DictationError::Failed);
        }
        if !is_plausible_bcp47_locale(locale) {
            return Err(DictationError::Unsupported);
        }
        self.inner.backend.download_resources(
            request_id,
            locale,
            DEFAULT_RESOURCE_DOWNLOAD_TIMEOUT,
            progress,
        )
    }

    /// Cancels an explicit resource download by its request id. Idempotent;
    /// unknown or already-finished ids return false.
    pub(crate) fn cancel_resource_download(&self, request_id: u64) -> bool {
        if request_id == 0 {
            return false;
        }
        self.inner.backend.cancel_resource_download(request_id)
    }

    /// Returns the current focus-loss generation for a window label. Commands
    /// capture this before verifying the window is focused, then pass it to
    /// `start`, so a blur that lands while the start task is being scheduled is
    /// still observed and the session is cancelled instead of opening the mic.
    pub(crate) fn focus_epoch(&self, source_label: &str) -> u64 {
        let state = lock_state(&self.inner);
        state.focus_epochs.get(source_label).copied().unwrap_or(0)
    }

    #[cfg(test)]
    pub(crate) fn install_start_entry_gate(&self) -> Arc<StartEntryGate> {
        let gate = Arc::new(StartEntryGate::new());
        *self
            .inner
            .start_entry_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Arc::clone(&gate));
        gate
    }

    /// Checks capability/permissions without prompting. When `request_access`
    /// is true and the status is `permissionRequired`, coalesces concurrent
    /// callers into one sequential native permission request. Returns the id
    /// of the coalesced flow this caller waits on, so a late command-level
    /// guard expiry can be bound to exactly that flow.
    pub(crate) fn prepare(
        &self,
        locale: &str,
        request_access: bool,
        completion: PrepareCompletion,
    ) -> Option<u64> {
        if !is_plausible_bcp47_locale(locale) {
            completion(DictationStatus::Unsupported);
            return None;
        }
        let status = self.inner.backend.status(locale);
        if !request_access || status != DictationStatus::PermissionRequired {
            completion(status);
            return None;
        }
        let (flow_id, created) = {
            let mut state = lock_state(&self.inner);
            if let Some(flow) = state.prepare_flow.as_mut() {
                flow.waiters.push(completion);
                (flow.id, false)
            } else {
                state.next_prepare_id = state.next_prepare_id.wrapping_add(1);
                let flow_id = state.next_prepare_id;
                let timer = schedule_prepare_timeout(
                    &self.inner,
                    self.inner.timeouts.prepare_wait,
                    flow_id,
                );
                state.prepare_flow = Some(PrepareFlow {
                    id: flow_id,
                    _timer: timer,
                    waiters: vec![completion],
                });
                (flow_id, true)
            }
        };
        if created {
            let weak = Arc::downgrade(&self.inner);
            self.inner.backend.request_access(
                locale,
                Box::new(move |status| {
                    let Some(inner) = weak.upgrade() else {
                        return;
                    };
                    let waiters = {
                        let mut state = lock_state(&inner);
                        let is_current = state
                            .prepare_flow
                            .as_ref()
                            .is_some_and(|flow| flow.id == flow_id);
                        if !is_current {
                            // Late callback from an expired/superseded flow: never take
                            // or wake a newer batch and never trigger another prompt.
                            return;
                        }
                        state.prepare_flow.take().map(|flow| flow.waiters)
                    };
                    if let Some(waiters) = waiters {
                        for waiter in waiters {
                            waiter(status);
                        }
                    }
                }),
            );
        }
        Some(flow_id)
    }

    /// Safety net for the command-level answer guard: releases the pending
    /// permission flow only when its generation still matches `flow_id`. A
    /// late expiry from an old command can never clear or wake a newer flow.
    pub(crate) fn expire_prepare_flow(&self, flow_id: u64) -> bool {
        let waiters = {
            let mut state = lock_state(&self.inner);
            let is_current = state
                .prepare_flow
                .as_ref()
                .is_some_and(|flow| flow.id == flow_id);
            if !is_current {
                return false;
            }
            state.prepare_flow.take().map(|flow| flow.waiters)
        };
        if let Some(waiters) = waiters {
            for waiter in waiters {
                waiter(DictationStatus::Unavailable);
            }
        }
        true
    }

    pub(crate) fn start(
        &self,
        session_id: &str,
        source_label: &str,
        locale: &str,
        focus_epoch: u64,
        sink: EventSink,
    ) -> Result<(), DictationError> {
        if !is_valid_session_id(session_id) {
            return Err(DictationError::Failed);
        }
        if !is_plausible_bcp47_locale(locale) {
            return Err(DictationError::Unsupported);
        }
        // start never prompts: an unauthorized or unsupported request is
        // rejected up front, and the native backend re-checks the same
        // conditions before touching the microphone.
        if let Some(error) = self.inner.backend.status(locale).to_error() {
            return Err(error);
        }

        let token;
        let start_deadline;
        let worker_cancel;
        {
            let mut state = lock_state(&self.inner);
            // A previous native startup may still be in flight or a previous
            // session's hardware cancel/release may still be running. Never
            // overlap native hardware operations across sessions.
            if state.startup_busy || state.active.is_some() || state.cleanup_in_flight > 0 {
                return Err(DictationError::Busy);
            }
            let current_epoch = state.focus_epochs.get(source_label).copied().unwrap_or(0);
            if current_epoch != focus_epoch {
                // The window lost focus after the command verified it was
                // foreground but before this session could be registered.
                return Err(DictationError::Cancelled);
            }
            token = self.inner.next_token.fetch_add(1, Ordering::SeqCst) + 1;
            let hard_timer = schedule_timeout(
                &self.inner,
                self.inner.timeouts.hard,
                token,
                TimerKind::Hard,
            );
            let start_cancel = StartCancelSignal::new();
            worker_cancel = start_cancel.clone();
            state.startup_busy = true;
            state.session_targets_by_token.insert(
                token,
                SessionNotificationTarget {
                    session_id: session_id.to_owned(),
                    sink: Arc::clone(&sink),
                },
            );
            state.active = Some(ActiveSession {
                token,
                session_id: session_id.to_owned(),
                source_label: source_label.to_owned(),
                sink,
                phase: Phase::Starting,
                start_abort: None,
                start_result: None,
                start_cancel,
                pending_stop: false,
                last_partial: None,
                pending_events: Vec::new(),
                start_epoch: focus_epoch,
                _hard_timer: Some(hard_timer),
                final_timer: None,
            });
            start_deadline = Instant::now() + self.inner.timeouts.hard;
        }

        let weak = Arc::downgrade(&self.inner);
        let emitter: EventEmitter = Arc::new(move |event_token, event| {
            if let Some(inner) = weak.upgrade() {
                ServiceInner::<B>::handle_native_event(&inner, event_token, event);
            }
        });
        let worker_inner = Arc::clone(&self.inner);
        let worker_locale = locale.to_owned();
        let spawn_result = std::thread::Builder::new()
            .name("inkpoint-dictation-start".to_string())
            .spawn(move || {
                ServiceInner::<B>::run_native_start(
                    worker_inner,
                    token,
                    worker_locale,
                    worker_cancel,
                    emitter,
                );
            });
        if spawn_result.is_err() {
            let mut state = lock_state(&self.inner);
            if state
                .active
                .as_ref()
                .is_some_and(|session| session.token == token)
            {
                let _ = state.active.take();
            }
            confirm_token_stopped_locked(&mut state, token);
            state.startup_busy = false;
            self.inner.start_cv.notify_all();
            self.drain();
            return Err(DictationError::Failed);
        }

        let mut cleanup_token: Option<u64> = None;
        let mut abort_code: Option<DictationError> = None;
        let mut pending_stop = false;
        let mut replay: Vec<NativeEvent> = Vec::new();
        let mut replay_terminal = false;
        let mut listen_sink: Option<EventSink> = None;
        let mut running = false;

        {
            let mut state = lock_state(&self.inner);
            let mut final_result: Option<Result<(), DictationError>> = None;
            loop {
                let session = match state.active.as_ref() {
                    Some(session) if session.token == token && session.phase == Phase::Starting => {
                        session
                    }
                    _ => {
                        // The startup was logically abandoned (for example by
                        // shutdown). The native worker owns any later cleanup.
                        abort_code = Some(DictationError::Cancelled);
                        break;
                    }
                };
                if let Some(code) = session.start_abort {
                    abort_code = Some(code);
                    break;
                }
                if let Some(result) = session.start_result {
                    final_result = Some(result);
                    break;
                }
                let now = Instant::now();
                if now >= start_deadline {
                    let session = state.active.as_mut().expect("active token checked");
                    request_start_abort(session, DictationError::Timeout);
                    abort_code = Some(DictationError::Timeout);
                    break;
                }
                let wait = start_deadline.saturating_duration_since(now);
                let (guard, _) = self
                    .inner
                    .start_cv
                    .wait_timeout(state, wait)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                state = guard;
            }

            if abort_code.is_some() {
                let session = state.active.take();
                let known_result = session.and_then(|session| session.start_result);
                match known_result {
                    Some(Ok(())) => {
                        // Native start already succeeded and returned; the
                        // caller now owns cancelling and releasing it.
                        state.cleanup_in_flight += 1;
                        cleanup_token = Some(token);
                    }
                    Some(Err(_)) => {
                        // Native start failed on its own after native cleanup;
                        // nothing to cancel, and stop retries may now confirm.
                        confirm_token_stopped_locked(&mut state, token);
                        state.startup_busy = false;
                    }
                    None => {
                        // The worker is still in flight; it will see the removed
                        // session on return, cancel any late success, and clear
                        // the startup barrier.
                    }
                }
            } else if let Some(result) = final_result {
                match result {
                    Err(error) => {
                        let session = state.active.take();
                        let code = session
                            .and_then(|session| session.start_abort)
                            .unwrap_or(error);
                        confirm_token_stopped_locked(&mut state, token);
                        state.startup_busy = false;
                        abort_code = Some(code);
                    }
                    Ok(()) => {
                        let current_epoch = {
                            let session = state.active.as_ref().expect("active token checked");
                            state
                                .focus_epochs
                                .get(&session.source_label)
                                .copied()
                                .unwrap_or(0)
                        };
                        let session = state.active.as_mut().expect("active token checked");
                        if let Some(abort) = session.start_abort.take() {
                            let _ = state.active.take();
                            state.cleanup_in_flight += 1;
                            abort_code = Some(abort);
                            cleanup_token = Some(token);
                        } else if current_epoch != session.start_epoch {
                            let _ = state.active.take();
                            state.cleanup_in_flight += 1;
                            abort_code = Some(DictationError::Cancelled);
                            cleanup_token = Some(token);
                        } else {
                            session.phase = Phase::Running;
                            listen_sink = Some(Arc::clone(&session.sink));
                            replay = std::mem::take(&mut session.pending_events);
                            pending_stop = session.pending_stop;
                            running = true;
                            state.startup_busy = false;
                        }
                    }
                }
            }

            if let Some(sink) = listen_sink {
                push_outbound(&mut state, &sink, DictationEvent::Listening);
            }

            if running && abort_code.is_none() {
                for event in replay {
                    if apply_native_event_locked(&mut state, token, event).is_some() {
                        replay_terminal = true;
                    }
                }
            }

            if replay_terminal {
                // The session was consumed by a terminal event during replay;
                // hold the startup barrier until the native handle is cancelled.
                state.startup_busy = true;
                cleanup_token = Some(token);
            }
        }

        if let Some(token) = cleanup_token {
            ServiceInner::<B>::release_session(&self.inner, token);
            let mut state = lock_state(&self.inner);
            state.startup_busy = false;
            self.inner.start_cv.notify_all();
        }
        if let Some(code) = abort_code {
            self.drain();
            return Err(code);
        }
        if replay_terminal {
            self.drain();
            return Ok(());
        }

        self.drain();
        if pending_stop {
            // `stop(false)` arrived while native start was in flight: capture is
            // stopped now and the session awaits its final result.
            self.stop_capture_for_token(token);
        }
        Ok(())
    }

    fn stop_capture_for_token(&self, token: u64) -> bool {
        let scheduled = {
            let mut state = lock_state(&self.inner);
            let Some(session) = state.active.as_mut() else {
                return false;
            };
            if session.token != token || session.phase != Phase::Running {
                return false;
            }
            session.phase = Phase::Finishing;
            let final_timer = schedule_timeout(
                &self.inner,
                self.inner.timeouts.finalization,
                token,
                TimerKind::Finalization,
            );
            session.final_timer = Some(final_timer);
            true
        };
        if scheduled {
            self.inner.backend.stop_capture(token);
            {
                let mut state = lock_state(&self.inner);
                confirm_token_stopped_locked(&mut state, token);
            }
            self.drain();
        }
        scheduled
    }

    /// Requests native stop/cancel and reports whether native capture cleanup
    /// for this exact session is confirmed complete.
    ///
    /// `true` is returned only after the native stop/cancel call for this
    /// session returned (or a prior call already confirmed it). Pending startup
    /// aborts, no-op retries still waiting on the first stop call, and unknown
    /// session ids return `false` so callers never unmute on a misleading
    /// idempotent success.
    pub(crate) fn stop(
        &self,
        session_id: &str,
        source_label: &str,
        cancel: bool,
    ) -> Result<bool, DictationError> {
        let mut stop_token: Option<u64> = None;
        let mut cancel_token: Option<u64> = None;
        let mut wake_start = false;
        let mut confirmed = false;
        {
            let mut state = lock_state(&self.inner);
            let active = state.active.as_ref().map(|session| {
                (
                    session.session_id == session_id,
                    session.source_label != source_label,
                    session.phase,
                )
            });
            match active {
                Some((true, true, _)) => return Err(DictationError::Failed),
                Some((true, false, Phase::Starting)) => {
                    let session = state.active.as_mut().expect("active session");
                    if cancel {
                        request_start_abort(session, DictationError::Cancelled);
                        wake_start = true;
                    } else {
                        session.pending_stop = true;
                    }
                }
                Some((true, false, Phase::Running)) => {
                    if cancel {
                        let session = state.active.take().expect("active session");
                        state.cleanup_in_flight += 1;
                        push_outbound(
                            &mut state,
                            &session.sink,
                            DictationEvent::Error {
                                code: DictationError::Cancelled.as_str(),
                            },
                        );
                        cancel_token = Some(session.token);
                    } else {
                        let token = state.active.as_ref().expect("active session").token;
                        let final_timer = schedule_timeout(
                            &self.inner,
                            self.inner.timeouts.finalization,
                            token,
                            TimerKind::Finalization,
                        );
                        let session = state.active.as_mut().expect("active session");
                        session.phase = Phase::Finishing;
                        session.final_timer = Some(final_timer);
                        stop_token = Some(session.token);
                    }
                }
                Some((true, false, Phase::Finishing)) => {
                    if cancel {
                        let session = state.active.take().expect("active session");
                        state.cleanup_in_flight += 1;
                        push_outbound(
                            &mut state,
                            &session.sink,
                            DictationEvent::Error {
                                code: DictationError::Cancelled.as_str(),
                            },
                        );
                        cancel_token = Some(session.token);
                    } else {
                        // Repeated non-cancel stop while the first stop may still
                        // be in flight: only report confirmation if native cleanup
                        // has already returned; never re-stop or pretend it
                        // succeeded.
                        confirmed = state.stopped_session_ids.contains(session_id);
                    }
                }
                Some((false, _, _)) | None => {
                    // Unknown/stale session ids are idempotent and must never
                    // disturb a newer active session. Report true only when
                    // this exact session already has confirmed native cleanup.
                    confirmed = state.stopped_session_ids.contains(session_id);
                }
            }
        }
        if wake_start {
            self.inner.start_cv.notify_all();
        }
        if let Some(token) = stop_token {
            self.inner.backend.stop_capture(token);
            let mut state = lock_state(&self.inner);
            confirm_token_stopped_locked(&mut state, token);
            confirmed = true;
        }
        if let Some(token) = cancel_token {
            ServiceInner::<B>::release_session(&self.inner, token);
            confirmed = true;
        }
        self.drain();
        Ok(confirmed)
    }

    /// Returns the subset of requested session ids whose native cleanup is
    /// confirmed stopped. Pure status query; never stops, starts or records.
    pub(crate) fn confirm_stopped(&self, session_ids: &[String]) -> Vec<String> {
        let state = lock_state(&self.inner);
        let mut seen = HashSet::new();
        let mut confirmed = Vec::new();
        for session_id in session_ids.iter().take(128) {
            if state.stopped_session_ids.contains(session_id) && seen.insert(session_id) {
                confirmed.push(session_id.clone());
            }
        }
        confirmed
    }

    /// Cancels an active session owned by `source_label` (window focus loss,
    /// window destruction). Sessions owned by other windows are untouched.
    ///
    /// 非 macOS 的窗口事件处理不挂载取消监听（stub 也没有活动会话），
    /// 因此该方法在非 macOS 库目标仅由测试调用。
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn cancel_for_source(&self, source_label: &str) {
        let mut cancel_token: Option<u64> = None;
        let mut wake_start = false;
        {
            let mut state = lock_state(&self.inner);
            // Bump the generation unconditionally so a start that has verified
            // focus but not yet registered its session cannot open the mic.
            let epoch = state
                .focus_epochs
                .entry(source_label.to_owned())
                .or_insert(0);
            *epoch = epoch.wrapping_add(1);
            let matches = state
                .active
                .as_ref()
                .is_some_and(|session| session.source_label == source_label);
            if matches {
                let phase = state.active.as_ref().expect("active session").phase;
                if phase == Phase::Starting {
                    let session = state.active.as_mut().expect("active session");
                    request_start_abort(session, DictationError::Cancelled);
                    wake_start = true;
                } else {
                    let session = state.active.take().expect("active session");
                    state.cleanup_in_flight += 1;
                    push_outbound(
                        &mut state,
                        &session.sink,
                        DictationEvent::Error {
                            code: DictationError::Cancelled.as_str(),
                        },
                    );
                    cancel_token = Some(session.token);
                }
            }
        }
        if wake_start {
            self.inner.start_cv.notify_all();
        }
        if let Some(token) = cancel_token {
            ServiceInner::<B>::release_session(&self.inner, token);
        }
        self.drain();
    }

    /// Stops any active capture during application shutdown without emitting
    /// events to a closing webview.
    pub(crate) fn shutdown(&self) {
        let mut cancel_token: Option<u64> = None;
        let mut wake_start = false;
        let prepare_waiters = {
            let mut state = lock_state(&self.inner);
            let prepare_waiters = state.prepare_flow.take().map(|flow| flow.waiters);
            if let Some(session) = state.active.as_mut() {
                if session.phase == Phase::Starting {
                    request_start_abort(session, DictationError::Cancelled);
                    wake_start = true;
                } else {
                    let session = state.active.take().expect("active session");
                    state.cleanup_in_flight += 1;
                    cancel_token = Some(session.token);
                }
            }
            prepare_waiters
        };
        if wake_start {
            self.inner.start_cv.notify_all();
        }
        if let Some(token) = cancel_token {
            ServiceInner::<B>::release_session(&self.inner, token);
        }
        self.drain();
        if let Some(waiters) = prepare_waiters {
            for waiter in waiters {
                waiter(DictationStatus::Unavailable);
            }
        }
    }
}
