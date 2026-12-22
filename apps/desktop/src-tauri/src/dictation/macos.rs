use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, CString},
    os::raw::{c_char, c_int, c_void},
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, MutexGuard,
    },
    thread::ThreadId,
    time::Duration,
};

use super::service::{
    Backend, EventEmitter, PrepareCompletion, ResourceProgressSink, StartCancelSignal,
};
use super::types::{
    DictationError, DictationStatus, DictationSystemSettingsTarget, NativeEvent,
    TranscriptionSegment,
};

const NATIVE_STATUS_READY: i32 = 0;
const NATIVE_EVENT_LEVEL: i32 = 1;
const NATIVE_EVENT_PARTIAL: i32 = 2;
const NATIVE_EVENT_FINAL: i32 = 3;
const NATIVE_EVENT_ERROR: i32 = 4;

#[repr(C)]
#[derive(Clone, Copy)]
struct NativeSegment {
    utf16_offset: i64,
    timestamp: f64,
    duration: f64,
}

#[repr(C)]
struct NativeSessionHandle {
    _private: [u8; 0],
}

type NativeEventCallback = extern "C" fn(
    context: *mut c_void,
    token: u64,
    event_type: i32,
    text_utf8: *const c_char,
    level: f64,
    code: i32,
    segments: *const NativeSegment,
    segment_count: usize,
);

type NativeDestroyCallback = extern "C" fn(context: *mut c_void);
type NativePrepareCallback = extern "C" fn(context: *mut c_void, status: i32);
type NativeCancelProbe = extern "C" fn(context: *mut c_void) -> c_int;
type NativeResourceProgressCallback =
    extern "C" fn(context: *mut c_void, fraction: f64, has_fraction: i32);

extern "C" {
    fn ink_dictation_status(locale_utf8: *const c_char) -> c_int;
    fn ink_dictation_request_access(
        locale_utf8: *const c_char,
        callback: NativePrepareCallback,
        context: *mut c_void,
    );
    fn ink_dictation_download_resources(
        request_id: u64,
        locale_utf8: *const c_char,
        timeout_ms: i64,
        progress_callback: NativeResourceProgressCallback,
        progress_destroy: NativeDestroyCallback,
        context: *mut c_void,
    ) -> c_int;
    fn ink_dictation_cancel_resource_download(request_id: u64) -> c_int;
    fn ink_dictation_start(
        token: u64,
        locale_utf8: *const c_char,
        event_callback: NativeEventCallback,
        destroy_callback: NativeDestroyCallback,
        context: *mut c_void,
        cancel_probe: NativeCancelProbe,
        cancel_context: *mut c_void,
        out_handle: *mut *mut NativeSessionHandle,
    ) -> c_int;
    fn ink_dictation_stop_capture(session: *mut NativeSessionHandle);
    fn ink_dictation_cancel(session: *mut NativeSessionHandle);
    fn ink_dictation_release(session: *mut NativeSessionHandle);
    fn ink_dictation_open_system_settings(target: c_int) -> c_int;
}

/// Opens the native System Settings pane for a whitelisted target. The ObjC
/// bridge walks its fixed candidate URL list; a non-zero result means every
/// candidate failed to open.
pub(crate) fn open_system_settings(
    target: DictationSystemSettingsTarget,
) -> Result<(), DictationError> {
    let result = unsafe { ink_dictation_open_system_settings(target.native_code()) };
    if result == 0 {
        Ok(())
    } else {
        Err(DictationError::Failed)
    }
}

struct PrepareContext {
    completion: Option<PrepareCompletion>,
}

struct SessionContext {
    emitter: EventEmitter,
}

struct SessionHandle {
    raw: *mut NativeSessionHandle,
}

extern "C" fn start_cancel_probe(context: *mut c_void) -> c_int {
    if context.is_null() {
        return 0;
    }
    let flag = unsafe { &*(context as *const AtomicBool) };
    i32::from(flag.load(Ordering::SeqCst))
}

/// Reentrant mutual exclusion for native hardware operations (`start`,
/// `stop_capture`, `cancel` + `release`). Different sessions/threads are
/// serialized so old cancel/release and a new start never overlap. The same
/// thread may re-enter (for example a synchronous callback triggered while
/// `start` holds the lock); a re-entrant `cancel` then just records the pending
/// cancellation instead of deadlocking on a non-reentrant mutex.
struct HardwareOpsLockState {
    owner: Option<ThreadId>,
    depth: usize,
}

