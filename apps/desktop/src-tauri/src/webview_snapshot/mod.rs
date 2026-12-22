//! Self-snapshot capture for the AI activation beam GPU refraction backdrop.
//!
//! Privacy & concurrency invariants:
//! - Never accepts a target window label; only captures the invoking `WebviewWindow` itself.
//! - Restricts capture strictly to visible `"main"` and `"settings"` windows.
//! - Enforces a single in-flight snapshot per window label whose lock is held until the
//!   native completion handler finishes (never released early on frontend timeout).
//! - Returns compact binary packets `[magic: u32 = 0x494B534E, width: u32, height: u32, rgba...]`
//!   via `tauri::ipc::Response` without logging pixel data or writing to disk.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod stub;
#[cfg(test)]
mod tests;

#[cfg(any(target_os = "macos", test))]
pub(crate) const SNAPSHOT_MAGIC: u32 = 0x494B_534E;
#[cfg(any(target_os = "macos", test))]
pub(crate) const SNAPSHOT_HEADER_BYTES: usize = 12;
#[cfg(target_os = "macos")]
pub(crate) const DEFAULT_MAX_PIXEL_WIDTH: u32 = 1024;
#[cfg(any(target_os = "macos", test))]
pub(crate) const DEFAULT_MAX_TOTAL_PIXELS: u64 = 800_000;

static IN_FLIGHT_WINDOWS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn in_flight_set() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_WINDOWS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) struct InFlightWindowGuard {
    label: String,
}

impl InFlightWindowGuard {
    pub(crate) fn try_acquire(label: &str) -> Option<Self> {
        let mut active = in_flight_set()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !active.insert(label.to_owned()) {
            return None;
        }
        Some(Self {
            label: label.to_owned(),
        })
    }
}

impl Drop for InFlightWindowGuard {
    fn drop(&mut self) {
        let mut active = in_flight_set()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active.remove(&self.label);
    }
}

pub(crate) fn is_allowed_snapshot_window(label: &str, is_visible: bool) -> bool {
    matches!(label, "main" | "settings") && is_visible
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn encode_snapshot_packet(width: u32, height: u32, pixels: &[u8]) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let pixel_count = u64::from(width).checked_mul(u64::from(height))?;
    if pixel_count > DEFAULT_MAX_TOTAL_PIXELS {
        return None;
    }
    let expected_len = usize::try_from(pixel_count.checked_mul(4)?)
        .ok()
        .filter(|len| *len == pixels.len())?;

    let mut packet = Vec::with_capacity(SNAPSHOT_HEADER_BYTES + expected_len);
    packet.extend_from_slice(&SNAPSHOT_MAGIC.to_le_bytes());
    packet.extend_from_slice(&width.to_le_bytes());
    packet.extend_from_slice(&height.to_le_bytes());
    packet.extend_from_slice(pixels);
    Some(packet)
}

#[cfg(target_os = "macos")]
use macos::capture_self;
#[cfg(not(target_os = "macos"))]
use stub::capture_self;

#[tauri::command]
pub(crate) async fn capture_self_webview_snapshot(
    window: tauri::WebviewWindow,
    max_pixel_width: Option<u32>,
    max_pixel_height: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_owned();
    let is_visible = window.is_visible().unwrap_or(false);
    if !is_allowed_snapshot_window(&label, is_visible) {
        return Err("window is not eligible for self snapshot".to_string());
    }

    let Some(guard) = InFlightWindowGuard::try_acquire(&label) else {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    };

    let bytes = capture_self(&window, guard, max_pixel_width, max_pixel_height).await;
    Ok(tauri::ipc::Response::new(bytes))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) fn ai_beam_dev_trace(
    window: tauri::WebviewWindow,
    stage: String,
    event_id: Option<String>,
    since_click_ms: Option<f64>,
    elapsed_ms: Option<f64>,
    draw_ms: Option<f64>,
    next_raf_ms: Option<f64>,
    width: Option<u32>,
    height: Option<u32>,
    backend: Option<String>,
    receive_lag_ms: Option<f64>,
    delay_ms: Option<f64>,
    total_frames: Option<u32>,
    wave_frames: Option<u32>,
    wave_p95_ms: Option<f64>,
    wave_max_ms: Option<f64>,
    tail_p95_ms: Option<f64>,
) {
    #[cfg(debug_assertions)]
    {
        let label = window.label();
        let id = event_id.as_deref().unwrap_or("-");
        let backend_tag = backend.as_deref().unwrap_or("-");
        eprintln!(
            "[ai-beam-trace] window={label} stage={stage} id={id} since_click_ms={since_click_ms:?} elapsed_ms={elapsed_ms:?} draw_ms={draw_ms:?} next_raf_ms={next_raf_ms:?} size={width:?}x{height:?} backend={backend_tag} receive_lag_ms={receive_lag_ms:?} delay_ms={delay_ms:?} total_frames={total_frames:?} wave_frames={wave_frames:?} wave_p95_ms={wave_p95_ms:?} wave_max_ms={wave_max_ms:?} tail_p95_ms={tail_p95_ms:?}"
        );
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = (
            window,
            stage,
            event_id,
            since_click_ms,
            elapsed_ms,
            draw_ms,
            next_raf_ms,
            width,
            height,
            backend,
            receive_lag_ms,
            delay_ms,
            total_frames,
            wave_frames,
            wave_p95_ms,
            wave_max_ms,
            tail_p95_ms,
        );
    }
}
