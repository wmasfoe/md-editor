#import "ink_dictation.h"

#import <AVFoundation/AVFoundation.h>
#import <dlfcn.h>
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#import <os/log.h>

#include <dispatch/dispatch.h>
#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/*
 * macOS on-device dictation bridge.
 *
 * Public frameworks only: SFSpeechRecognizer + SFSpeechAudioBufferRecognitionRequest
 * + AVAudioEngine. Everything that requires macOS 10.15 (Speech) is guarded with
 * @available so the app deployment target stays at 10.13 and Speech is linked
 * weakly.
 *
 * Concurrency model:
 * - `_queue` serializes engine/request/task start, stop, cancel and config
 *   transitions. It never invokes Rust callbacks.
 * - Speech callbacks arrive on `_resultQueue` (serial NSOperationQueue).
 * - Level callbacks are throttled and delivered on `_eventQueue`.
 * - Rust callbacks check the session token themselves; native flags drop
 *   callbacks after cancel/terminal as an additional guard.
 * - Every block that can invoke the Rust callback retains a strong reference to
 *   the controller for the duration of the callback, so the Rust context stays
 *   valid until destroy_callback runs in -dealloc.
 */

static const double kLevelFloorDb = -50.0;
static const uint64_t kLevelThrottleNanos = 50ULL * 1000ULL * 1000ULL;
static const NSUInteger kMaxSegments = 4096;

static NSString *INKNormalizeLocaleIdentifier(NSString *identifier) {
    NSString *lowered = [identifier lowercaseString];
    return [lowered stringByReplacingOccurrencesOfString:@"_" withString:@"-"];
}

/*
 * Whether this process may legally show a macOS TCC prompt.
 *
 * TCC resolves the usage-description strings against the *responsible*
 * process. For a bare Mach-O binary (for example `target/debug/md-editor`
 * started by `tauri dev`) that is the host application that launched it, and
 * when the host's Info.plist lacks the speech/microphone usage description
 * `tccd` does not return an error: it aborts the process with SIGABRT. That
 * crash cannot be intercepted from Rust or Objective-C.
 *
 * Only a real `.app` bundle with a bundle identifier and both usage
 * descriptions is allowed to reach the prompting APIs. Pure function so the
 * decision matrix is unit-testable without touching TCC.
 */
bool ink_bundle_supports_tcc_prompt(const char *bundle_path,
                                    const char *bundle_id,
                                    bool has_microphone_usage,
                                    bool has_speech_usage) {
    if (bundle_path == NULL || bundle_id == NULL) {
        return false;
    }
    static const char kAppSuffix[] = ".app";
    size_t suffix_length = sizeof(kAppSuffix) - 1;
    size_t path_length = strlen(bundle_path);
    if (path_length <= suffix_length) {
        return false;
    }
    if (strcmp(bundle_path + (path_length - suffix_length), kAppSuffix) != 0) {
        return false;
    }
    if (bundle_id[0] == '\0') {
        return false;
    }
    return has_microphone_usage && has_speech_usage;
}

/* Modern path only asks for microphone authorization, so it only requires the
 * microphone usage description (and the same real .app bundle identity). */
bool ink_bundle_supports_microphone_prompt(const char *bundle_path,
                                           const char *bundle_id,
                                           bool has_microphone_usage) {
    if (bundle_path == NULL || bundle_id == NULL) {
        return false;
    }
    static const char kAppSuffix[] = ".app";
    size_t suffix_length = sizeof(kAppSuffix) - 1;
    size_t path_length = strlen(bundle_path);
    if (path_length <= suffix_length) {
        return false;
    }
    if (strcmp(bundle_path + (path_length - suffix_length), kAppSuffix) != 0) {
        return false;
    }
    if (bundle_id[0] == '\0') {
        return false;
    }
    return has_microphone_usage;
}

/// ASCII case-insensitive substring check for matching system error text such
/// as "No speech detected" without pulling in locale-sensitive APIs.
static bool INKStringContainsCaseInsensitive(const char *haystack, const char *needle) {
    if (haystack == NULL || needle == NULL) {
        return false;
    }
    size_t haystack_length = strlen(haystack);
    size_t needle_length = strlen(needle);
    if (needle_length == 0 || needle_length > haystack_length) {
        return false;
    }
    for (size_t start = 0; start + needle_length <= haystack_length; start++) {
        size_t offset = 0;
        while (offset < needle_length) {
            char left = haystack[start + offset];
            char right = needle[offset];
            if (left >= 'A' && left <= 'Z') {
                left = (char)(left - 'A' + 'a');
            }
            if (right >= 'A' && right <= 'Z') {
                right = (char)(right - 'A' + 'a');
            }
            if (left != right) {
                break;
            }
            offset++;
        }
        if (offset == needle_length) {
            return true;
        }
    }
    return false;
}

/*
 * Pure recognition-error mapper, shared with the Rust tests through FFI.
 *
 * See ink_dictation.h for the precedence rules. `kLSRErrorDomain` code 201
 * (system Dictation/Siri disabled) always wins so it can never be mistaken for
 * a silent no-speech session.
 */
int32_t ink_dictation_status_for_recognition_error(const char *domain,
                                                   int64_t code,
                                                   const char *description,
                                                   bool user_stopped,
                                                   bool had_partial_text) {
    bool is_assistant_domain =
        domain != NULL && strcmp(domain, "kAFAssistantErrorDomain") == 0;
    bool is_lsr_domain = domain != NULL && strcmp(domain, "kLSRErrorDomain") == 0;

    if (is_lsr_domain && code == 201) {
        return INK_DICTATION_STATUS_UNAVAILABLE;
    }
    if (((is_assistant_domain || is_lsr_domain) && code == 1110) ||
        INKStringContainsCaseInsensitive(description, "no speech detected")) {
        return INK_DICTATION_STATUS_NO_SPEECH;
    }
    if (user_stopped && !had_partial_text) {
        if ((is_assistant_domain && (code == 203 || code == 216)) ||
            (is_lsr_domain && (code == 301 || code == 203))) {
            return INK_DICTATION_STATUS_NO_SPEECH;
        }
    }
    return INK_DICTATION_STATUS_FAILED;
}

/// Diagnostic logger: mirrors a message to Unified Log (public, never
/// redacted) and stderr without ever including user transcript text.
static void INKLogDiagnostic(NSString *message) {
    if (message == nil) {
        return;
    }
    os_log_with_type(OS_LOG_DEFAULT, OS_LOG_TYPE_ERROR, "[Dictation] %{public}@", message);
    fprintf(stderr, "[Dictation] %s\n", message.UTF8String);
    fflush(stderr);
}

