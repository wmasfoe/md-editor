use serde::{Deserialize, Serialize};

/// Shared status/error codes returned by the native macOS bridge.
///
/// 非 macOS 的 stub 后端只返回 `Unsupported`，部分原生告警状态仅由 macOS
/// 桥或测试构造；整个枚举仍保留两端一致，避免按平台裁剪契约。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum DictationStatus {
    Ready,
    PermissionRequired,
    MicrophoneDenied,
    SpeechDenied,
    Unsupported,
    Unavailable,
    LocaleUnsupported,
    ResourcesRequired,
    BackendUnavailable,
    NoAudioDevice,
    /// Transient status-query failure (for example a metadata timeout). Never
    /// reported as a permanent unsupported/unavailable verdict.
    TransientFailure,
}

impl DictationStatus {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::PermissionRequired => "permissionRequired",
            Self::MicrophoneDenied => "microphoneDenied",
            Self::SpeechDenied => "speechDenied",
            Self::Unsupported => "unsupported",
            Self::Unavailable => "unavailable",
            Self::LocaleUnsupported => "localeUnsupported",
            Self::ResourcesRequired => "resourcesRequired",
            Self::BackendUnavailable => "backendUnavailable",
            Self::NoAudioDevice => "noAudioDevice",
            Self::TransientFailure => "transientFailure",
        }
    }

    /// Maps a non-ready status to the rejection code used by `dictation_start`.
    pub(crate) fn to_error(self) -> Option<DictationError> {
        match self {
            Self::Ready => None,
            Self::PermissionRequired => Some(DictationError::PermissionRequired),
            Self::MicrophoneDenied => Some(DictationError::MicrophoneDenied),
            Self::SpeechDenied => Some(DictationError::SpeechDenied),
            Self::Unsupported => Some(DictationError::Unsupported),
            Self::Unavailable => Some(DictationError::Unavailable),
            Self::LocaleUnsupported => Some(DictationError::LocaleUnsupported),
            Self::ResourcesRequired => Some(DictationError::ResourcesRequired),
            Self::BackendUnavailable => Some(DictationError::BackendUnavailable),
            Self::NoAudioDevice => Some(DictationError::NoAudioDevice),
            Self::TransientFailure => Some(DictationError::Failed),
        }
    }

    /// Maps the integer status shared with the ObjC FFI; only the macOS bridge
    /// and cross-platform tests decode these codes.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn from_native_code(code: i32) -> Self {
        match code {
            0 => Self::Ready,
            1 => Self::PermissionRequired,
            2 => Self::MicrophoneDenied,
            3 => Self::SpeechDenied,
            4 => Self::Unsupported,
            9 => Self::TransientFailure,
            11 => Self::LocaleUnsupported,
            12 => Self::ResourcesRequired,
            13 => Self::BackendUnavailable,
            14 => Self::NoAudioDevice,
            _ => Self::Unavailable,
        }
    }
}

/// Error codes accepted by `dictation_start`/`dictation_stop` and error events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DictationError {
    PermissionRequired,
    MicrophoneDenied,
    SpeechDenied,
    Unsupported,
    Unavailable,
    Busy,
    NoSpeech,
    Timeout,
    Failed,
    Cancelled,
    LocaleUnsupported,
    ResourcesRequired,
    BackendUnavailable,
    NoAudioDevice,
    ResourceDownloadFailed,
}

impl DictationError {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::PermissionRequired => "permissionRequired",
            Self::MicrophoneDenied => "microphoneDenied",
            Self::SpeechDenied => "speechDenied",
            Self::Unsupported => "unsupported",
            Self::Unavailable => "unavailable",
            Self::Busy => "busy",
            Self::NoSpeech => "noSpeech",
            Self::Timeout => "timeout",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::LocaleUnsupported => "localeUnsupported",
            Self::ResourcesRequired => "resourcesRequired",
            Self::BackendUnavailable => "backendUnavailable",
            Self::NoAudioDevice => "noAudioDevice",
            Self::ResourceDownloadFailed => "resourceDownloadFailed",
        }
    }

    /// Maps the integer error shared with the ObjC FFI; only the macOS bridge
    /// and cross-platform tests decode these codes.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) fn from_native_code(code: i32) -> Self {
        match code {
            1 => Self::PermissionRequired,
            2 => Self::MicrophoneDenied,
            3 => Self::SpeechDenied,
            4 => Self::Unsupported,
            5 => Self::Unavailable,
            6 => Self::Busy,
            7 => Self::NoSpeech,
            8 => Self::Timeout,
            10 => Self::Cancelled,
            11 => Self::LocaleUnsupported,
            12 => Self::ResourcesRequired,
            13 => Self::BackendUnavailable,
            14 => Self::NoAudioDevice,
            15 => Self::ResourceDownloadFailed,
            _ => Self::Failed,
        }
    }
}

