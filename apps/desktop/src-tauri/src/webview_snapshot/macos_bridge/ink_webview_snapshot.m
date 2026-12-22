#import "ink_webview_snapshot.h"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#import <dispatch/dispatch.h>

#include <math.h>
#include <stdlib.h>

static const uint32_t kDefaultMaxPixelWidth = 1024;
static const uint64_t kDefaultMaxTotalPixels = 800000ULL;
static const int64_t kSnapshotWatchdogTimeoutNs = 2000LL * NSEC_PER_MSEC;

static void ink_clamp_pixel_dimensions(
    double raw_width,
    double raw_height,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    uint32_t *out_width,
    uint32_t *out_height
) {
    if (!isfinite(raw_width) || !isfinite(raw_height) || raw_width <= 0.0 || raw_height <= 0.0) {
        *out_width = 0;
        *out_height = 0;
        return;
    }

    uint32_t cap_w = (max_pixel_width > 0 && max_pixel_width <= kDefaultMaxPixelWidth)
        ? max_pixel_width
        : kDefaultMaxPixelWidth;
    uint32_t cap_h = max_pixel_height > 0 ? max_pixel_height : UINT32_MAX;
    uint64_t cap_total = (max_total_pixels > 0 && max_total_pixels <= kDefaultMaxTotalPixels)
        ? max_total_pixels
        : kDefaultMaxTotalPixels;

    double fit = 1.0;
    if (raw_width > (double)cap_w) {
        double ratio = (double)cap_w / raw_width;
        if (ratio < fit) fit = ratio;
    }
    if (raw_height > (double)cap_h) {
        double ratio = (double)cap_h / raw_height;
        if (ratio < fit) fit = ratio;
    }

    double fitted_w = raw_width * fit;
    double fitted_h = raw_height * fit;
    double total = fitted_w * fitted_h;
    if (total > (double)cap_total && total > 0.0) {
        double area_ratio = sqrt((double)cap_total / total);
        fitted_w *= area_ratio;
        fitted_h *= area_ratio;
    }

    uint32_t w = (uint32_t)llround(fitted_w);
    uint32_t h = (uint32_t)llround(fitted_h);
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    if (w > cap_w) w = cap_w;
    if (h > cap_h) h = cap_h;

    while ((uint64_t)w * (uint64_t)h > cap_total) {
        if (w >= h && w > 1) {
            w -= 1;
        } else if (h > 1) {
            h -= 1;
        } else {
            break;
        }
    }

    *out_width = w;
    *out_height = h;
}

INKSnapshotPlan ink_webview_snapshot_compute_plan(
    double bounds_width_points,
    double bounds_height_points,
    double backing_scale,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels
) {
    INKSnapshotPlan plan = {0.0, 0, 0};
    if (!isfinite(bounds_width_points) || !isfinite(bounds_height_points) ||
        bounds_width_points <= 0.0 || bounds_height_points <= 0.0) {
        return plan;
    }

    double scale = (isfinite(backing_scale) && backing_scale > 0.0) ? backing_scale : 1.0;
    uint32_t target_w = 0;
    uint32_t target_h = 0;
    ink_clamp_pixel_dimensions(
        bounds_width_points * scale,
        bounds_height_points * scale,
        max_pixel_width,
        max_pixel_height,
        max_total_pixels,
        &target_w,
        &target_h
    );
    if (target_w == 0 || target_h == 0) {
        return plan;
    }

    plan.target_pixel_width = target_w;
    plan.target_pixel_height = target_h;
    // AppKit multiplies `snapshotWidth` by `window.backingScaleFactor` internally,
    // so divide the clamped target pixel width back into AppKit points.
    plan.snapshot_width_points = (double)target_w / scale;
    return plan;
}

bool ink_webview_snapshot_copy_rgba_from_cgimage(
    CGImageRef cg_image,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    uint8_t **out_bytes,
    uint32_t *out_width,
    uint32_t *out_height
) {
    if (cg_image == NULL || out_bytes == NULL || out_width == NULL || out_height == NULL) {
        return false;
    }
    *out_bytes = NULL;
    *out_width = 0;
    *out_height = 0;

    size_t src_w = CGImageGetWidth(cg_image);
    size_t src_h = CGImageGetHeight(cg_image);
    if (src_w == 0 || src_h == 0) {
        return false;
    }

    uint32_t dst_w = 0;
    uint32_t dst_h = 0;
    ink_clamp_pixel_dimensions(
        (double)src_w,
        (double)src_h,
        max_pixel_width,
        max_pixel_height,
        max_total_pixels,
        &dst_w,
        &dst_h
    );
    if (dst_w == 0 || dst_h == 0) {
        return false;
    }

    size_t bytes_per_row = (size_t)dst_w * 4;
    size_t byte_len = bytes_per_row * (size_t)dst_h;
    uint8_t *buffer = (uint8_t *)calloc(byte_len, 1);
    if (buffer == NULL) {
        return false;
    }

    CGColorSpaceRef color_space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (color_space == NULL) {
        color_space = CGColorSpaceCreateDeviceRGB();
    }
    if (color_space == NULL) {
        free(buffer);
        return false;
    }

    CGBitmapInfo bitmap_info = kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big;
    CGContextRef ctx = CGBitmapContextCreate(
        buffer,
        (size_t)dst_w,
        (size_t)dst_h,
        8,
        bytes_per_row,
        color_space,
        bitmap_info
    );
    CGColorSpaceRelease(color_space);
    if (ctx == NULL) {
        free(buffer);
        return false;
    }

    // Standard CGBitmapContext has origin at bottom-left with +y up, so row 0
    // in `buffer` holds the top row of `cg_image` after CGContextDrawImage.
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextClearRect(ctx, CGRectMake(0.0, 0.0, (CGFloat)dst_w, (CGFloat)dst_h));
    CGContextDrawImage(ctx, CGRectMake(0.0, 0.0, (CGFloat)dst_w, (CGFloat)dst_h), cg_image);
    CGContextRelease(ctx);

    *out_bytes = buffer;
    *out_width = dst_w;
    *out_height = dst_h;
    return true;
}