/// Non-empty, non-blank usage description string, or nil.
static NSString *INKUsageDescriptionString(NSDictionary *info, NSString *key) {
    if (info == nil) {
        return nil;
    }
    id value = info[key];
    if (![value isKindOfClass:[NSString class]]) {
        return nil;
    }
    NSString *trimmed = [value
        stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return trimmed.length > 0 ? trimmed : nil;
}

/// Reads the running bundle's identity and usage descriptions and applies the
/// pure decision above.
static bool INKCurrentBundleSupportsTCCPrompt(void) {
    NSBundle *bundle = [NSBundle mainBundle];
    if (bundle == nil) {
        return false;
    }
    NSDictionary *info = bundle.infoDictionary;
    NSString *microphone = INKUsageDescriptionString(info, @"NSMicrophoneUsageDescription");
    NSString *speech = INKUsageDescriptionString(info, @"NSSpeechRecognitionUsageDescription");
    NSString *path = bundle.bundlePath;
    NSString *identifier = bundle.bundleIdentifier;
    return ink_bundle_supports_tcc_prompt(path.UTF8String, identifier.UTF8String,
                                         microphone != nil, speech != nil);
}

/// Guarded gateway for the two prompting APIs. Logs a diagnosable message and
/// returns false instead of letting TCC abort the process.
static bool INKCanRequestSystemPermission(void) {
    if (INKCurrentBundleSupportsTCCPrompt()) {
        return true;
    }
    NSString *message =
        @"Skipping macOS permission prompt: this process is not running from an app "
        @"bundle (`.app`) that declares NSMicrophoneUsageDescription and "
        @"NSSpeechRecognitionUsageDescription. TCC attributes prompts from bare binaries (for "
        @"example `tauri dev` running target/debug/md-editor) to the host application and aborts "
        @"the process when that host lacks the usage descriptions. Run the bundled Inkpoint.app "
        @"instead (`pnpm tauri build --debug --bundles app`, then open "
        @"target/debug/bundle/macos/Inkpoint.app) to grant speech recognition permission.";
    INKLogDiagnostic(message);
    return false;
}

static BOOL INKStartCancelled(INKDictationCancelProbe probe, void *context) {
    return probe != NULL && probe(context) != 0;
}

static double INKComputeLevel(AVAudioPCMBuffer *buffer) {
    if (buffer == nil) {
        return 0.0;
    }
    AVAudioFormat *format = buffer.format;
    AVAudioFrameCount frames = buffer.frameLength;
    if (format == nil || frames == 0 || format.channelCount == 0 ||
        format.commonFormat != AVAudioPCMFormatFloat32) {
        return 0.0;
    }
    float *const *channels = buffer.floatChannelData;
    if (channels == NULL) {
        return 0.0;
    }
    NSUInteger stride = buffer.stride;
    if (stride == 0) {
        stride = 1;
    }
    double sumSquares = 0.0;
    for (AVAudioChannelCount channel = 0; channel < format.channelCount; channel++) {
        const float *samples = channels[channel];
        if (samples == NULL) {
            continue;
        }
        for (AVAudioFrameCount frame = 0; frame < frames; frame++) {
            double sample = (double)samples[(NSUInteger)frame * stride];
            sumSquares += sample * sample;
        }
    }
    double sampleCount = (double)frames * (double)format.channelCount;
    if (sampleCount <= 0.0) {
        return 0.0;
    }
    double rms = sqrt(sumSquares / sampleCount);
    if (!isfinite(rms) || rms <= 0.0) {
        return 0.0;
    }
    double db = 20.0 * log10(rms);
    if (!isfinite(db) || db <= kLevelFloorDb) {
        return 0.0;
    }
    if (db >= 0.0) {
        return 1.0;
    }
    return (db - kLevelFloorDb) / (0.0 - kLevelFloorDb);
}

API_AVAILABLE(macos(10.15))
@interface INKOnceCallback : NSObject
- (instancetype)initWithCallback:(void (^)(int32_t status))callback;
- (void)finish:(int32_t)status;
@end

@implementation INKOnceCallback {
    void (^_callback)(int32_t);
    atomic_bool _done;
}

- (instancetype)initWithCallback:(void (^)(int32_t status))callback {
    self = [super init];
    if (self != nil) {
        _callback = [callback copy];
        atomic_init(&_done, false);
    }
    return self;
}

- (void)finish:(int32_t)status {
    bool expected = false;
    if (!atomic_compare_exchange_strong(&_done, &expected, true)) {
        return;
    }
    void (^callback)(int32_t) = _callback;
    _callback = nil;
    if (callback != nil) {
        callback(status);
    }
}

@end

API_AVAILABLE(macos(10.15))
@interface INKDictationSupport : NSObject
+ (BOOL)isLocaleSupported:(NSString *)identifier;
+ (int32_t)statusForLocale:(NSString *)identifier;
+ (int32_t)permissionStatus;
+ (void)requestAccessWithCallback:(void (^)(int32_t status))callback;
@end

@implementation INKDictationSupport

+ (BOOL)isLocaleSupported:(NSString *)identifier {
    if (identifier.length == 0) {
        return NO;
    }
    NSLocale *requested = [NSLocale localeWithLocaleIdentifier:identifier];
    if (requested == nil || requested.languageCode.length == 0) {
        return NO;
    }
    NSString *wanted = INKNormalizeLocaleIdentifier(identifier);
    for (NSLocale *supported in [SFSpeechRecognizer supportedLocales]) {
        NSString *candidate = INKNormalizeLocaleIdentifier(supported.localeIdentifier);
        if ([candidate isEqualToString:wanted]) {
            return YES;
        }
    }
    return NO;
}

+ (int32_t)permissionStatus {
    SFSpeechRecognizerAuthorizationStatus speech = [SFSpeechRecognizer authorizationStatus];
    AVAuthorizationStatus microphone =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (speech != SFSpeechRecognizerAuthorizationStatusAuthorized &&
        speech != SFSpeechRecognizerAuthorizationStatusNotDetermined) {
        return INK_DICTATION_STATUS_SPEECH_DENIED;
    }
    if (microphone != AVAuthorizationStatusAuthorized &&
        microphone != AVAuthorizationStatusNotDetermined) {
        return INK_DICTATION_STATUS_MICROPHONE_DENIED;
    }
    if (speech == SFSpeechRecognizerAuthorizationStatusNotDetermined ||
        microphone == AVAuthorizationStatusNotDetermined) {
        return INK_DICTATION_STATUS_PERMISSION_REQUIRED;
    }
    return INK_DICTATION_STATUS_READY;
}

+ (int32_t)statusForLocale:(NSString *)identifier {
    if (![self isLocaleSupported:identifier]) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    NSLocale *locale = [NSLocale localeWithLocaleIdentifier:identifier];
    if (locale == nil) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
    if (recognizer == nil) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    // Only on-device recognition is acceptable; never fall back to network.
    if (!recognizer.supportsOnDeviceRecognition) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    if (!recognizer.isAvailable) {
        return INK_DICTATION_STATUS_UNAVAILABLE;
    }
    return [self permissionStatus];
}

+ (void)requestMicrophoneWithOnce:(INKOnceCallback *)once {
    AVAuthorizationStatus microphone =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (microphone == AVAuthorizationStatusNotDetermined) {
        // Never reach the prompting API from a host TCC cannot resolve usage
        // descriptions for: tccd would abort the process instead of returning.
        if (!INKCanRequestSystemPermission()) {
            [once finish:INK_DICTATION_STATUS_UNAVAILABLE];
            return;
        }
        [AVCaptureDevice
            requestAccessForMediaType:AVMediaTypeAudio
                  completionHandler:^(BOOL granted) {
                      (void)granted;
                      [once finish:[INKDictationSupport permissionStatus]];
                  }];
        return;
    }
    [once finish:[self permissionStatus]];
}

+ (void)requestAccessWithCallback:(void (^)(int32_t status))callback {
    INKOnceCallback *once = [[INKOnceCallback alloc] initWithCallback:callback];
    SFSpeechRecognizerAuthorizationStatus speech = [SFSpeechRecognizer authorizationStatus];
    AVAuthorizationStatus microphone =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    // Already-denied permissions surface immediately instead of prompting for
    // the other permission pointlessly.
    if (speech != SFSpeechRecognizerAuthorizationStatusAuthorized &&
        speech != SFSpeechRecognizerAuthorizationStatusNotDetermined) {
        [once finish:INK_DICTATION_STATUS_SPEECH_DENIED];
        return;
    }
    if (microphone != AVAuthorizationStatusAuthorized &&
        microphone != AVAuthorizationStatusNotDetermined) {
        [once finish:INK_DICTATION_STATUS_MICROPHONE_DENIED];
        return;
    }
    if (speech == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
        // Refuse to prompt when the host cannot legally show a TCC prompt;
        // otherwise tccd terminates this process with SIGABRT.
        if (!INKCanRequestSystemPermission()) {
            [once finish:INK_DICTATION_STATUS_UNAVAILABLE];
            return;
        }
        [SFSpeechRecognizer
            requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
                if (status == SFSpeechRecognizerAuthorizationStatusAuthorized) {
                    [INKDictationSupport requestMicrophoneWithOnce:once];
                } else if (status == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
                    [once finish:INK_DICTATION_STATUS_PERMISSION_REQUIRED];
                } else {
                    [once finish:INK_DICTATION_STATUS_SPEECH_DENIED];
                }
            }];
        return;
    }
    if (microphone == AVAuthorizationStatusNotDetermined) {
        [self requestMicrophoneWithOnce:once];
        return;
    }
    [once finish:INK_DICTATION_STATUS_READY];
}