struct HardwareOpsLock {
    state: Mutex<HardwareOpsLockState>,
    available: Condvar,
}

impl HardwareOpsLock {
    fn new() -> Self {
        Self {
            state: Mutex::new(HardwareOpsLockState {
                owner: None,
                depth: 0,
            }),
            available: Condvar::new(),
        }
    }

    fn lock(&self) -> HardwareOpsGuard<'_> {
        let me = std::thread::current().id();
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        loop {
            match state.owner.as_ref() {
                None => {
                    state.owner = Some(me);
                    state.depth = 1;
                    break;
                }
                Some(owner) if owner == &me => {
                    state.depth += 1;
                    break;
                }
                Some(_) => {
                    state = self
                        .available
                        .wait(state)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                }
            }
        }
        HardwareOpsGuard { lock: self }
    }
}

struct HardwareOpsGuard<'a> {
    lock: &'a HardwareOpsLock,
}

impl Drop for HardwareOpsGuard<'_> {
    fn drop(&mut self) {
        let mut state = self
            .lock
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.depth = state.depth.saturating_sub(1);
        if state.depth == 0 {
            state.owner = None;
            self.lock.available.notify_all();
        }
    }
}

// The native controller serializes its own state on a private serial queue and
// ObjC ARC retains it while callbacks are in flight. The opaque pointer is safe
// to pass between Rust threads while an Arc keeps it alive.
unsafe impl Send for SessionHandle {}
unsafe impl Sync for SessionHandle {}

impl Drop for SessionHandle {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe {
                ink_dictation_release(self.raw);
            }
            self.raw = ptr::null_mut();
        }
    }
}

#[derive(Default)]
struct NativeBackendState {
    handles: HashMap<u64, Arc<SessionHandle>>,
    /// Token was cancelled while its native `start` call was still in flight;
    /// a late successful start must cancel/release itself before exposing a
    /// handle, so a timed-out/cancelled startup can never keep capturing.
    cancel_before_handle: HashSet<u64>,
}

pub(crate) struct NativeBackend {
    /// Serializes native start, stop_capture, cancel and release calls.
    ops: HardwareOpsLock,
    state: Mutex<NativeBackendState>,
}

impl NativeBackend {
    pub(crate) fn new() -> Self {
        Self {
            ops: HardwareOpsLock::new(),
            state: Mutex::new(NativeBackendState::default()),
        }
    }

    fn lock_state(&self) -> MutexGuard<'_, NativeBackendState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for NativeBackend {
    fn drop(&mut self) {
        let handles: Vec<Arc<SessionHandle>> = {
            let mut state = self.lock_state();
            state.handles.drain().map(|(_, handle)| handle).collect()
        };
        if !handles.is_empty() {
            let _ops = self.ops.lock();
            drop(handles);
        }
    }
}

extern "C" fn prepare_callback(context: *mut c_void, status: i32) {
    if context.is_null() {
        return;
    }
    let context = unsafe { Box::from_raw(context as *mut PrepareContext) };
    if let Some(completion) = context.completion {
        completion(DictationStatus::from_native_code(status));
    }
}

/// Heap-owned context transferred to native resource download. Native owns the
/// initial strong reference and must invoke `resource_progress_destroy`
/// exactly once after no progress callback can still run (including callbacks
/// that outlive a timed-out/cancelled FFI return).
struct ResourceProgressContext {
    sink: ResourceProgressSink,
}

extern "C" fn resource_progress_callback(context: *mut c_void, fraction: f64, has_fraction: i32) {
    if context.is_null() {
        return;
    }
    // SAFETY: ownership is held by the native bridge until it calls
    // `resource_progress_destroy` after the final callback returns.
    let progress = unsafe { &*(context as *const ResourceProgressContext) };
    let value = if has_fraction != 0 && fraction.is_finite() {
        Some(fraction.clamp(0.0, 1.0))
    } else {
        None
    };
    (progress.sink)(value);
}

extern "C" fn resource_progress_destroy(context: *mut c_void) {
    if context.is_null() {
        return;
    }
    // SAFETY: native calls this exactly once with the pointer returned by the
    // matching `Arc::into_raw` in `NativeBackend::download_resources`.
    unsafe {
        drop(Arc::from_raw(context as *const ResourceProgressContext));
    }
}

