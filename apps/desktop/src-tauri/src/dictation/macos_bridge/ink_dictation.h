#ifndef INK_DICTATION_H
#define INK_DICTATION_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Narrow FFI surface for the macOS dictation bridge.
 *
 * Status codes are shared between prepare results, command rejections and
 * error events so the Rust layer can map them to the fixed frontend strings
 * without re-deriving permission state.
 */
typedef enum {
    INK_DICTATION_STATUS_READY = 0,
    INK_DICTATION_STATUS_PERMISSION_REQUIRED = 1,
    INK_DICTATION_STATUS_MICROPHONE_DENIED = 2,
    INK_DICTATION_STATUS_SPEECH_DENIED = 3,
    INK_DICTATION_STATUS_UNSUPPORTED = 4,
    INK_DICTATION_STATUS_UNAVAILABLE = 5,
    INK_DICTATION_STATUS_BUSY = 6,
    INK_DICTATION_STATUS_NO_SPEECH = 7,
    INK_DICTATION_STATUS_TIMEOUT = 8,
    INK_DICTATION_STATUS_FAILED = 9,
    INK_DICTATION_STATUS_CANCELLED = 10,
} INKDictationStatusCode;

typedef enum {
    INK_DICTATION_EVENT_LEVEL = 1,
    INK_DICTATION_EVENT_PARTIAL = 2,
    INK_DICTATION_EVENT_FINAL = 3,
    INK_DICTATION_EVENT_ERROR = 4,
} INKDictationEventType;

/* One recognized speech segment from SFTranscription. Offsets are UTF-16
 * code-unit positions in the formatted transcript string. */
typedef struct {
    int64_t utf16_offset;
    double timestamp;
    double duration;
} INKDictationSegment;

typedef struct INKDictationSession INKDictationSession;

typedef void (*INKDictationEventCallback)(
    void *context,
    uint64_t token,
    int32_t event_type,
    const char *text_utf8,
    double level,
    int32_t code,
    const INKDictationSegment *segments,
    size_t segment_count);

typedef void (*INKDictationDestroyCallback)(void *context);

typedef void (*INKDictationPrepareCallback)(void *context, int32_t status);

/*
 * Synchronous cancellation probe invoked by the bridge at checkpoints before
 * installing the audio tap and starting the audio engine. Non-zero means the
 * startup was cancelled and must be aborted before opening the microphone.
 * The context stays valid only for the duration of ink_dictation_start.
 */
typedef int32_t (*INKDictationCancelProbe)(void *context);

/*
 * Non-prompting synchronous capability + authorization status check.
 * Never calls requestAuthorization/requestAccess; returns one of the prepare
 * status codes.
 */
int32_t ink_dictation_status(const char *locale_utf8);

/*
 * Asynchronously requests speech recognition permission and then microphone
 * permission, sequentially. Never captures audio. The callback is invoked
 * exactly once on an arbitrary queue.
 */
void ink_dictation_request_access(INKDictationPrepareCallback callback, void *context);

/*
 * Starts microphone capture and on-device speech recognition for token.
 * Returns INK_DICTATION_STATUS_READY on success and writes an opaque retained
 * handle to *out_handle. On failure returns an error status and does not write
 * a handle.
 *
 * Context ownership is transferred to the native session on every call. The
 * native session invokes destroy_callback(context) exactly once after all
 * callbacks for that session have finished.
 */
int32_t ink_dictation_start(
    uint64_t token,
    const char *locale_utf8,
    INKDictationEventCallback event_callback,
    INKDictationDestroyCallback destroy_callback,
    void *context,
    INKDictationCancelProbe cancel_probe,
    void *cancel_context,
    INKDictationSession **out_handle);

/* Stops capturing audio immediately and marks the request as ended; keeps the
 * session alive so the final recognition callback can still be delivered. */
void ink_dictation_stop_capture(INKDictationSession *session);

/* Immediately stops capture, cancels the recognition task, suppresses future
 * events, and releases native resources. The handle remains valid until
 * ink_dictation_release. */
void ink_dictation_cancel(INKDictationSession *session);

/* Releases one retained handle. No callbacks will use the Rust context after
 * this completes. */
void ink_dictation_release(INKDictationSession *session);

#ifdef __cplusplus
}
#endif

#endif /* INK_DICTATION_H */