@end

API_AVAILABLE(macos(10.15))
@interface INKDictationController : NSObject
- (instancetype)initWithToken:(uint64_t)token
                eventCallback:(INKDictationEventCallback)eventCallback
              destroyCallback:(INKDictationDestroyCallback)destroyCallback
                      context:(void *)context;
- (int32_t)startWithLocale:(NSString *)localeIdentifier
               cancelProbe:(INKDictationCancelProbe)cancelProbe
             cancelContext:(void *)cancelContext;
- (void)stopCapture;
- (void)cancel;
@end

@implementation INKDictationController {
    uint64_t _token;
    INKDictationEventCallback _eventCallback;
    INKDictationDestroyCallback _destroyCallback;
    void *_context;
    dispatch_queue_t _queue;
    dispatch_queue_t _eventQueue;
    NSLock *_audioLock;
    NSOperationQueue *_resultQueue;
    AVAudioEngine *_engine;
    SFSpeechRecognizer *_recognizer;
    SFSpeechAudioBufferRecognitionRequest *_request;
    SFSpeechRecognitionTask *_task;
    id _configObserver;
    BOOL _engineStarted;
    BOOL _tapInstalled;
    BOOL _endedAudio;
    BOOL _acceptingAudio;
    BOOL _closed;
    atomic_bool _started;
    atomic_bool _cancelled;
    atomic_bool _terminal;
    atomic_bool _resultDone;
    atomic_bool _userStopped;
    atomic_bool _hadPartialText;
    atomic_uint_fast64_t _lastLevelTicks;
}

- (instancetype)initWithToken:(uint64_t)token
                eventCallback:(INKDictationEventCallback)eventCallback
              destroyCallback:(INKDictationDestroyCallback)destroyCallback
                      context:(void *)context {
    self = [super init];
    if (self != nil) {
        _token = token;
        _eventCallback = eventCallback;
        _destroyCallback = destroyCallback;
        _context = context;
        _queue = dispatch_queue_create("dev.md-editor.dictation.session", DISPATCH_QUEUE_SERIAL);
        _eventQueue = dispatch_queue_create("dev.md-editor.dictation.events", DISPATCH_QUEUE_SERIAL);
        _audioLock = [[NSLock alloc] init];
        _resultQueue = [[NSOperationQueue alloc] init];
        _resultQueue.maxConcurrentOperationCount = 1;
        _resultQueue.qualityOfService = NSQualityOfServiceUserInteractive;
        atomic_init(&_started, false);
        atomic_init(&_cancelled, false);
        atomic_init(&_terminal, false);
        atomic_init(&_resultDone, false);
        atomic_init(&_userStopped, false);
        atomic_init(&_hadPartialText, false);
        atomic_init(&_lastLevelTicks, 0);
        _acceptingAudio = NO;
    }
    return self;
}

- (void)removeConfigObserverOnQueue {
    if (_configObserver != nil) {
        [[NSNotificationCenter defaultCenter] removeObserver:_configObserver];
        _configObserver = nil;
    }
}

- (void)failStartCleanup {
    atomic_store(&_cancelled, true);
    [self removeConfigObserverOnQueue];
    [_audioLock lock];
    _acceptingAudio = NO;
    [_audioLock unlock];
    if (_tapInstalled && _engine != nil) {
        _tapInstalled = NO;
        @try {
            [_engine.inputNode removeTapOnBus:0];
        } @catch (__unused NSException *exception) {
        }
    }
    if (_engineStarted && _engine != nil) {
        _engineStarted = NO;
        [_engine stop];
    }
    SFSpeechRecognitionTask *task = _task;
    _task = nil;
    if (task != nil) {
        [task cancel];
    }
    SFSpeechAudioBufferRecognitionRequest *request = nil;
    BOOL shouldEnd = NO;
    [_audioLock lock];
    request = _request;
    _request = nil;
    if (request != nil && !_endedAudio) {
        _endedAudio = YES;
        shouldEnd = YES;
    }
    [_audioLock unlock];
    if (shouldEnd) {
        @try {
            [request endAudio];
        } @catch (__unused NSException *exception) {
        }
    }
    _recognizer = nil;
    _engine = nil;
}

/*
 * Single funnel for every Rust callback. `_closed` plus @synchronized(self)
 * guarantees the Rust context cannot be destroyed while a callback is running:
 * -cancel marks the session closed while holding the same monitor, so a release
 * that follows -cancel can never free the context mid-callback.
 */
- (void)emitEvent:(int32_t)eventType
             text:(NSString *)text
            level:(double)level
             code:(int32_t)code
         segments:(const INKDictationSegment *)segments
     segmentCount:(size_t)segmentCount {
    @synchronized(self) {
        if (_closed || _eventCallback == NULL) {
            return;
        }
        const char *textBytes = text != nil ? text.UTF8String : NULL;
        _eventCallback(_context, _token, eventType, textBytes, level, code, segments,
                       segmentCount);
    }
}

