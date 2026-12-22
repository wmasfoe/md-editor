//! Unit tests for the self-snapshot capture bridge, protocol packing,
//! window whitelist, per-window concurrency guard, and macOS bitmap orientation.

#[path = "macos_bridge/build_support.rs"]
mod build_support;

use std::path::Path;

use super::{
    encode_snapshot_packet, is_allowed_snapshot_window, InFlightWindowGuard, SNAPSHOT_HEADER_BYTES,
    SNAPSHOT_MAGIC,
};

#[cfg(target_os = "macos")]
use super::DEFAULT_MAX_TOTAL_PIXELS;

#[cfg(target_os = "macos")]
mod macos_ffi {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, PartialEq)]
    pub(crate) struct InkSnapshotPlan {
        pub(crate) snapshot_width_points: f64,
        pub(crate) target_pixel_width: u32,
        pub(crate) target_pixel_height: u32,
    }

    extern "C" {
        pub(crate) fn ink_webview_snapshot_compute_plan(
            bounds_width_points: f64,
            bounds_height_points: f64,
            backing_scale: f64,
            max_pixel_width: u32,
            max_pixel_height: u32,
            max_total_pixels: u64,
        ) -> InkSnapshotPlan;

        pub(crate) fn ink_webview_snapshot_copy_rgba_from_cgimage(
            cg_image: *const c_void,
            max_pixel_width: u32,
            max_pixel_height: u32,
            max_total_pixels: u64,
            out_bytes: *mut *mut u8,
            out_width: *mut u32,
            out_height: *mut u32,
        ) -> bool;

        pub(crate) fn ink_webview_snapshot_free_bytes(bytes: *mut u8);

        pub(crate) fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        pub(crate) fn CGColorSpaceRelease(space: *mut c_void);
        pub(crate) fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            bitmap_info: u32,
        ) -> *mut c_void;
        pub(crate) fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
        pub(crate) fn CGContextRelease(context: *mut c_void);
        pub(crate) fn CGImageRelease(image: *mut c_void);
    }
}

#[test]
fn window_whitelist_allows_only_visible_main_and_settings() {
    assert!(is_allowed_snapshot_window("main", true));
    assert!(is_allowed_snapshot_window("settings", true));

    assert!(!is_allowed_snapshot_window("main", false));
    assert!(!is_allowed_snapshot_window("settings", false));
    assert!(!is_allowed_snapshot_window("about", true));
    assert!(!is_allowed_snapshot_window("about", false));
    assert!(!is_allowed_snapshot_window("other", true));
    assert!(!is_allowed_snapshot_window("", true));
}

#[test]
fn concurrency_guard_enforces_single_in_flight_slot_per_window() {
    let main_guard = InFlightWindowGuard::try_acquire("test-main");
    assert!(main_guard.is_some());

    // Same window cannot acquire while in-flight.
    assert!(InFlightWindowGuard::try_acquire("test-main").is_none());

    // Independent window label acquires freely.
    let settings_guard = InFlightWindowGuard::try_acquire("test-settings");
    assert!(settings_guard.is_some());
    assert!(InFlightWindowGuard::try_acquire("test-settings").is_none());

    // Dropping main guard releases only the main slot.
    drop(main_guard);
    assert!(InFlightWindowGuard::try_acquire("test-main").is_some());
    assert!(InFlightWindowGuard::try_acquire("test-settings").is_none());

    drop(settings_guard);
    assert!(InFlightWindowGuard::try_acquire("test-settings").is_some());
}

#[test]
fn packet_encoder_writes_little_endian_header_and_validates_bounds() {
    let pixels = vec![10_u8, 20, 30, 255, 40, 50, 60, 255];
    let packet = encode_snapshot_packet(2, 1, &pixels).expect("valid 2x1 RGBA packet");
    assert_eq!(packet.len(), SNAPSHOT_HEADER_BYTES + pixels.len());
    assert_eq!(
        u32::from_le_bytes(packet[0..4].try_into().unwrap()),
        SNAPSHOT_MAGIC
    );
    assert_eq!(u32::from_le_bytes(packet[4..8].try_into().unwrap()), 2);
    assert_eq!(u32::from_le_bytes(packet[8..12].try_into().unwrap()), 1);
    assert_eq!(&packet[12..], pixels.as_slice());

    // Reject mismatched byte length, zero dimension, or pixel cap overflow.
    assert!(encode_snapshot_packet(0, 1, &[]).is_none());
    assert!(encode_snapshot_packet(1, 0, &[]).is_none());
    assert!(encode_snapshot_packet(2, 2, &pixels).is_none());
    assert!(encode_snapshot_packet(5000, 4000, &[]).is_none());
}

