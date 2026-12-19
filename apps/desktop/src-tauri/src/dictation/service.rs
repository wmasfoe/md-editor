use std::{
    collections::{HashMap, VecDeque},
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

pub(crate) type PrepareCompletion = Box<dyn FnOnce(DictationStatus) + Send + 'static>;
pub(crate) type EventSink = Arc<dyn Fn(DictationEvent) + Send + Sync + 'static>;
/// Native backends invoke this with the owning session token; the service
/// rejects events from stale tokens so late callbacks cannot affect a newer
/// session.
pub(crate) type EventEmitter = Arc<dyn Fn(u64, NativeEvent) + Send + Sync + 'static>;

/// Narrow contract between the dictation state machine and the platform
/// speech backend. Production uses the macOS ObjC bridge; tests use a mock.
pub(crate) trait Backend: Send + Sync + 'static {
    fn status(&self, locale: &str) -> DictationStatus;
    fn request_access(&self, completion: PrepareCompletion);
    fn start(&self, token: u64, locale: &str, emitter: EventEmitter) -> Result<(), DictationError>;
    fn stop_capture(&self, token: u64);
    fn cancel(&self, token: u64);
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Timeouts {
    pub hard: Duration,
    pub finalization: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            hard: Duration::from_secs(60),
            finalization: Duration::from_secs(5),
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

struct ServiceState {
    active: Option<ActiveSession>,
    prepare_waiters: Option<Vec<PrepareCompletion>>,
    outbox: VecDeque<Outbound>,
    /// Per-window focus-loss generation counter.
    focus_epochs: HashMap<String, u64>,
}

struct ServiceInner<B: Backend> {
    backend: B,
    state: Mutex<ServiceState>,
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

impl<B: Backend> ServiceInner<B> {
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

    fn handle_native_event(inner: &Arc<Self>, token: u64, event: NativeEvent) {
        let cleanup = {
            let mut state = lock_state(inner);
            apply_native_event_locked(&mut state, token, event)
        };
        if let Some(token) = cleanup {
            inner.backend.cancel(token);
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
                    if session.start_abort.is_none() {
                        session.start_abort = Some(DictationError::Timeout);
                    }
                    None
                }
                Phase::Running | Phase::Finishing => {
                    let session = state.active.take().expect("active session");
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
            inner.backend.cancel(token);
        }
        Self::drain_outbox(inner);
    }
}

impl<B: Backend> DictationService<B> {
    pub(crate) fn new(backend: B, timeouts: Timeouts) -> Self {
        Self {
            inner: Arc::new(ServiceInner {
                backend,
                state: Mutex::new(ServiceState {
                    active: None,
                    prepare_waiters: None,
                    outbox: VecDeque::new(),
                    focus_epochs: HashMap::new(),
                }),
                drain_lock: Mutex::new(()),
                timeouts,
                next_token: AtomicU64::new(0),
            }),
        }
    }

    fn drain(&self) {
        ServiceInner::<B>::drain_outbox(&self.inner);
    }

    /// Returns the current focus-loss generation for a window label. Commands
    /// capture this before verifying the window is focused, then pass it to
    /// `start`, so a blur that lands while the start task is being scheduled is
    /// still observed and the session is cancelled instead of opening the mic.
    pub(crate) fn focus_epoch(&self, source_label: &str) -> u64 {
        let state = lock_state(&self.inner);
        state.focus_epochs.get(source_label).copied().unwrap_or(0)
    }

    /// Checks capability/permissions without prompting. When `request_access`
    /// is true and the status is `permissionRequired`, coalesces concurrent
    /// callers into one sequential native permission request.
    pub(crate) fn prepare(
        &self,
        locale: &str,
        request_access: bool,
        completion: PrepareCompletion,
    ) {
        if !is_plausible_bcp47_locale(locale) {
            completion(DictationStatus::Unsupported);
            return;
        }
        let status = self.inner.backend.status(locale);
        if !request_access || status != DictationStatus::PermissionRequired {
            completion(status);
            return;
        }
        let start_flow = {
            let mut state = lock_state(&self.inner);
            match state.prepare_waiters.as_mut() {
                Some(waiters) => {
                    waiters.push(completion);
                    false
                }
                None => {
                    state.prepare_waiters = Some(vec![completion]);
                    true
                }
            }
        };
        if !start_flow {
            return;
        }
        let weak = Arc::downgrade(&self.inner);
        self.inner.backend.request_access(Box::new(move |status| {
            let Some(inner) = weak.upgrade() else {
                return;
            };
            let waiters = {
                let mut state = lock_state(&inner);
                state.prepare_waiters.take()
            };
            if let Some(waiters) = waiters {
                for waiter in waiters {
                    waiter(status);
                }
            }
        }));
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
        let token = self.inner.next_token.fetch_add(1, Ordering::SeqCst) + 1;
        let hard_timer = schedule_timeout(
            &self.inner,
            self.inner.timeouts.hard,
            token,
            TimerKind::Hard,
        );
        {
            let mut state = lock_state(&self.inner);
            if state.active.is_some() {
                return Err(DictationError::Busy);
            }
            let current_epoch = state.focus_epochs.get(source_label).copied().unwrap_or(0);
            if current_epoch != focus_epoch {
                // The window lost focus after the command verified it was
                // foreground but before this session could be registered.
                return Err(DictationError::Cancelled);
            }
            state.active = Some(ActiveSession {
                token,
                session_id: session_id.to_owned(),
                source_label: source_label.to_owned(),
                sink,
                phase: Phase::Starting,
                start_abort: None,
                pending_stop: false,
                last_partial: None,
                pending_events: Vec::new(),
                start_epoch: focus_epoch,
                _hard_timer: Some(hard_timer),
                final_timer: None,
            });
        }

        let weak = Arc::downgrade(&self.inner);
        let emitter: EventEmitter = Arc::new(move |event_token, event| {
            if let Some(inner) = weak.upgrade() {
                ServiceInner::<B>::handle_native_event(&inner, event_token, event);
            }
        });
        let start_result = self.inner.backend.start(token, locale, emitter);

        let mut cleanup_cancel = false;
        let mut abort_code: Option<DictationError> = None;
        let mut pending_stop = false;
        let mut replay: Vec<NativeEvent> = Vec::new();
        let mut replay_terminal = false;
        let mut listen_sink: Option<EventSink> = None;
        let mut running = false;

        {
            let mut state = lock_state(&self.inner);
            let token_matches = state
                .active
                .as_ref()
                .is_some_and(|session| session.token == token);
            if !token_matches {
                // Shutdown removed the starting session while the native start
                // was in flight. Release the native handle once it exists.
                cleanup_cancel = true;
                abort_code = Some(DictationError::Cancelled);
            } else if let Err(error) = start_result {
                let session = state.active.take().expect("active token checked");
                abort_code = Some(session.start_abort.unwrap_or(error));
            } else {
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
                    cleanup_cancel = true;
                    abort_code = Some(abort);
                } else if current_epoch != session.start_epoch {
                    // Focus was lost while native startup was in flight.
                    cleanup_cancel = true;
                    abort_code = Some(DictationError::Cancelled);
                } else {
                    session.phase = Phase::Running;
                    listen_sink = Some(Arc::clone(&session.sink));
                    replay = std::mem::take(&mut session.pending_events);
                    pending_stop = session.pending_stop;
                    running = true;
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

            if abort_code.is_some() {
                // Dropping the session cancels its timers.
                let _ = state.active.take();
            }
        }

        if cleanup_cancel {
            self.inner.backend.cancel(token);
            self.drain();
            return Err(abort_code.unwrap_or(DictationError::Cancelled));
        }
        if let Some(error) = abort_code {
            // Native start failed; it owns its own cleanup and context release.
            self.drain();
            return Err(error);
        }
        if replay_terminal {
            self.inner.backend.cancel(token);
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
        }
        scheduled
    }

    pub(crate) fn stop(
        &self,
        session_id: &str,
        source_label: &str,
        cancel: bool,
    ) -> Result<(), DictationError> {
        let mut stop_token: Option<u64> = None;
        let mut cancel_token: Option<u64> = None;
        {
            let mut state = lock_state(&self.inner);
            let (matches_id, source_mismatch, phase) = match state.active.as_ref() {
                Some(session) => (
                    session.session_id == session_id,
                    session.source_label != source_label,
                    session.phase,
                ),
                None => (false, false, Phase::Running),
            };
            if matches_id {
                if source_mismatch {
                    return Err(DictationError::Failed);
                }
                match (phase, cancel) {
                    (Phase::Starting, true) => {
                        let session = state.active.as_mut().expect("active session");
                        if session.start_abort.is_none() {
                            session.start_abort = Some(DictationError::Cancelled);
                        }
                    }
                    (Phase::Starting, false) => {
                        state.active.as_mut().expect("active session").pending_stop = true;
                    }
                    (Phase::Running, false) => {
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
                    (Phase::Running, true) | (Phase::Finishing, true) => {
                        let session = state.active.take().expect("active session");
                        push_outbound(
                            &mut state,
                            &session.sink,
                            DictationEvent::Error {
                                code: DictationError::Cancelled.as_str(),
                            },
                        );
                        cancel_token = Some(session.token);
                    }
                    (Phase::Finishing, false) => {
                        // Repeated stop while waiting for final is a no-op.
                    }
                }
            }
            // Unknown/stale session ids are idempotent no-ops and must never
            // disturb a newer active session.
        }
        if let Some(token) = stop_token {
            self.inner.backend.stop_capture(token);
        }
        if let Some(token) = cancel_token {
            self.inner.backend.cancel(token);
        }
        self.drain();
        Ok(())
    }

    /// Cancels an active session owned by `source_label` (window focus loss,
    /// window destruction). Sessions owned by other windows are untouched.
    pub(crate) fn cancel_for_source(&self, source_label: &str) {
        let mut cancel_token: Option<u64> = None;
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
                    if session.start_abort.is_none() {
                        session.start_abort = Some(DictationError::Cancelled);
                    }
                } else {
                    let session = state.active.take().expect("active session");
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
        if let Some(token) = cancel_token {
            self.inner.backend.cancel(token);
        }
        self.drain();
    }

    /// Stops any active capture during application shutdown without emitting
    /// events to a closing webview.
    pub(crate) fn shutdown(&self) {
        let mut cancel_token: Option<u64> = None;
        {
            let mut state = lock_state(&self.inner);
            state.prepare_waiters = None;
            if let Some(session) = state.active.as_ref() {
                if session.phase == Phase::Starting {
                    let _ = state.active.take();
                } else {
                    let session = state.active.take().expect("active session");
                    cancel_token = Some(session.token);
                }
            }
        }
        if let Some(token) = cancel_token {
            self.inner.backend.cancel(token);
        }
    }
}