- (int32_t)startWithLocale:(NSString *)localeIdentifier
               cancelProbe:(INKDictationCancelProbe)cancelProbe
             cancelContext:(void *)cancelContext {
    if (atomic_exchange(&_started, true)) {
        return INK_DICTATION_STATUS_BUSY;
    }
    if (INKStartCancelled(cancelProbe, cancelContext)) {
        return INK_DICTATION_STATUS_CANCELLED;
    }
    if (![INKDictationSupport isLocaleSupported:localeIdentifier]) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    NSLocale *locale = [NSLocale localeWithLocaleIdentifier:localeIdentifier];
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
    if (recognizer == nil) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    if (!recognizer.supportsOnDeviceRecognition) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    if (!recognizer.isAvailable) {
        return INK_DICTATION_STATUS_UNAVAILABLE;
    }
    // Permissions are checked, never requested here.
    int32_t permission = [INKDictationSupport permissionStatus];
    if (permission != INK_DICTATION_STATUS_READY) {
        return permission;
    }
    if ([AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio] == nil) {
        return INK_DICTATION_STATUS_UNAVAILABLE;
    }
    if (INKStartCancelled(cancelProbe, cancelContext)) {
        return INK_DICTATION_STATUS_CANCELLED;
    }

    @try {
        AVAudioEngine *engine = [[AVAudioEngine alloc] init];
        AVAudioInputNode *input = engine.inputNode;
        AVAudioFormat *format = [input outputFormatForBus:0];
        if (format == nil || format.sampleRate <= 0.0 || format.channelCount == 0) {
            return INK_DICTATION_STATUS_UNAVAILABLE;
        }
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            return INK_DICTATION_STATUS_CANCELLED;
        }

        recognizer.queue = _resultQueue;
        SFSpeechAudioBufferRecognitionRequest *request =
            [[SFSpeechAudioBufferRecognitionRequest alloc] init];
        request.shouldReportPartialResults = YES;
        request.requiresOnDeviceRecognition = YES;
        if (@available(macOS 13.0, *)) {
            request.addsPunctuation = YES;
        }
        request.taskHint = SFSpeechRecognitionTaskHintDictation;

        _engine = engine;
        _recognizer = recognizer;
        _request = request;

        __weak typeof(self) weakSelf = self;
        SFSpeechRecognitionTask *task =
            [recognizer recognitionTaskWithRequest:request
                                     resultHandler:^(SFSpeechRecognitionResult *result,
                                                     NSError *error) {
                                         INKDictationController *strongSelf = weakSelf;
                                         if (strongSelf == nil) {
                                             return;
                                         }
                                         [strongSelf handleResult:result error:error];
                                     }];
        if (task == nil) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_FAILED;
        }
        _task = task;
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_CANCELLED;
        }

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [input installTapOnBus:0
                    bufferSize:1024
                        format:format
                         block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
                             (void)when;
                             INKDictationController *strongSelf = weakSelf;
                             if (strongSelf == nil) {
                                 return;
                             }
                             [strongSelf handleAudioBuffer:buffer];
                         }];
#pragma clang diagnostic pop
        _tapInstalled = YES;
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_CANCELLED;
        }
        [engine prepare];
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_CANCELLED;
        }
        [_audioLock lock];
        _acceptingAudio = YES;
        [_audioLock unlock];
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_CANCELLED;
        }
        NSError *startError = nil;
        if (![engine startAndReturnError:&startError]) {
            INKLogDiagnostic([NSString
                stringWithFormat:@"audio engine start failed domain=%@ code=%ld desc=%@",
                                 startError.domain ?: @"(null)", (long)startError.code,
                                 startError.localizedDescription ?: @"(null)"]);
            [self failStartCleanup];
            return INK_DICTATION_STATUS_FAILED;
        }
        _engineStarted = YES;
        if (INKStartCancelled(cancelProbe, cancelContext)) {
            [self failStartCleanup];
            return INK_DICTATION_STATUS_CANCELLED;
        }

        __weak typeof(self) weakObserverSelf = self;
        _configObserver =
            [[NSNotificationCenter defaultCenter]
                addObserverForName:AVAudioEngineConfigurationChangeNotification
                            object:engine
                             queue:nil
                        usingBlock:^(NSNotification *note) {
                            (void)note;
                            INKDictationController *strongSelf = weakObserverSelf;
                            if (strongSelf == nil) {
                                return;
                            }
                            [strongSelf handleConfigurationChange];
                        }];
        return INK_DICTATION_STATUS_READY;
    } @catch (NSException *exception) {
        INKLogDiagnostic([NSString
            stringWithFormat:@"unexpected exception name=%@ reason=%@",
                             exception.name ?: @"(null)", exception.reason ?: @"(null)"]);
        [self failStartCleanup];
        return INK_DICTATION_STATUS_FAILED;
    }
}

- (void)stopCaptureOnQueueEndingAudio:(BOOL)endAudio {
    [self removeConfigObserverOnQueue];
    [_audioLock lock];
    _acceptingAudio = NO;
    [_audioLock unlock];
    if (_tapInstalled && _engine != nil) {
        _tapInstalled = NO;
        @try {
            [_engine.inputNode removeTapOnBus:0];
        } @catch (__unused NSException *exception) {
        }
    }
    if (_engineStarted && _engine != nil) {
        _engineStarted = NO;
        [_engine stop];
    }
    if (endAudio) {
        SFSpeechAudioBufferRecognitionRequest *request = nil;
        [_audioLock lock];
        if (_request != nil && !_endedAudio && !atomic_load(&_cancelled) &&
            !atomic_load(&_resultDone)) {
            _endedAudio = YES;
            request = _request;
        }
        [_audioLock unlock];
        if (request != nil) {
            @try {
                [request endAudio];
            } @catch (__unused NSException *exception) {
            }
        }
    }
}

- (void)stopCapture {
    // Explicit user release (graceful stop). Error-path cleanup and explicit
    // cancel call stopCaptureOnQueueEndingAudio:NO directly and do not set this.
    atomic_store(&_userStopped, true);
    dispatch_sync(_queue, ^{
        [self stopCaptureOnQueueEndingAudio:YES];
    });
}

- (void)cancel {
    atomic_store(&_cancelled, true);
    // Closing under @synchronized(self) waits for any in-flight callback, so the
    // caller may release the session right after this returns.
    @synchronized(self) {
        _closed = YES;
    }
    dispatch_sync(_queue, ^{
        [self stopCaptureOnQueueEndingAudio:NO];
        SFSpeechRecognitionTask *task = _task;
        _task = nil;
        if (task != nil && !atomic_load(&_resultDone)) {
            [task cancel];
        }
        [_audioLock lock];
        _request = nil;
        [_audioLock unlock];
        _recognizer = nil;
        _engine = nil;
    });
}

- (void)handleAudioBuffer:(AVAudioPCMBuffer *)buffer {
    if (buffer == nil || atomic_load(&_cancelled) || atomic_load(&_terminal)) {
        return;
    }
    [_audioLock lock];
    BOOL appended = NO;
    if (_acceptingAudio && _request != nil) {
        [_request appendAudioPCMBuffer:buffer];
        appended = YES;
    }
    [_audioLock unlock];
    if (!appended) {
        return;
    }

    double level = INKComputeLevel(buffer);
    uint64_t now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    uint64_t previous = atomic_load(&_lastLevelTicks);
    if (previous != 0 && now >= previous && (now - previous) < kLevelThrottleNanos) {
        return;
    }
    uint64_t expected = previous;
    if (!atomic_compare_exchange_strong(&_lastLevelTicks, &expected, now)) {
        return;
    }

    __weak typeof(self) weakSelf = self;
    dispatch_async(_eventQueue, ^{
        INKDictationController *strongSelf = weakSelf;
        if (strongSelf == nil) {
            return;
        }
        [strongSelf emitLevelIfActive:level];
    });
}