#[test]
fn macos_bridge_plan_links_webkit_explicitly_and_skips_other_targets() {
    let plan =
        build_support::macos_webview_snapshot_build_plan("macos", Path::new("/tmp/inkpoint"))
            .expect("macOS target must produce a webview snapshot build plan");
    assert!(plan
        .header
        .ends_with("src/webview_snapshot/macos_bridge/ink_webview_snapshot.h"));
    assert!(plan
        .source
        .ends_with("src/webview_snapshot/macos_bridge/ink_webview_snapshot.m"));
    for framework in ["WebKit", "AppKit", "Foundation", "CoreGraphics"] {
        let directive = format!("cargo:rustc-link-lib=framework={framework}");
        assert!(
            plan.link_directives.contains(&directive.as_str()),
            "webview snapshot bridge must explicitly link {framework}"
        );
    }
    assert!(plan.compile_flags.contains(&"-fobjc-arc"));
    assert!(plan.compile_flags.contains(&"-mmacosx-version-min=10.13"));

    assert!(
        build_support::macos_webview_snapshot_build_plan("linux", Path::new("/tmp/inkpoint"))
            .is_none()
    );
    assert!(build_support::macos_webview_snapshot_build_plan(
        "windows",
        Path::new("/tmp/inkpoint")
    )
    .is_none());
    assert!(!build_support::run_macos_webview_snapshot_build(
        "linux",
        Path::new("/tmp/inkpoint"),
        |_| panic!("non-macOS targets must not run the snapshot bridge build callback"),
    ));
}

