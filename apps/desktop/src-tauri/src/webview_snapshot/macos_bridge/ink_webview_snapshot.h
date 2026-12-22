#ifndef INK_WEBVIEW_SNAPSHOT_H
#define INK_WEBVIEW_SNAPSHOT_H

#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    double snapshot_width_points;
    uint32_t target_pixel_width;
    uint32_t target_pixel_height;
} INKSnapshotPlan;

typedef void (*INKWebviewSnapshotCompletion)(
    void *context,
    const uint8_t *rgba_bytes,
    uint32_t width,
    uint32_t height
);

/*
 * Computes the AppKit point width and clamped pixel dimensions for
 * `WKSnapshotConfiguration.snapshotWidth`, accounting for `backingScaleFactor`,
 * `max_pixel_width` (capped at 1024), `max_pixel_height`, and `max_total_pixels` (capped at 800,000).
 */
INKSnapshotPlan ink_webview_snapshot_compute_plan(
    double bounds_width_points,
    double bounds_height_points,
    double backing_scale,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels
);

/*
 * Rasterizes `cg_image` into a tightly packed premultiplied sRGB RGBA8 buffer
 * in top-to-bottom row order (matching WebGL texImage2D with UNPACK_FLIP_Y=0
 * and top-down `uv = p / uRes` sampling). Caller must release `*out_bytes`
 * with `ink_webview_snapshot_free_bytes`.
 */
bool ink_webview_snapshot_copy_rgba_from_cgimage(
    CGImageRef cg_image,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    uint8_t **out_bytes,
    uint32_t *out_width,
    uint32_t *out_height
);

void ink_webview_snapshot_free_bytes(uint8_t *bytes);

/*
 * Asynchronously captures a snapshot of `wk_webview` via
 * `-[WKWebView takeSnapshotWithConfiguration:completionHandler:]`.
 *
 * Ownership of `context` transfers to this function: `completion` is
 * guaranteed to be invoked exactly once (either with RGBA bytes on success,
 * or with `NULL, 0, 0` on error/unsupported OS).
 */
void ink_webview_snapshot_capture(
    void *wk_webview,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    void *context,
    INKWebviewSnapshotCompletion completion
);

#ifdef __cplusplus
}
#endif

#endif /* INK_WEBVIEW_SNAPSHOT_H */