- (void)emitLevelIfActive:(double)level {
    if (atomic_load(&_cancelled) || atomic_load(&_terminal)) {
        return;
    }
    if (!isfinite(level)) {
        return;
    }
    double clamped = level;
    if (clamped < 0.0) {
        clamped = 0.0;
    } else if (clamped > 1.0) {
        clamped = 1.0;
    }
    [self emitEvent:INK_DICTATION_EVENT_LEVEL
               text:nil
              level:clamped
               code:0
           segments:NULL
       segmentCount:0];
}

- (void)handleResult:(SFSpeechRecognitionResult *)result error:(NSError *)error {
    if (atomic_load(&_cancelled) || atomic_load(&_terminal)) {
        return;
    }
    if (result != nil) {
        SFTranscription *transcription = result.bestTranscription;
        NSString *text = transcription.formattedString ?: @"";
        if (text.length > 0) {
            atomic_store(&_hadPartialText, true);
        }
        if (result.isFinal) {
            bool expected = false;
            if (!atomic_compare_exchange_strong(&_terminal, &expected, true)) {
                return;
            }
            atomic_store(&_resultDone, true);
            __weak typeof(self) weakSelf = self;
            dispatch_async(_queue, ^{
                INKDictationController *strongSelf = weakSelf;
                if (strongSelf == nil) {
                    return;
                }
                [strongSelf stopCaptureOnQueueEndingAudio:NO];
            });

            NSArray<SFTranscriptionSegment *> *segments = transcription.segments ?: @[];
            NSUInteger count = MIN(segments.count, kMaxSegments);
            INKDictationSegment *nativeSegments = NULL;
            if (count > 0) {
                nativeSegments = calloc(count, sizeof(INKDictationSegment));
                if (nativeSegments != NULL) {
                    NSUInteger written = 0;
                    for (NSUInteger index = 0; index < count; index++) {
                        SFTranscriptionSegment *segment = segments[index];
                        NSRange range = segment.substringRange;
                        if (range.location == NSNotFound) {
                            continue;
                        }
                        nativeSegments[written].utf16_offset = (int64_t)range.location;
                        nativeSegments[written].timestamp = segment.timestamp;
                        nativeSegments[written].duration = segment.duration;
                        written++;
                    }
                    count = written;
                } else {
                    count = 0;
                }
            }
            [self emitEvent:INK_DICTATION_EVENT_FINAL
                       text:text
                      level:0.0
                       code:0
                   segments:nativeSegments
               segmentCount:count];
            if (nativeSegments != NULL) {
                free(nativeSegments);
            }
            return;
        }
        if (text.length > 0) {
            [self emitEvent:INK_DICTATION_EVENT_PARTIAL
                       text:text
                      level:0.0
                       code:0
                   segments:NULL
               segmentCount:0];
        }
    }
    if (error != nil) {
        bool expected = false;
        if (!atomic_compare_exchange_strong(&_terminal, &expected, true)) {
            return;
        }
        atomic_store(&_resultDone, true);
        const char *errorDomain = error.domain != nil ? error.domain.UTF8String : NULL;
        const char *errorDescription =
            error.localizedDescription != nil ? error.localizedDescription.UTF8String : NULL;
        bool userStopped = atomic_load(&_userStopped);
        bool hadPartialText = atomic_load(&_hadPartialText);
        int32_t status = ink_dictation_status_for_recognition_error(
            errorDomain, (int64_t)error.code, errorDescription, userStopped, hadPartialText);
        // Privacy-safe metadata only: domain/code/flags/status; never transcript
        // text and never the localized description string.
        INKLogDiagnostic([NSString
            stringWithFormat:
                @"recognition error domain=%@ code=%ld userStopped=%d hadPartial=%d -> status=%d",
                error.domain ?: @"(null)", (long)error.code, userStopped ? 1 : 0,
                hadPartialText ? 1 : 0, status]);
        __weak typeof(self) weakSelf = self;
        dispatch_async(_queue, ^{
            INKDictationController *strongSelf = weakSelf;
            if (strongSelf == nil) {
                return;
            }
            [strongSelf stopCaptureOnQueueEndingAudio:NO];
        });
        [self emitEvent:INK_DICTATION_EVENT_ERROR
                   text:nil
                  level:0.0
                   code:status
               segments:NULL
           segmentCount:0];
    }
}

- (void)handleConfigurationChange {
    dispatch_async(_queue, ^{
        [self handleConfigurationChangeOnQueue];
    });
}

- (void)handleConfigurationChangeOnQueue {
    [_audioLock lock];
    BOOL accepting = _acceptingAudio;
    [_audioLock unlock];
    if (!_engineStarted || !accepting) {
        return;
    }
    if (atomic_load(&_cancelled) || atomic_load(&_resultDone)) {
        return;
    }
    bool expected = false;
    if (!atomic_compare_exchange_strong(&_terminal, &expected, true)) {
        return;
    }
    // Audio configuration changed mid-capture (device removed/route changed).
    atomic_store(&_cancelled, true);
    [self stopCaptureOnQueueEndingAudio:NO];
    SFSpeechRecognitionTask *task = _task;
    _task = nil;
    if (task != nil) {
        [task cancel];
    }
    [_audioLock lock];
    _request = nil;
    [_audioLock unlock];
    _recognizer = nil;
    _engine = nil;

    __weak typeof(self) weakSelf = self;
    dispatch_async(_eventQueue, ^{
        INKDictationController *strongSelf = weakSelf;
        if (strongSelf == nil) {
            return;
        }
        [strongSelf emitEvent:INK_DICTATION_EVENT_ERROR
                         text:nil
                        level:0.0
                         code:INK_DICTATION_STATUS_FAILED
                     segments:NULL
                 segmentCount:0];
    });
}

- (void)dealloc {
    atomic_store(&_cancelled, true);
    @synchronized(self) {
        _closed = YES;
    }
    if (_configObserver != nil) {
        [[NSNotificationCenter defaultCenter] removeObserver:_configObserver];
        _configObserver = nil;
    }
    if (_task != nil && !atomic_load(&_resultDone)) {
        [self->_task cancel];
        _task = nil;
    }
    if (_tapInstalled && _engine != nil) {
        @try {
            [_engine.inputNode removeTapOnBus:0];
        } @catch (__unused NSException *exception) {
        }
        _tapInstalled = NO;
    }
    if (_engineStarted && _engine != nil) {
        [_engine stop];
        _engineStarted = NO;
    }
    SFSpeechAudioBufferRecognitionRequest *request = nil;
    BOOL shouldEnd = NO;
    [_audioLock lock];
    _acceptingAudio = NO;
    request = _request;
    _request = nil;
    if (request != nil && !_endedAudio) {
        _endedAudio = YES;
        shouldEnd = YES;
    }
    [_audioLock unlock];
    if (shouldEnd) {
        @try {
            [request endAudio];
        } @catch (__unused NSException *exception) {
        }
    }
    _recognizer = nil;
    _engine = nil;
    _task = nil;
    if (_destroyCallback != NULL) {
        INKDictationDestroyCallback destroy = _destroyCallback;
        void *context = _context;
        _destroyCallback = NULL;
        _context = NULL;
        destroy(context);
    }
}

