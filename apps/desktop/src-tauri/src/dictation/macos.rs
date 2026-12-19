use std::{
    collections::HashMap,
    ffi::{CStr, CString},
    os::raw::{c_char, c_int, c_void},
    ptr,
    sync::{Arc, Mutex},
};

use super::service::{Backend, EventEmitter, PrepareCompletion};
use super::types::{DictationError, DictationStatus, NativeEvent, TranscriptionSegment};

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

extern "C" {
    fn ink_dictation_status(locale_utf8: *const c_char) -> c_int;
    fn ink_dictation_request_access(callback: NativePrepareCallback, context: *mut c_void);
    fn ink_dictation_start(
        token: u64,
        locale_utf8: *const c_char,
        event_callback: NativeEventCallback,
        destroy_callback: NativeDestroyCallback,
        context: *mut c_void,
        out_handle: *mut *mut NativeSessionHandle,
    ) -> c_int;
    fn ink_dictation_stop_capture(session: *mut NativeSessionHandle);
    fn ink_dictation_cancel(session: *mut NativeSessionHandle);
    fn ink_dictation_release(session: *mut NativeSessionHandle);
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

pub(crate) struct NativeBackend {
    handles: Mutex<HashMap<u64, Arc<SessionHandle>>>,
}

impl NativeBackend {
    pub(crate) fn new() -> Self {
        Self {
            handles: Mutex::new(HashMap::new()),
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

    fn request_access(&self, completion: PrepareCompletion) {
        let context = Box::new(PrepareContext {
            completion: Some(completion),
        });
        let context = Box::into_raw(context) as *mut c_void;
        unsafe {
            ink_dictation_request_access(prepare_callback, context);
        }
    }

    fn start(&self, token: u64, locale: &str, emitter: EventEmitter) -> Result<(), DictationError> {
        let Ok(locale) = CString::new(locale) else {
            return Err(DictationError::Unsupported);
        };
        let context = Arc::into_raw(Arc::new(SessionContext { emitter })) as *mut c_void;
        let mut raw_handle: *mut NativeSessionHandle = ptr::null_mut();
        let code = unsafe {
            ink_dictation_start(
                token,
                locale.as_ptr(),
                event_callback,
                destroy_callback,
                context,
                &mut raw_handle,
            )
        };
        if code != NATIVE_STATUS_READY {
            // The native bridge owns and destroys context on every failure path.
            return Err(DictationError::from_native_code(code));
        }
        if raw_handle.is_null() {
            return Err(DictationError::Failed);
        }
        let handle = Arc::new(SessionHandle { raw: raw_handle });
        let mut handles = self
            .handles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        handles.insert(token, handle);
        Ok(())
    }

    fn stop_capture(&self, token: u64) {
        let handle = {
            let handles = self
                .handles
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            handles.get(&token).cloned()
        };
        if let Some(handle) = handle {
            unsafe {
                ink_dictation_stop_capture(handle.raw);
            }
        }
    }

    fn cancel(&self, token: u64) {
        let handle = {
            let mut handles = self
                .handles
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            handles.remove(&token)
        };
        if let Some(handle) = handle {
            unsafe {
                ink_dictation_cancel(handle.raw);
            }
            drop(handle);
        }
    }
}
