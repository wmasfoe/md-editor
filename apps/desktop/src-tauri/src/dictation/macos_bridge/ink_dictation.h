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

/* Closed set of macOS System Settings panes the dictation UI may open.
 * Mirrored by Rust `DictationSystemSettingsTarget::native_code`. */
typedef enum {
    INK_DICTATION_SYSTEM_SETTINGS_DICTATION = 0,
    INK_DICTATION_SYSTEM_SETTINGS_MICROPHONE = 1,
    INK_DICTATION_SYSTEM_SETTINGS_SPEECH_RECOGNITION = 2,
} INKDictationSystemSettingsTarget;

typedef void (*INKDictationPrepareCallback)(void *context, int32_t status);

/*
 * Synchronous cancellation probe invoked by the bridge at checkpoints before
 * installing the audio tap and starting the audio engine. Non-zero means the
 * startup was cancelled and must be aborted before opening the microphone.
 * The context stays valid only for the duration of ink_dictation_start.
 */
typedef int32_t (*INKDictationCancelProbe)(void *context);

/*
 * Pure decision used by the bridge before it may call the macOS prompting APIs
 * (`-[SFSpeechRecognizer requestAuthorization:]`,
 * `+[AVCaptureDevice requestAccessForMediaType:completionHandler:]`).
 *
 * Returns true only for a real `.app` bundle path with a non-empty bundle
 * identifier that declares both usage descriptions. Bare binaries (such as the
 * `tauri dev` build) must never prompt: TCC attributes them to the launching
 * host application and aborts the process when that host lacks the usage
 * description, which no error handling can recover from.
 */
bool ink_bundle_supports_tcc_prompt(const char *bundle_path,
                                    const char *bundle_id,
                                    bool has_microphone_usage,
                                    bool has_speech_usage);

/*
 * Pure mapping from an SFSpeechRecognitionTask error to a dictation status code.
 *
 * Order matters:
 * 1. `kLSRErrorDomain` code 201 means the system "Siri and Dictation" switch is
 *    off; it always maps to INK_DICTATION_STATUS_UNAVAILABLE, even while the
 *    user is releasing and no text was recognized.
 * 2. Explicit no-speech signals map to INK_DICTATION_STATUS_NO_SPEECH:
 *    kAFAssistantErrorDomain/kLSRErrorDomain code 1110 ("No speech detected"),
 *    or a description containing "no speech detected" case-insensitively.
 * 3. Common silent-finish codes only map to NO_SPEECH when the user released
 *    the hold (`user_stopped`) and the session never produced any transcript
 *    text (`had_partial_text == false`):
 *      - kAFAssistantErrorDomain 203 (retry on empty audio) or 216 (canceled)
 *      - kLSRErrorDomain 301 (request canceled) or 203
 * 4. Everything else stays INK_DICTATION_STATUS_FAILED.
 *
 * `domain` and `description` may be NULL; they are then treated as unknown.
 */
int32_t ink_dictation_status_for_recognition_error(const char *domain,
                                                   int64_t code,
                                                   const char *description,
                                                   bool user_stopped,
                                                   bool had_partial_text);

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
 *
 * When the running host cannot legally show a TCC prompt (see
 * `ink_bundle_supports_tcc_prompt`) the prompt is skipped and the callback
 * receives INK_DICTATION_STATUS_UNAVAILABLE instead of letting tccd abort the
 * process.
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

/*
 * Pure candidate URL list for a whitelisted System Settings target.
 * Returns the URL string for (target, candidate_index) or NULL when the target
 * is outside the closed enum or the index is out of range. Never opens
 * anything, so unit tests can call it directly.
 */
const char *ink_dictation_system_settings_url(int32_t target, int32_t candidate_index);

/*
 * Opens the first candidate URL accepted by NSWorkspace for the whitelisted
 * target. Returns 0 when a pane opened, non-zero when every candidate failed.
 * Only the closed enum codes above are accepted; no arbitrary URL string is
 * passed across FFI.
 */
int32_t ink_dictation_open_system_settings(int32_t target);

#ifdef __cplusplus
}
#endif

#endif /* INK_DICTATION_H */