@end


/* -------------------------------------------------------------------------
 * macOS 26+ SpeechAnalyzer modern path
 *
 * The Swift backend lives in a separate dylib with a macOS 26.0 minimum
 * deployment target. It is loaded lazily with dlopen() only on macOS 26+ so
 * the main executable keeps its macOS 10.13 deployment target and never links
 * the Swift runtime on older systems. When the dylib is missing on macOS 26+,
 * the modern path reports backendUnavailable and never silently falls back to
 * the legacy SFSpeechRecognizer backend.
 * ---------------------------------------------------------------------- */

typedef struct {
    void *library;
    int32_t (*locale_status)(const char *locale_utf8);
    int32_t (*resource_status)(const char *locale_utf8);
    int32_t (*download_resources)(uint64_t request_id,
                                  const char *locale_utf8,
                                  int64_t timeout_ms,
                                  INKDictationResourceProgressCallback callback,
                                  INKDictationDestroyCallback destroy_callback,
                                  void *context);
    int32_t (*cancel_download)(uint64_t request_id);
    int32_t (*start)(uint64_t token,
                     const char *locale_utf8,
                     INKDictationEventCallback event_callback,
                     INKDictationDestroyCallback destroy_callback,
                     void *context,
                     INKDictationCancelProbe cancel_probe,
                     void *cancel_context,
                     void **out_handle);
    void (*stop_capture)(void *handle);
    void (*cancel)(void *handle);
    void (*release)(void *handle);
} INKModernSwiftBridge;

static INKModernSwiftBridge gINKModernBridge;
static dispatch_once_t gINKModernBridgeOnce;

static NSString *INKModernLibraryName(void) {
    return @"libink_dictation_speech.dylib";
}

static NSArray<NSString *> *INKModernLibraryCandidates(void) {
    NSMutableArray<NSString *> *candidates = [NSMutableArray array];
    NSString *name = INKModernLibraryName();
    NSBundle *bundle = [NSBundle mainBundle];
    NSString *frameworks = [bundle privateFrameworksPath];
    if (frameworks.length > 0) {
        [candidates addObject:[frameworks stringByAppendingPathComponent:name]];
    }
    NSURL *bundleURL = [bundle bundleURL];
    if (bundleURL != nil && [[bundleURL pathExtension] isEqualToString:@"app"]) {
        [candidates addObject:[[[bundleURL path] stringByAppendingPathComponent:@"Contents/Frameworks"]
                                  stringByAppendingPathComponent:name]];
    }
    NSString *executable = [bundle executablePath];
    if (executable.length > 0) {
        NSString *executableDir = [executable stringByDeletingLastPathComponent];
        [candidates addObject:[executableDir stringByAppendingPathComponent:name]];
        if ([[executableDir lastPathComponent] isEqualToString:@"deps"]) {
            [candidates addObject:[[executableDir stringByDeletingLastPathComponent]
                                      stringByAppendingPathComponent:name]];
        }
    }
    NSString *resourcePath = bundle.resourcePath;
    if (resourcePath.length > 0) {
        [candidates addObject:[resourcePath stringByAppendingPathComponent:name]];
    }
    return candidates;
}

static bool INKLoadModernSymbol(void *library, const char *name, void *out_symbol) {
    void *symbol = dlsym(library, name);
    if (symbol == NULL) {
        return false;
    }
    memcpy(out_symbol, &symbol, sizeof(symbol));
    return true;
}

static INKModernSwiftBridge *INKGetModernBridge(void) {
    dispatch_once(&gINKModernBridgeOnce, ^{
        NSArray<NSString *> *candidates = INKModernLibraryCandidates();
        void *library = NULL;
        NSString *loadedPath = nil;
        for (NSString *candidate in candidates) {
            library = dlopen(candidate.fileSystemRepresentation, RTLD_NOW | RTLD_LOCAL);
            if (library != NULL) {
                loadedPath = candidate;
                break;
            }
        }
        if (library == NULL) {
            INKLogDiagnostic([NSString
                stringWithFormat:@"modern dictation dylib unavailable (%@)", INKModernLibraryName()]);
            return;
        }
        INKModernSwiftBridge bridge;
        memset(&bridge, 0, sizeof(bridge));
        bridge.library = library;
        bool ok = INKLoadModernSymbol(library, "ink_swift_locale_status", &bridge.locale_status) &&
                  INKLoadModernSymbol(library, "ink_swift_resource_status", &bridge.resource_status) &&
                  INKLoadModernSymbol(library, "ink_swift_download_resources",
                                      &bridge.download_resources) &&
                  INKLoadModernSymbol(library, "ink_swift_cancel_resource_download",
                                      &bridge.cancel_download) &&
                  INKLoadModernSymbol(library, "ink_swift_start", &bridge.start) &&
                  INKLoadModernSymbol(library, "ink_swift_stop_capture", &bridge.stop_capture) &&
                  INKLoadModernSymbol(library, "ink_swift_cancel", &bridge.cancel) &&
                  INKLoadModernSymbol(library, "ink_swift_release", &bridge.release);
        if (!ok) {
            INKLogDiagnostic([NSString
                stringWithFormat:@"modern dictation dylib missing symbols (%@)", loadedPath]);
            dlclose(library);
            return;
        }
        gINKModernBridge = bridge;
        INKLogDiagnostic([NSString
            stringWithFormat:@"modern dictation backend loaded (%@)", loadedPath]);
    });
    if (gINKModernBridge.library == NULL || gINKModernBridge.start == NULL) {
        return NULL;
    }
    return &gINKModernBridge;
}

API_AVAILABLE(macos(26.0))
static bool INKCurrentBundleSupportsModernPrompt(void) {
    NSBundle *bundle = [NSBundle mainBundle];
    if (bundle == nil) {
        return false;
    }
    NSDictionary *info = bundle.infoDictionary;
    NSString *microphone = INKUsageDescriptionString(info, @"NSMicrophoneUsageDescription");
    NSString *path = bundle.bundlePath;
    NSString *identifier = bundle.bundleIdentifier;
    return ink_bundle_supports_microphone_prompt(path.UTF8String, identifier.UTF8String,
                                                 microphone != nil);
}

API_AVAILABLE(macos(26.0))
static int32_t INKModernStatusForLocale(NSString *locale) {
    if (locale.length == 0) {
        return INK_DICTATION_STATUS_LOCALE_UNSUPPORTED;
    }
    INKModernSwiftBridge *bridge = INKGetModernBridge();
    if (bridge == NULL) {
        return INK_DICTATION_STATUS_BACKEND_UNAVAILABLE;
    }
    const char *localeUtf8 = locale.UTF8String;
    if (localeUtf8 == NULL) {
        return INK_DICTATION_STATUS_LOCALE_UNSUPPORTED;
    }
    int32_t localeStatus = bridge->locale_status(localeUtf8);
    if (localeStatus != INK_DICTATION_STATUS_READY) {
        return localeStatus;
    }
    if ([AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio] == nil) {
        return INK_DICTATION_STATUS_NO_AUDIO_DEVICE;
    }
    AVAuthorizationStatus microphone =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (microphone == AVAuthorizationStatusDenied ||
        microphone == AVAuthorizationStatusRestricted) {
        return INK_DICTATION_STATUS_MICROPHONE_DENIED;
    }
    if (microphone == AVAuthorizationStatusNotDetermined) {
        return INK_DICTATION_STATUS_PERMISSION_REQUIRED;
    }
    return bridge->resource_status(localeUtf8);
}

