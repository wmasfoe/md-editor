//! # 本地推理运行时结构化错误
//!
//! 运行时缺失 / 损坏 / 不兼容等失败必须通过稳定错误码暴露给前端，前端按 `code`
//! 分支处理，禁止依赖错误文案字符串匹配。Tauri 命令错误使用 [`LocalAiError`] 信封：
//! 结构化运行时错误序列化为 `{ code, message }`，其余历史错误保持纯字符串以兼容现有调用。

use std::fmt;

use serde::Serialize;

/// 本地推理运行时错误码。序列化值与前端共享契约保持一致。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) enum RuntimeErrorCode {
    #[serde(rename = "local-ai-runtime-missing")]
    Missing,
    #[serde(rename = "local-ai-runtime-incompatible")]
    Incompatible,
    #[serde(rename = "local-ai-runtime-corrupt")]
    Corrupt,
    #[serde(rename = "local-ai-runtime-unsupported-platform")]
    UnsupportedPlatform,
    #[serde(rename = "local-ai-runtime-manifest-invalid")]
    ManifestInvalid,
    #[serde(rename = "local-ai-runtime-signature-invalid")]
    SignatureInvalid,
    #[serde(rename = "local-ai-runtime-network-error")]
    Network,
    #[serde(rename = "local-ai-runtime-download-cancelled")]
    DownloadCancelled,
    #[serde(rename = "local-ai-runtime-download-failed")]
    DownloadFailed,
    #[serde(rename = "local-ai-runtime-archive-invalid")]
    ArchiveInvalid,
    #[serde(rename = "local-ai-runtime-install-failed")]
    InstallFailed,
    #[serde(rename = "local-ai-runtime-delete-failed")]
    DeleteFailed,
    #[serde(rename = "local-ai-runtime-busy")]
    Busy,
    #[serde(rename = "local-ai-runtime-io-error")]
    Io,
}

impl RuntimeErrorCode {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "local-ai-runtime-missing",
            Self::Incompatible => "local-ai-runtime-incompatible",
            Self::Corrupt => "local-ai-runtime-corrupt",
            Self::UnsupportedPlatform => "local-ai-runtime-unsupported-platform",
            Self::ManifestInvalid => "local-ai-runtime-manifest-invalid",
            Self::SignatureInvalid => "local-ai-runtime-signature-invalid",
            Self::Network => "local-ai-runtime-network-error",
            Self::DownloadCancelled => "local-ai-runtime-download-cancelled",
            Self::DownloadFailed => "local-ai-runtime-download-failed",
            Self::ArchiveInvalid => "local-ai-runtime-archive-invalid",
            Self::InstallFailed => "local-ai-runtime-install-failed",
            Self::DeleteFailed => "local-ai-runtime-delete-failed",
            Self::Busy => "local-ai-runtime-busy",
            Self::Io => "local-ai-runtime-io-error",
        }
    }
}

impl fmt::Display for RuntimeErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 可序列化的本地推理运行时错误。前端收到 `{ code, message }`。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalAiRuntimeError {
    pub(crate) code: RuntimeErrorCode,
    pub(crate) message: String,
}

impl LocalAiRuntimeError {
    pub(crate) fn new(code: RuntimeErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub(crate) fn missing(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::Missing, message)
    }

    pub(crate) fn incompatible(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::Incompatible, message)
    }

    pub(crate) fn corrupt(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::Corrupt, message)
    }

    pub(crate) fn manifest_invalid(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::ManifestInvalid, message)
    }

    pub(crate) fn signature_invalid(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::SignatureInvalid, message)
    }

    pub(crate) fn network(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::Network, message)
    }

    pub(crate) fn cancelled(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::DownloadCancelled, message)
    }

    pub(crate) fn download_failed(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::DownloadFailed, message)
    }

    pub(crate) fn archive_invalid(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::ArchiveInvalid, message)
    }

    pub(crate) fn install_failed(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::InstallFailed, message)
    }

    pub(crate) fn delete_failed(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::DeleteFailed, message)
    }

    pub(crate) fn io(message: impl Into<String>) -> Self {
        Self::new(RuntimeErrorCode::Io, message)
    }
}

impl fmt::Display for LocalAiRuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for LocalAiRuntimeError {}

/// Tauri 命令统一错误信封：结构化运行时错误序列化为对象，历史错误保持字符串。
/// 前端通过 `error.code` 可靠识别运行时错误，无需匹配错误文案。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub(crate) enum LocalAiError {
    Runtime(LocalAiRuntimeError),
    Message(String),
}

impl LocalAiError {
    pub(crate) fn message(&self) -> &str {
        match self {
            Self::Runtime(error) => &error.message,
            Self::Message(message) => message,
        }
    }
}

impl From<String> for LocalAiError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<LocalAiRuntimeError> for LocalAiError {
    fn from(error: LocalAiRuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<LocalAiError> for String {
    fn from(error: LocalAiError) -> Self {
        match error {
            LocalAiError::Runtime(error) => error.message,
            LocalAiError::Message(message) => message,
        }
    }
}

impl fmt::Display for LocalAiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for LocalAiError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_structured_runtime_error_and_plain_message() {
        let runtime = LocalAiError::Runtime(LocalAiRuntimeError::missing("请安装运行时"));
        assert_eq!(
            serde_json::to_value(&runtime).unwrap(),
            serde_json::json!({
                "code": "local-ai-runtime-missing",
                "message": "请安装运行时"
            })
        );
        let message = LocalAiError::Message("普通错误".to_string());
        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            serde_json::json!("普通错误")
        );
    }

    #[test]
    fn runtime_error_codes_are_stable_kebab_strings() {
        assert_eq!(
            RuntimeErrorCode::Missing.as_str(),
            "local-ai-runtime-missing"
        );
        assert_eq!(
            RuntimeErrorCode::Incompatible.as_str(),
            "local-ai-runtime-incompatible"
        );
        assert_eq!(
            RuntimeErrorCode::Corrupt.as_str(),
            "local-ai-runtime-corrupt"
        );
    }
}
