use super::service::{
    Backend, EventEmitter, PrepareCompletion, ResourceProgressSink, StartCancelSignal,
};
use super::types::{DictationError, DictationStatus, DictationSystemSettingsTarget};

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

    fn request_access(&self, _locale: &str, completion: PrepareCompletion) {
        completion(DictationStatus::Unsupported);
    }

    fn download_resources(
        &self,
        _request_id: u64,
        _locale: &str,
        _timeout: std::time::Duration,
        _progress: ResourceProgressSink,
    ) -> Result<(), DictationError> {
        Err(DictationError::Unsupported)
    }

    fn cancel_resource_download(&self, _request_id: u64) -> bool {
        false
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

/// Non-macOS has no macOS System Settings pane to open; keep the command a
/// safe no-op so shared renderer code stays platform-agnostic.
pub(crate) fn open_system_settings(
    _target: DictationSystemSettingsTarget,
) -> Result<(), DictationError> {
    Ok(())
}