API_AVAILABLE(macos(26.0))
static void INKModernRequestAccess(NSString *locale,
                                   INKDictationPrepareCallback callback,
                                   void *context) {
    if (locale.length == 0) {
        callback(context, INK_DICTATION_STATUS_LOCALE_UNSUPPORTED);
        return;
    }
    INKModernSwiftBridge *bridge = INKGetModernBridge();
    if (bridge == NULL) {
        callback(context, INK_DICTATION_STATUS_BACKEND_UNAVAILABLE);
        return;
    }
    AVAuthorizationStatus microphone =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (microphone == AVAuthorizationStatusDenied ||
        microphone == AVAuthorizationStatusRestricted) {
        callback(context, INK_DICTATION_STATUS_MICROPHONE_DENIED);
        return;
    }
    if (microphone == AVAuthorizationStatusNotDetermined) {
        if (!INKCurrentBundleSupportsModernPrompt()) {
            INKLogDiagnostic(@"Skipping microphone prompt: the host is not a real app bundle "
                             @"with NSMicrophoneUsageDescription.");
            callback(context, INK_DICTATION_STATUS_BACKEND_UNAVAILABLE);
            return;
        }
        [AVCaptureDevice
            requestAccessForMediaType:AVMediaTypeAudio
                  completionHandler:^(BOOL granted) {
                      (void)granted;
                      callback(context, INKModernStatusForLocale(locale));
                  }];
        return;
    }
    callback(context, INKModernStatusForLocale(locale));
}

@interface INKDictationSessionHandle : NSObject
/* Untyped so the wrapper itself stays available at the 10.13 deployment target;
 * only the @available(macOS 10.15) legacy branch casts it to the controller. */
@property(nonatomic, strong, nullable) id legacyController;
@property(nonatomic, assign, nullable) void *modernHandle;
@property(nonatomic, assign) BOOL modern;
@end

@implementation INKDictationSessionHandle
@end

API_AVAILABLE(macos(26.0))
static int32_t INKModernStart(uint64_t token,
                              NSString *locale,
                              INKDictationEventCallback event_callback,
                              INKDictationDestroyCallback destroy_callback,
                              void *context,
                              INKDictationCancelProbe cancel_probe,
                              void *cancel_context,
                              INKDictationSession **out_handle) {
    INKModernSwiftBridge *bridge = INKGetModernBridge();
    if (bridge == NULL) {
        destroy_callback(context);
        return INK_DICTATION_STATUS_BACKEND_UNAVAILABLE;
    }
    if (INKStartCancelled(cancel_probe, cancel_context)) {
        destroy_callback(context);
        return INK_DICTATION_STATUS_CANCELLED;
    }
    int32_t status = INKModernStatusForLocale(locale);
    if (status != INK_DICTATION_STATUS_READY) {
        destroy_callback(context);
        return status;
    }
    if (INKStartCancelled(cancel_probe, cancel_context)) {
        destroy_callback(context);
        return INK_DICTATION_STATUS_CANCELLED;
    }
    void *swiftHandle = NULL;
    int32_t startStatus =
        bridge->start(token, locale.UTF8String, event_callback, destroy_callback, context,
                      cancel_probe, cancel_context, &swiftHandle);
    if (startStatus != INK_DICTATION_STATUS_READY || swiftHandle == NULL) {
        if (swiftHandle != NULL) {
            bridge->cancel(swiftHandle);
            bridge->release(swiftHandle);
        }
        if (startStatus == INK_DICTATION_STATUS_READY) {
            startStatus = INK_DICTATION_STATUS_FAILED;
        }
        return startStatus;
    }
    INKDictationSessionHandle *handle = [[INKDictationSessionHandle alloc] init];
    if (handle == nil) {
        bridge->cancel(swiftHandle);
        bridge->release(swiftHandle);
        return INK_DICTATION_STATUS_FAILED;
    }
    handle.modern = YES;
    handle.modernHandle = swiftHandle;
    *out_handle = (INKDictationSession *)(__bridge_retained void *)handle;
    return INK_DICTATION_STATUS_READY;
}

static INKDictationSessionHandle *INKHandleFromSession(INKDictationSession *session) {
    return (__bridge INKDictationSessionHandle *)(void *)session;
}