/// Whitelisted macOS System Settings destinations the dictation UI may open.
///
/// The renderer never sends an arbitrary URL: the Tauri command carries only
/// this closed enum, which maps to fixed candidate URLs inside the ObjC bridge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DictationSystemSettingsTarget {
    Dictation,
    Microphone,
    SpeechRecognition,
}

impl DictationSystemSettingsTarget {
    /// Integer code shared with the ObjC FFI (`INKDictationSystemSettingsTarget`).
    /// The non-macOS stub intentionally ignores the target, so this is only
    /// consumed by the macOS bridge and tests.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) const fn native_code(self) -> i32 {
        match self {
            Self::Dictation => 0,
            Self::Microphone => 1,
            Self::SpeechRecognition => 2,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct DictationPause {
    /// UTF-16 code-unit offset of the first character after the pause in
    /// `formattedString`.
    pub offset: usize,
    /// Duration of the pause between adjacent speech segments in milliseconds.
    pub ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum DictationEvent {
    Listening,
    Level {
        level: f64,
    },
    Partial {
        text: String,
    },
    Final {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pauses: Option<Vec<DictationPause>>,
    },
    Error {
        code: &'static str,
    },
    /// Session-matched native cleanup completion notification. Not a business
    /// UI state transition; lets the renderer release the audio mute gate for
    /// the original session even after UI idle/unmount or delayed cleanup.
    Stopped {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
}

/// Progress event for an explicit macOS 26+ speech asset download.
/// `fraction` is omitted while the system only reports indeterminate progress.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum DictationResourceEvent {
    Progress {
        #[serde(skip_serializing_if = "Option::is_none")]
        fraction: Option<f64>,
    },
}

/// Segment geometry provided by SFTranscriptionSegment. `utf16_offset` is the
/// segment's `substringRange.location` inside the formatted transcript and the
/// timestamps are seconds in the recognition audio stream.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TranscriptionSegment {
    pub utf16_offset: usize,
    pub timestamp: f64,
    pub duration: f64,
}

/// Events emitted by a native/simulated backend for a single session token.
///
/// 非 macOS 的 stub 后端不会发出事件（只有测试会构造），因此整个枚举在
/// 非 macOS 库目标下允许 dead_code，但 `service` 的事件归约逻辑仍需保留。
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum NativeEvent {
    Level(f64),
    Partial(String),
    Final {
        text: String,
        segments: Vec<TranscriptionSegment>,
    },
    Error(DictationError),
}

const PAUSE_THRESHOLD_SECS: f64 = 0.350;

/// Computes reliable pauses (>= 350 ms) between adjacent speech segments.
///
/// Offsets are UTF-16 code-unit indices into `text`, matching
/// `SFTranscriptionSegment.substringRange.location` and JavaScript string
/// indexing. Malformed segments or offsets outside the transcript are ignored.
pub(crate) fn compute_pauses(text: &str, segments: &[TranscriptionSegment]) -> Vec<DictationPause> {
    let utf16_len = text.encode_utf16().count();
    let mut pauses: Vec<DictationPause> = Vec::new();
    let mut previous_valid: Option<TranscriptionSegment> = None;

    for segment in segments {
        if !segment.timestamp.is_finite() || !segment.duration.is_finite() || segment.duration < 0.0
        {
            continue;
        }
        if let Some(previous) = previous_valid {
            let previous_end = previous.timestamp + previous.duration;
            let gap = segment.timestamp - previous_end;
            let offset = segment.utf16_offset;
            let offset_is_usable = offset > previous.utf16_offset && offset < utf16_len;
            if gap.is_finite() && gap >= PAUSE_THRESHOLD_SECS - 1e-9 && offset_is_usable {
                let ms_rounded = (gap * 1000.0).round();
                if ms_rounded.is_finite() && ms_rounded >= 350.0 {
                    let offset_already_recorded = pauses
                        .last()
                        .is_some_and(|previous_pause| previous_pause.offset == offset);
                    if !offset_already_recorded {
                        pauses.push(DictationPause {
                            offset,
                            ms: ms_rounded as u64,
                        });
                    }
                }
            }
        }
        previous_valid = Some(*segment);
    }

    pauses
}

/// Plausible BCP 47 tag check used before reaching the macOS APIs.
pub(crate) fn is_plausible_bcp47_locale(locale: &str) -> bool {
    if locale.is_empty() || locale.len() > 64 || !locale.is_ascii() {
        return false;
    }
    let mut subtags = locale.split('-');
    let Some(primary) = subtags.next() else {
        return false;
    };
    if !(1..=8).contains(&primary.len()) || !primary.bytes().all(|byte| byte.is_ascii_alphabetic())
    {
        return false;
    }
    for subtag in subtags {
        if subtag.is_empty()
            || subtag.len() > 8
            || !subtag.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return false;
        }
    }
    true
}

pub(crate) fn is_valid_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 256
        && !session_id.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
}