#[test]
fn macos_bridge_source_honors_privacy_and_webkit_snapshot_contracts() {
    let bridge_source = include_str!("macos_bridge/ink_webview_snapshot.m");
    for symbol in [
        "takeSnapshotWithConfiguration",
        "WKSnapshotConfiguration",
        "snapshotWidth",
        "afterScreenUpdates",
        "kCGColorSpaceSRGB",
        "kCGImageAlphaPremultipliedLast",
        "kCGBitmapByteOrder32Big",
        "kSnapshotWatchdogTimeoutNs",
        "2000LL * NSEC_PER_MSEC",
        "dispatch_after",
        "completed = YES",
    ] {
        assert!(
            bridge_source.contains(symbol),
            "webview snapshot bridge must reference {symbol}"
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_pending_context_raii_drop_and_watchdog_trampoline_release_guard() {
    use super::macos::{snapshot_completion_trampoline, PendingSnapshotContext};

    // Case 1: closure dropped without invoking FFI -> RAII releases guard and closes channel.
    let guard_a = InFlightWindowGuard::try_acquire("test-raii-drop").expect("slot available");
    let (sender_a, mut receiver_a) = tauri::async_runtime::channel::<Vec<u8>>(1);
    let pending_a = Some(Box::new(PendingSnapshotContext {
        sender: sender_a,
        _guard: guard_a,
    }));
    assert!(InFlightWindowGuard::try_acquire("test-raii-drop").is_none());
    drop(pending_a);
    assert!(InFlightWindowGuard::try_acquire("test-raii-drop").is_some());
    assert!(receiver_a.blocking_recv().is_none());

    // Case 2: 2.0s watchdog invokes trampoline with (NULL, 0, 0) -> releases guard and returns empty vec.
    let guard_b = InFlightWindowGuard::try_acquire("test-watchdog").expect("slot available");
    let (sender_b, mut receiver_b) = tauri::async_runtime::channel::<Vec<u8>>(1);
    let raw_ctx = Box::into_raw(Box::new(PendingSnapshotContext {
        sender: sender_b,
        _guard: guard_b,
    }))
    .cast();
    assert!(InFlightWindowGuard::try_acquire("test-watchdog").is_none());
    unsafe {
        snapshot_completion_trampoline(raw_ctx, std::ptr::null(), 0, 0);
    }
    assert!(InFlightWindowGuard::try_acquire("test-watchdog").is_some());
    assert_eq!(receiver_b.blocking_recv(), Some(Vec::new()));
}

#[cfg(target_os = "macos")]
#[test]
fn macos_snapshot_plan_converts_clamped_pixels_back_to_appkit_points() {
    unsafe {
        // Retina 2x 840x620 -> 1680x1240 clamped to 1024x756 (<= 800k px), snapshotWidth = 512pt
        let settings = macos_ffi::ink_webview_snapshot_compute_plan(
            840.0,
            620.0,
            2.0,
            1024,
            0,
            DEFAULT_MAX_TOTAL_PIXELS,
        );
        assert_eq!(settings.target_pixel_width, 1024);
        assert_eq!(settings.target_pixel_height, 756);
        assert!((settings.snapshot_width_points - 512.0).abs() < 1e-6);

        // Retina 2x 1120x760 -> 2240x1520 clamped to 1024x695 (<= 800k px), snapshotWidth = 512pt
        let main = macos_ffi::ink_webview_snapshot_compute_plan(
            1120.0,
            760.0,
            2.0,
            1024,
            0,
            DEFAULT_MAX_TOTAL_PIXELS,
        );
        assert_eq!(main.target_pixel_width, 1024);
        assert_eq!(main.target_pixel_height, 695);
        assert!((main.snapshot_width_points - 512.0).abs() < 1e-6);

        // 1x 800x600 -> 800x600 (within 1024px and 800k px caps), snapshotWidth = 800pt
        let non_retina = macos_ffi::ink_webview_snapshot_compute_plan(
            800.0,
            600.0,
            1.0,
            1024,
            0,
            DEFAULT_MAX_TOTAL_PIXELS,
        );
        assert_eq!(non_retina.target_pixel_width, 800);
        assert_eq!(non_retina.target_pixel_height, 600);
        assert!((non_retina.snapshot_width_points - 800.0).abs() < 1e-6);

        // Tall aspect ratio respects 800k pixel hard cap.
        let tall = macos_ffi::ink_webview_snapshot_compute_plan(
            1024.0,
            5000.0,
            2.0,
            1024,
            0,
            DEFAULT_MAX_TOTAL_PIXELS,
        );
        assert!(
            u64::from(tall.target_pixel_width) * u64::from(tall.target_pixel_height)
                <= DEFAULT_MAX_TOTAL_PIXELS
        );
        assert!(tall.target_pixel_width <= 1024);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_cgimage_rasterization_preserves_top_to_bottom_row_order() {
    // kCGImageAlphaPremultipliedLast (1) | kCGBitmapByteOrder32Big (4 << 12) = 0x4001
    const BITMAP_INFO: u32 = 1 | (4 << 12);

    unsafe {
        // Source 2x2 RGBA buffer: row 0 (top) = opaque red, row 1 (bottom) = opaque blue.
        let mut src = vec![
            255_u8, 0, 0, 255, 255, 0, 0, 255, // top row: red
            0, 0, 255, 255, 0, 0, 255, 255, // bottom row: blue
        ];
        let cs = macos_ffi::CGColorSpaceCreateDeviceRGB();
        assert!(!cs.is_null());
        let src_ctx =
            macos_ffi::CGBitmapContextCreate(src.as_mut_ptr().cast(), 2, 2, 8, 8, cs, BITMAP_INFO);
        assert!(!src_ctx.is_null());
        let cg_image = macos_ffi::CGBitmapContextCreateImage(src_ctx);
        assert!(!cg_image.is_null());

        let mut out_ptr: *mut u8 = std::ptr::null_mut();
        let mut out_w: u32 = 0;
        let mut out_h: u32 = 0;
        let ok = macos_ffi::ink_webview_snapshot_copy_rgba_from_cgimage(
            cg_image,
            1024,
            0,
            DEFAULT_MAX_TOTAL_PIXELS,
            &mut out_ptr,
            &mut out_w,
            &mut out_h,
        );
        assert!(ok);
        assert!(!out_ptr.is_null());
        assert_eq!(out_w, 2);
        assert_eq!(out_h, 2);

        let copied = std::slice::from_raw_parts(out_ptr, 16);
        // Row 0 must remain RED and Row 1 must remain BLUE (no vertical flip).
        assert!(copied[0] > 230 && copied[2] < 25 && copied[3] == 255);
        assert!(copied[8] < 25 && copied[10] > 230 && copied[11] == 255);

        macos_ffi::ink_webview_snapshot_free_bytes(out_ptr);
        macos_ffi::CGImageRelease(cg_image);
        macos_ffi::CGContextRelease(src_ctx);
        macos_ffi::CGColorSpaceRelease(cs);
    }
}
