//! Non-macOS stub: returns empty snapshot bytes so callers fall back cleanly.

use super::InFlightWindowGuard;

pub(crate) async fn capture_self(
    _window: &tauri::WebviewWindow,
    _guard: InFlightWindowGuard,
    _max_pixel_width: Option<u32>,
    _max_pixel_height: Option<u32>,
) -> Vec<u8> {
    Vec::new()
}