void ink_webview_snapshot_free_bytes(uint8_t *bytes) {
    if (bytes != NULL) {
        free(bytes);
    }
}

static void ink_webview_snapshot_capture_on_main(
    void *wk_webview,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    void *context,
    INKWebviewSnapshotCompletion completion
) {
    if (completion == NULL) {
        return;
    }
    if (wk_webview == NULL) {
        completion(context, NULL, 0, 0);
        return;
    }

    WKWebView *web_view = (__bridge WKWebView *)wk_webview;
    if (web_view == nil || ![web_view isKindOfClass:[WKWebView class]]) {
        completion(context, NULL, 0, 0);
        return;
    }

    if (@available(macOS 10.13, *)) {
        CGRect bounds = web_view.bounds;
        double backing_scale = 1.0;
        if (web_view.window != nil && web_view.window.backingScaleFactor > 0.0) {
            backing_scale = web_view.window.backingScaleFactor;
        } else if ([NSScreen mainScreen] != nil && [NSScreen mainScreen].backingScaleFactor > 0.0) {
            backing_scale = [NSScreen mainScreen].backingScaleFactor;
        }

        INKSnapshotPlan plan = ink_webview_snapshot_compute_plan(
            bounds.size.width,
            bounds.size.height,
            backing_scale,
            max_pixel_width,
            max_pixel_height,
            max_total_pixels
        );
        if (plan.snapshot_width_points <= 0.0 || plan.target_pixel_width == 0 ||
            plan.target_pixel_height == 0) {
            completion(context, NULL, 0, 0);
            return;
        }

        WKSnapshotConfiguration *config = [[WKSnapshotConfiguration alloc] init];
        config.snapshotWidth = @(plan.snapshot_width_points);
        if ([config respondsToSelector:@selector(setAfterScreenUpdates:)]) {
            [config setValue:@YES forKey:@"afterScreenUpdates"];
        }

        // Main-queue single-shot guard paired with a 2.0s watchdog so a lost
        // WebKit completionHandler never leaks `context` or strands `InFlightWindowGuard`.
        __block BOOL completed = NO;
        void (^finishOnce)(const uint8_t *, uint32_t, uint32_t) = ^(
            const uint8_t *rgba_bytes,
            uint32_t width,
            uint32_t height
        ) {
            if (completed) {
                return;
            }
            completed = YES;
            completion(context, rgba_bytes, width, height);
        };

        dispatch_after(
            dispatch_time(DISPATCH_TIME_NOW, kSnapshotWatchdogTimeoutNs),
            dispatch_get_main_queue(),
            ^{
                finishOnce(NULL, 0, 0);
            }
        );

        [web_view takeSnapshotWithConfiguration:config
                              completionHandler:^(NSImage * _Nullable image, NSError * _Nullable error) {
            void (^processImage)(void) = ^{
                if (completed) {
                    return;
                }
                if (error != nil || image == nil) {
                    finishOnce(NULL, 0, 0);
                    return;
                }

                CGImageRef cg_image = [image CGImageForProposedRect:NULL context:nil hints:nil];
                if (cg_image == NULL) {
                    finishOnce(NULL, 0, 0);
                    return;
                }

                uint8_t *rgba = NULL;
                uint32_t out_w = 0;
                uint32_t out_h = 0;
                bool ok = ink_webview_snapshot_copy_rgba_from_cgimage(
                    cg_image,
                    max_pixel_width,
                    max_pixel_height,
                    max_total_pixels,
                    &rgba,
                    &out_w,
                    &out_h
                );
                if (!ok || rgba == NULL || out_w == 0 || out_h == 0) {
                    ink_webview_snapshot_free_bytes(rgba);
                    finishOnce(NULL, 0, 0);
                    return;
                }

                finishOnce(rgba, out_w, out_h);
                ink_webview_snapshot_free_bytes(rgba);
            };

            if ([NSThread isMainThread]) {
                processImage();
            } else {
                dispatch_async(dispatch_get_main_queue(), processImage);
            }
        }];
        return;
    }

    completion(context, NULL, 0, 0);
}

void ink_webview_snapshot_capture(
    void *wk_webview,
    uint32_t max_pixel_width,
    uint32_t max_pixel_height,
    uint64_t max_total_pixels,
    void *context,
    INKWebviewSnapshotCompletion completion
) {
    if (completion == NULL) {
        return;
    }
    if (wk_webview == NULL) {
        completion(context, NULL, 0, 0);
        return;
    }

    if ([NSThread isMainThread]) {
        ink_webview_snapshot_capture_on_main(
            wk_webview,
            max_pixel_width,
            max_pixel_height,
            max_total_pixels,
            context,
            completion
        );
        return;
    }

    // Retain WKWebView across async dispatch to the main queue so it cannot be
    // deallocated before the block runs.
    WKWebView *retained_view = (__bridge WKWebView *)wk_webview;
    dispatch_async(dispatch_get_main_queue(), ^{
        ink_webview_snapshot_capture_on_main(
            (__bridge void *)retained_view,
            max_pixel_width,
            max_pixel_height,
            max_total_pixels,
            context,
            completion
        );
    });
}