int32_t ink_dictation_status(const char *locale_utf8) {
    if (locale_utf8 == NULL) {
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
    @autoreleasepool {
        NSString *locale = [NSString stringWithUTF8String:locale_utf8];
        if (locale == nil) {
            return INK_DICTATION_STATUS_UNSUPPORTED;
        }
        if (@available(macOS 26.0, *)) {
            return INKModernStatusForLocale(locale);
        }
        if (@available(macOS 10.15, *)) {
            return [INKDictationSupport statusForLocale:locale];
        }
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
}

void ink_dictation_request_access(const char *locale_utf8,
                                  INKDictationPrepareCallback callback,
                                  void *context) {
    if (callback == NULL) {
        return;
    }
    @autoreleasepool {
        NSString *locale =
            locale_utf8 != NULL ? [NSString stringWithUTF8String:locale_utf8] : nil;
        if (@available(macOS 26.0, *)) {
            if (locale == nil) {
                callback(context, INK_DICTATION_STATUS_LOCALE_UNSUPPORTED);
                return;
            }
            INKModernRequestAccess(locale, callback, context);
            return;
        }
        if (@available(macOS 10.15, *)) {
            [INKDictationSupport requestAccessWithCallback:^(int32_t status) {
                callback(context, status);
            }];
            return;
        }
        callback(context, INK_DICTATION_STATUS_UNSUPPORTED);
    }
}

static int32_t INKFinishResourceDownloadBeforeStart(
    INKDictationDestroyCallback destroy_callback,
    void *context,
    int32_t status) {
    if (destroy_callback != NULL) {
        destroy_callback(context);
    }
    return status;
}

int32_t ink_dictation_download_resources(
    uint64_t request_id,
    const char *locale_utf8,
    int64_t timeout_ms,
    INKDictationResourceProgressCallback progress_callback,
    INKDictationDestroyCallback progress_destroy_callback,
    void *context) {
    if (locale_utf8 == NULL) {
        return INKFinishResourceDownloadBeforeStart(
            progress_destroy_callback, context, INK_DICTATION_STATUS_LOCALE_UNSUPPORTED);
    }
    @autoreleasepool {
        if (@available(macOS 26.0, *)) {
            NSString *locale = [NSString stringWithUTF8String:locale_utf8];
            if (locale == nil) {
                return INKFinishResourceDownloadBeforeStart(
                    progress_destroy_callback, context, INK_DICTATION_STATUS_LOCALE_UNSUPPORTED);
            }
            INKModernSwiftBridge *bridge = INKGetModernBridge();
            if (bridge == NULL) {
                return INKFinishResourceDownloadBeforeStart(
                    progress_destroy_callback, context, INK_DICTATION_STATUS_BACKEND_UNAVAILABLE);
            }
            return bridge->download_resources(
                request_id, locale_utf8, timeout_ms, progress_callback,
                progress_destroy_callback, context);
        }
        return INKFinishResourceDownloadBeforeStart(
            progress_destroy_callback, context, INK_DICTATION_STATUS_UNSUPPORTED);
    }
}

int32_t ink_dictation_cancel_resource_download(uint64_t request_id) {
    if (request_id == 0) {
        return 0;
    }
    @autoreleasepool {
        if (@available(macOS 26.0, *)) {
            INKModernSwiftBridge *bridge = INKGetModernBridge();
            if (bridge == NULL || bridge->cancel_download == NULL) {
                return 0;
            }
            return bridge->cancel_download(request_id);
        }
        return 0;
    }
}

int32_t ink_dictation_start(uint64_t token,
                            const char *locale_utf8,
                            INKDictationEventCallback event_callback,
                            INKDictationDestroyCallback destroy_callback,
                            void *context,
                            INKDictationCancelProbe cancel_probe,
                            void *cancel_context,
                            INKDictationSession **out_handle) {
    if (out_handle != NULL) {
        *out_handle = NULL;
    }
    if (event_callback == NULL || destroy_callback == NULL || locale_utf8 == NULL ||
        out_handle == NULL) {
        if (destroy_callback != NULL) {
            destroy_callback(context);
        }
        return INK_DICTATION_STATUS_FAILED;
    }
    @autoreleasepool {
        NSString *locale = [NSString stringWithUTF8String:locale_utf8];
        if (locale == nil) {
            destroy_callback(context);
            return INK_DICTATION_STATUS_UNSUPPORTED;
        }
        if (@available(macOS 26.0, *)) {
            return INKModernStart(token, locale, event_callback, destroy_callback, context,
                                  cancel_probe, cancel_context, out_handle);
        }
        if (@available(macOS 10.15, *)) {
            if (INKStartCancelled(cancel_probe, cancel_context)) {
                destroy_callback(context);
                return INK_DICTATION_STATUS_CANCELLED;
            }
            INKDictationController *controller =
                [[INKDictationController alloc] initWithToken:token
                                                eventCallback:event_callback
                                              destroyCallback:destroy_callback
                                                      context:context];
            if (controller == nil) {
                destroy_callback(context);
                return INK_DICTATION_STATUS_FAILED;
            }
            int32_t status = [controller startWithLocale:locale
                                             cancelProbe:cancel_probe
                                           cancelContext:cancel_context];
            if (status != INK_DICTATION_STATUS_READY) {
                return status;
            }
            INKDictationSessionHandle *handle = [[INKDictationSessionHandle alloc] init];
            if (handle == nil) {
                [controller cancel];
                return INK_DICTATION_STATUS_FAILED;
            }
            handle.modern = NO;
            handle.legacyController = controller;
            *out_handle = (INKDictationSession *)(__bridge_retained void *)handle;
            return INK_DICTATION_STATUS_READY;
        }
        destroy_callback(context);
        return INK_DICTATION_STATUS_UNSUPPORTED;
    }
}

void ink_dictation_stop_capture(INKDictationSession *session) {
    if (session == NULL) {
        return;
    }
    @autoreleasepool {
        INKDictationSessionHandle *handle = INKHandleFromSession(session);
        if (handle.modern) {
            if (@available(macOS 26.0, *)) {
                INKModernSwiftBridge *bridge = INKGetModernBridge();
                if (bridge != NULL && handle.modernHandle != NULL) {
                    bridge->stop_capture(handle.modernHandle);
                }
            }
            return;
        }
        if (@available(macOS 10.15, *)) {
            [(INKDictationController *)handle.legacyController stopCapture];
        }
    }
}

void ink_dictation_cancel(INKDictationSession *session) {
    if (session == NULL) {
        return;
    }
    @autoreleasepool {
        INKDictationSessionHandle *handle = INKHandleFromSession(session);
        if (handle.modern) {
            if (@available(macOS 26.0, *)) {
                INKModernSwiftBridge *bridge = INKGetModernBridge();
                if (bridge != NULL && handle.modernHandle != NULL) {
                    bridge->cancel(handle.modernHandle);
                }
            }
            return;
        }
        if (@available(macOS 10.15, *)) {
            [(INKDictationController *)handle.legacyController cancel];
        }
    }
}

void ink_dictation_release(INKDictationSession *session) {
    if (session == NULL) {
        return;
    }
    @autoreleasepool {
        INKDictationSessionHandle *handle =
            (__bridge_transfer INKDictationSessionHandle *)(void *)session;
        if (handle.modern) {
            void *swiftHandle = handle.modernHandle;
            handle.modernHandle = NULL;
            if (@available(macOS 26.0, *)) {
                INKModernSwiftBridge *bridge = INKGetModernBridge();
                if (bridge != NULL && swiftHandle != NULL) {
                    bridge->release(swiftHandle);
                }
            }
            return;
        }
        (void)handle;
    }
}

static const char *const kINKSystemSettingsFallbackURL = "x-apple.systempreferences:";

const char *ink_dictation_system_settings_url(int32_t target, int32_t candidate_index) {
    if (candidate_index < 0) {
        return NULL;
    }
    switch (target) {
        case INK_DICTATION_SYSTEM_SETTINGS_DICTATION:
            switch (candidate_index) {
                case 0:
                    return "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation";
                case 1:
                    return "x-apple.systempreferences:com.apple.preference.keyboard?Dictation";
                case 2:
                    return kINKSystemSettingsFallbackURL;
                default:
                    return NULL;
            }
        case INK_DICTATION_SYSTEM_SETTINGS_MICROPHONE:
            switch (candidate_index) {
                case 0:
                    return "x-apple.systempreferences:com.apple.preference.security"
                           "?Privacy_Microphone";
                case 1:
                    return kINKSystemSettingsFallbackURL;
                default:
                    return NULL;
            }
        case INK_DICTATION_SYSTEM_SETTINGS_SPEECH_RECOGNITION:
            switch (candidate_index) {
                case 0:
                    return "x-apple.systempreferences:com.apple.preference.security"
                           "?Privacy_SpeechRecognition";
                case 1:
                    return kINKSystemSettingsFallbackURL;
                default:
                    return NULL;
            }
        default:
            return NULL;
    }
}

static bool INKOpenSystemSettingsURL(NSString *string) {
    if (string.length == 0) {
        return false;
    }
    NSURL *url = [NSURL URLWithString:string];
    if (url == nil) {
        return false;
    }
    __block BOOL opened = NO;
    void (^openBlock)(void) = ^{
        opened = [[NSWorkspace sharedWorkspace] openURL:url];
    };
    if ([NSThread isMainThread]) {
        openBlock();
    } else {
        dispatch_sync(dispatch_get_main_queue(), openBlock);
    }
    return opened;
}

int32_t ink_dictation_open_system_settings(int32_t target) {
    for (int32_t index = 0;; index++) {
        const char *candidate = ink_dictation_system_settings_url(target, index);
        if (candidate == NULL) {
            break;
        }
        NSString *string = [NSString stringWithUTF8String:candidate];
        if (string != nil && INKOpenSystemSettingsURL(string)) {
            return 0;
        }
    }
    return 1;
}
