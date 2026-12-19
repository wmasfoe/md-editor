use super::service::{Backend, EventEmitter, PrepareCompletion, StartCancelSignal};
use super::types::{DictationError, DictationStatus};

/// Non-macOS stub: keeps the Tauri command surface compiling without touching
/// any audio/permission APIs. Existing desktop behavior on those platforms is
/// unchanged because dictation is an explicit macOS-only feature.
pub(crate) struct StubBackend;

impl StubBackend {
    pub(crate) fn new() -> Self {
        Self
    }
}

impl Backend for StubBackend {
    fn status(&self, _locale: &str) -> DictationStatus {
        DictationStatus::Unsupported
    }

    fn request_access(&self, completion: PrepareCompletion) {
        completion(DictationStatus::Unsupported);
    }

    fn start(
        &self,
        _token: u64,
        _locale: &str,
        _cancel: StartCancelSignal,
        _emitter: EventEmitter,
    ) -> Result<(), DictationError> {
        Err(DictationError::Unsupported)
    }

    fn stop_capture(&self, _token: u64) {}

    fn cancel(&self, _token: u64) {}
}