extern "C" fn destroy_callback(context: *mut c_void) {
    if context.is_null() {
        return;
    }
    unsafe {
        drop(Arc::from_raw(context as *const SessionContext));
    }
}

fn string_from_c(pointer: *const c_char) -> String {
    if pointer.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(pointer) }
        .to_string_lossy()
        .into_owned()
}

extern "C" fn event_callback(
    context: *mut c_void,
    token: u64,
    event_type: i32,
    text_utf8: *const c_char,
    level: f64,
    code: i32,
    segments: *const NativeSegment,
    segment_count: usize,
) {
    if context.is_null() {
        return;
    }
    // Take a temporary strong reference for the duration of the callback so a
    // concurrent destroy (session release) can never free the context while we
    // are dispatching an event.
    unsafe {
        Arc::increment_strong_count(context as *const SessionContext);
    }
    let context = unsafe { Arc::from_raw(context as *const SessionContext) };
    let event = match event_type {
        NATIVE_EVENT_LEVEL => NativeEvent::Level(level),
        NATIVE_EVENT_PARTIAL => NativeEvent::Partial(string_from_c(text_utf8)),
        NATIVE_EVENT_FINAL => {
            let text = string_from_c(text_utf8);
            let mut parsed = Vec::new();
            if !segments.is_null() && segment_count > 0 {
                let count = segment_count.min(65_536);
                let slice = unsafe { std::slice::from_raw_parts(segments, count) };
                parsed.reserve(slice.len());
                for segment in slice {
                    let offset = if segment.utf16_offset < 0 {
                        0
                    } else {
                        segment.utf16_offset as usize
                    };
                    parsed.push(TranscriptionSegment {
                        utf16_offset: offset,
                        timestamp: segment.timestamp,
                        duration: segment.duration,
                    });
                }
            }
            NativeEvent::Final {
                text,
                segments: parsed,
            }
        }
        NATIVE_EVENT_ERROR => NativeEvent::Error(DictationError::from_native_code(code)),
        _ => return,
    };
    (context.emitter)(token, event);
}

impl Backend for NativeBackend {
    fn status(&self, locale: &str) -> DictationStatus {
        let Ok(locale) = CString::new(locale) else {
            return DictationStatus::Unsupported;
        };
        let code = unsafe { ink_dictation_status(locale.as_ptr()) };
        DictationStatus::from_native_code(code)
    }

    fn request_access(&self, locale: &str, completion: PrepareCompletion) {
        let locale = match CString::new(locale) {
            Ok(locale) => locale,
            Err(_) => {
                completion(DictationStatus::Unsupported);
                return;
            }
        };
        let context = Box::new(PrepareContext {
            completion: Some(completion),
        });
        let context = Box::into_raw(context) as *mut c_void;
        unsafe {
            ink_dictation_request_access(locale.as_ptr(), prepare_callback, context);
        }
    }

    fn download_resources(
        &self,
        request_id: u64,
        locale: &str,
        timeout: Duration,
        progress: ResourceProgressSink,
    ) -> Result<(), DictationError> {
        let locale = CString::new(locale).map_err(|_| DictationError::Unsupported)?;
        let timeout_ms = timeout.as_millis().min(i64::MAX as u128) as i64;
        let context =
            Arc::into_raw(Arc::new(ResourceProgressContext { sink: progress })) as *mut c_void;
        let code = unsafe {
            ink_dictation_download_resources(
                request_id,
                locale.as_ptr(),
                timeout_ms,
                resource_progress_callback,
                resource_progress_destroy,
                context,
            )
        };
        if code == NATIVE_STATUS_READY {
            Ok(())
        } else {
            Err(DictationError::from_native_code(code))
        }
    }

    fn cancel_resource_download(&self, request_id: u64) -> bool {
        let cancelled = unsafe { ink_dictation_cancel_resource_download(request_id) };
        cancelled != 0
    }

