//! macOS backend: asynchronous `WKWebView.takeSnapshot` bridge via Objective-C FFI.

use std::ffi::c_void;
use std::slice;

use tauri::async_runtime;

use super::{
    encode_snapshot_packet, InFlightWindowGuard, DEFAULT_MAX_PIXEL_WIDTH, DEFAULT_MAX_TOTAL_PIXELS,
};

type SnapshotCompletion =
    unsafe extern "C" fn(context: *mut c_void, rgba_bytes: *const u8, width: u32, height: u32);

extern "C" {
    fn ink_webview_snapshot_capture(
        wk_webview: *mut c_void,
        max_pixel_width: u32,
        max_pixel_height: u32,
        max_total_pixels: u64,
        context: *mut c_void,
        completion: SnapshotCompletion,
    );
}

struct PendingSnapshotContext {
    sender: async_runtime::Sender<Vec<u8>>,
    // Held until the Objective-C completionHandler runs (or capture dispatch fails)
    // so an early frontend timeout can never unlock a second concurrent snapshot.
    _guard: InFlightWindowGuard,
}

unsafe extern "C" fn snapshot_completion_trampoline(
    context: *mut c_void,
    rgba_bytes: *const u8,
    width: u32,
    height: u32,
) {
    if context.is_null() {
        return;
    }
    let pending = unsafe { Box::from_raw(context.cast::<PendingSnapshotContext>()) };
    let packet = if rgba_bytes.is_null() || width == 0 || height == 0 {
        Vec::new()
    } else {
        let byte_len = usize::try_from(width)
            .ok()
            .and_then(|w| usize::try_from(height).ok().and_then(|h| w.checked_mul(h)))
            .and_then(|pixels| pixels.checked_mul(4));
        match byte_len {
            Some(len) if len > 0 => {
                let pixels = unsafe { slice::from_raw_parts(rgba_bytes, len) };
                encode_snapshot_packet(width, height, pixels).unwrap_or_default()
            }
            _ => Vec::new(),
        }
    };
    let _ = pending.sender.try_send(packet);
}

pub(crate) async fn capture_self(
    window: &tauri::WebviewWindow,
    guard: InFlightWindowGuard,
    max_pixel_width: Option<u32>,
    max_pixel_height: Option<u32>,
) -> Vec<u8> {
    let clamped_max_w = max_pixel_width
        .filter(|value| *value > 0)
        .map(|value| value.min(DEFAULT_MAX_PIXEL_WIDTH))
        .unwrap_or(DEFAULT_MAX_PIXEL_WIDTH);
    let clamped_max_h = max_pixel_height.filter(|value| *value > 0).unwrap_or(0);

    let (sender, mut receiver) = async_runtime::channel::<Vec<u8>>(1);
    let ctx_ptr = Box::into_raw(Box::new(PendingSnapshotContext {
        sender,
        _guard: guard,
    })) as usize;

    let dispatch_result = window.with_webview(move |webview| {
        let raw_ctx = ctx_ptr as *mut c_void;
        unsafe {
            ink_webview_snapshot_capture(
                webview.inner(),
                clamped_max_w,
                clamped_max_h,
                DEFAULT_MAX_TOTAL_PIXELS,
                raw_ctx,
                snapshot_completion_trampoline,
            );
        }
    });

    if dispatch_result.is_err() {
        // `with_webview` failed before running the closure, so reclaim the context
        // and release the per-window concurrency guard here.
        unsafe {
            drop(Box::from_raw(
                (ctx_ptr as *mut c_void).cast::<PendingSnapshotContext>(),
            ));
        }
        return Vec::new();
    }

    receiver.recv().await.unwrap_or_default()
}