    fn start(
        &self,
        token: u64,
        locale: &str,
        cancel: StartCancelSignal,
        emitter: EventEmitter,
    ) -> Result<(), DictationError> {
        let Ok(locale) = CString::new(locale) else {
            return Err(DictationError::Unsupported);
        };
        let _ops = self.ops.lock();
        if cancel.is_cancelled() {
            return Err(DictationError::Cancelled);
        }
        // If cancellation was recorded before the native call even began, do
        // not open a native controller at all.
        if self.lock_state().cancel_before_handle.remove(&token) {
            return Err(DictationError::Cancelled);
        }
        let context = Arc::into_raw(Arc::new(SessionContext { emitter })) as *mut c_void;
        let mut raw_handle: *mut NativeSessionHandle = ptr::null_mut();
        let code = unsafe {
            ink_dictation_start(
                token,
                locale.as_ptr(),
                event_callback,
                destroy_callback,
                context,
                start_cancel_probe,
                cancel.probe_context(),
                &mut raw_handle,
            )
        };
        if code != NATIVE_STATUS_READY {
            // The native bridge owns and destroys context on every failure path.
            self.lock_state().cancel_before_handle.remove(&token);
            return Err(DictationError::from_native_code(code));
        }
        if raw_handle.is_null() {
            self.lock_state().cancel_before_handle.remove(&token);
            return Err(DictationError::Failed);
        }
        let handle = Arc::new(SessionHandle { raw: raw_handle });
        let cancelled_during_start = {
            let mut state = self.lock_state();
            let pending = state.cancel_before_handle.remove(&token);
            if cancel.is_cancelled() || pending {
                true
            } else {
                state.handles.insert(token, Arc::clone(&handle));
                false
            }
        };
        if cancelled_during_start {
            // Cancelled while FFI start was in flight (or probe missed a late
            // signal): release at this safe point under the ops lock without
            // ever exposing the handle to session logic.
            unsafe {
                ink_dictation_cancel(handle.raw);
            }
            drop(handle);
            return Err(DictationError::Cancelled);
        }
        Ok(())
    }

    fn stop_capture(&self, token: u64) {
        let handle = {
            let state = self.lock_state();
            state.handles.get(&token).cloned()
        };
        if let Some(handle) = handle {
            let _ops = self.ops.lock();
            unsafe {
                ink_dictation_stop_capture(handle.raw);
            }
            drop(handle);
        }
    }

    fn cancel(&self, token: u64) {
        let handle = {
            let mut state = self.lock_state();
            if let Some(handle) = state.handles.remove(&token) {
                Some(handle)
            } else {
                // No handle yet: either the native start is still running or
                // this token was already cancelled. Remembering the token lets
                // a late successful start cancel itself at its safe point.
                // This path intentionally does not take `ops` so a synchronous
                // callback re-entering cancel from the start thread cannot
                // deadlock.
                state.cancel_before_handle.insert(token);
                None
            }
        };
        if let Some(handle) = handle {
            let _ops = self.ops.lock();
            unsafe {
                ink_dictation_cancel(handle.raw);
            }
            drop(handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        resource_progress_callback, resource_progress_destroy, HardwareOpsLock,
        ResourceProgressContext,
    };
    use crate::dictation::service::ResourceProgressSink;
    use std::ffi::c_void;
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn hardware_ops_lock_serializes_threads_and_allows_same_thread_reentry() {
        let lock = Arc::new(HardwareOpsLock::new());
        let outer = lock.lock();
        // Same-thread reentry (e.g. synchronous callback during start) must
        // not deadlock.
        let inner = lock.lock();

        let (tx, rx) = mpsc::channel();
        let thread_lock = Arc::clone(&lock);
        let handle = std::thread::spawn(move || {
            let _guard = thread_lock.lock();
            tx.send(()).unwrap();
        });

        assert!(
            rx.recv_timeout(Duration::from_millis(50)).is_err(),
            "another thread must wait while ops lock is held"
        );
        drop(inner);
        assert!(
            rx.recv_timeout(Duration::from_millis(50)).is_err(),
            "nested guard release must not release outer guard"
        );
        drop(outer);
        rx.recv_timeout(Duration::from_secs(2))
            .expect("waiting thread must acquire after full release");
        handle.join().expect("thread must not panic");
    }

    #[test]
    fn progress_context_owns_sink_until_explicit_destroy() {
        let seen: Arc<Mutex<Vec<Option<f64>>>> = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&seen);
        let sink: ResourceProgressSink = Arc::new(move |value| {
            captured.lock().unwrap().push(value);
        });
        let raw = Arc::into_raw(Arc::new(ResourceProgressContext { sink })) as *mut c_void;
        resource_progress_callback(raw, 0.42, 1);
        resource_progress_callback(raw, -1.0, 0);
        resource_progress_destroy(raw);
        let values = seen.lock().unwrap().clone();
        assert_eq!(values, vec![Some(0.42), None]);
    }
}
