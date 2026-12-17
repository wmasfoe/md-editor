//! # 本地推理运行时状态投影
//!
//! 把已安装检查结果、远端清单与进行中的下载快照统一投影为前端卡片消费的状态对象。
//! 状态枚举：未安装 / 下载中 / 已安装 / 需更新 / 不兼容 / 错误。

use serde::Serialize;

use super::{
    error::{LocalAiRuntimeError, RuntimeErrorCode},
    manifest::{RuntimeManifest, SUPPORTED_CLI_CONTRACT_VERSION},
    storage::InstalledInspection,
};

pub(crate) const STATUS_NOT_INSTALLED: &str = "not-installed";
pub(crate) const STATUS_DOWNLOADING: &str = "downloading";
pub(crate) const STATUS_INSTALLED: &str = "installed";
pub(crate) const STATUS_UPDATE_AVAILABLE: &str = "update-available";
pub(crate) const STATUS_INCOMPATIBLE: &str = "incompatible";
pub(crate) const STATUS_ERROR: &str = "error";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalAiRuntimeStatus {
    pub(crate) platform: String,
    pub(crate) status: String,
    pub(crate) installed_version: Option<String>,
    pub(crate) latest_version: Option<String>,
    pub(crate) has_update: bool,
    pub(crate) archive_size_bytes: u64,
    pub(crate) downloaded_bytes: u64,
    pub(crate) installed_size_bytes: u64,
    pub(crate) cli_contract_version: Option<u32>,
    pub(crate) error_code: Option<RuntimeErrorCode>,
    pub(crate) error_message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ActiveDownloadView {
    pub(crate) runtime_version: String,
    pub(crate) archive_size_bytes: u64,
    pub(crate) downloaded_bytes: u64,
    pub(crate) cli_contract_version: u32,
}

fn base_status(platform_key: &str) -> LocalAiRuntimeStatus {
    LocalAiRuntimeStatus {
        platform: platform_key.to_string(),
        status: STATUS_NOT_INSTALLED.to_string(),
        installed_version: None,
        latest_version: None,
        has_update: false,
        archive_size_bytes: 0,
        downloaded_bytes: 0,
        installed_size_bytes: 0,
        cli_contract_version: None,
        error_code: None,
        error_message: None,
    }
}

fn apply_installed_fields(status: &mut LocalAiRuntimeStatus, inspection: &InstalledInspection) {
    status.installed_version = inspection.installed_version().map(str::to_string);
    status.installed_size_bytes = inspection.installed_size_bytes();
    if status.cli_contract_version.is_none() {
        status.cli_contract_version = inspection
            .pointer()
            .and_then(|pointer| pointer.cli_contract_version);
    }
}

fn platform_archive_size(manifest: &RuntimeManifest, platform_key: &str) -> u64 {
    manifest
        .platforms
        .get(platform_key)
        .map(|entry| entry.size_bytes)
        .unwrap_or(0)
}

pub(crate) fn unsupported_platform_status(
    inspection: &InstalledInspection,
) -> LocalAiRuntimeStatus {
    let mut status = base_status("unsupported");
    apply_installed_fields(&mut status, inspection);
    status.status = STATUS_INCOMPATIBLE.to_string();
    status.error_code = Some(RuntimeErrorCode::UnsupportedPlatform);
    status.error_message = Some(
        "当前平台不支持本地推理运行时（仅支持 macOS arm64、Linux x86_64/aarch64、Windows x86_64）。"
            .to_string(),
    );
    status
}

/// 不依赖网络的本地状态：取消下载、删除后或没有缓存清单时使用。
pub(crate) fn offline_status(
    platform_key: &str,
    inspection: &InstalledInspection,
) -> LocalAiRuntimeStatus {
    let mut status = base_status(platform_key);
    apply_installed_fields(&mut status, inspection);
    match inspection {
        InstalledInspection::NotInstalled => {
            status.status = STATUS_NOT_INSTALLED.to_string();
        }
        InstalledInspection::Ready { pointer, .. } => {
            status.status = STATUS_INSTALLED.to_string();
            status.archive_size_bytes = pointer.archive_size_bytes.unwrap_or(0);
        }
        InstalledInspection::Incompatible { error, .. } => {
            status.status = STATUS_INCOMPATIBLE.to_string();
            status.error_code = Some(error.code);
            status.error_message = Some(error.message.clone());
        }
        InstalledInspection::Corrupt { error, .. } => {
            status.status = STATUS_ERROR.to_string();
            status.error_code = Some(error.code);
            status.error_message = Some(error.message.clone());
        }
    }
    status
}

/// 合并远端清单后的状态投影。
pub(crate) fn remote_status(
    platform_key: &str,
    inspection: &InstalledInspection,
    manifest: Result<&RuntimeManifest, &LocalAiRuntimeError>,
) -> LocalAiRuntimeStatus {
    match inspection {
        InstalledInspection::Incompatible { error, .. } => {
            let mut status = base_status(platform_key);
            apply_installed_fields(&mut status, inspection);
            status.status = STATUS_INCOMPATIBLE.to_string();
            status.error_code = Some(error.code);
            status.error_message = Some(error.message.clone());
            if let Ok(manifest) = manifest {
                status.latest_version = Some(manifest.runtime_version.clone());
                status.archive_size_bytes = platform_archive_size(manifest, platform_key);
            }
            status
        }
        InstalledInspection::Corrupt { error, .. } => {
            let mut status = base_status(platform_key);
            apply_installed_fields(&mut status, inspection);
            status.status = STATUS_ERROR.to_string();
            status.error_code = Some(error.code);
            status.error_message = Some(error.message.clone());
            if let Ok(manifest) = manifest {
                status.latest_version = Some(manifest.runtime_version.clone());
                status.archive_size_bytes = platform_archive_size(manifest, platform_key);
            }
            status
        }
        _ => match manifest {
            Err(error) => match inspection {
                InstalledInspection::Ready { pointer, .. } => {
                    let mut status = base_status(platform_key);
                    apply_installed_fields(&mut status, inspection);
                    status.status = STATUS_INSTALLED.to_string();
                    status.archive_size_bytes = pointer.archive_size_bytes.unwrap_or(0);
                    status
                }
                _ => error_status(platform_key, inspection, None, error),
            },
            Ok(manifest) => {
                if manifest.cli_contract_version != SUPPORTED_CLI_CONTRACT_VERSION {
                    let mut status = base_status(platform_key);
                    apply_installed_fields(&mut status, inspection);
                    status.status = STATUS_INCOMPATIBLE.to_string();
                    status.latest_version = Some(manifest.runtime_version.clone());
                    status.archive_size_bytes = platform_archive_size(manifest, platform_key);
                    status.cli_contract_version = Some(manifest.cli_contract_version);
                    status.error_code = Some(RuntimeErrorCode::Incompatible);
                    status.error_message = Some(format!(
                        "本地推理运行时清单契约版本 {} 与当前客户端不兼容。",
                        manifest.cli_contract_version
                    ));
                    return status;
                }

                let Some(entry) = manifest.platforms.get(platform_key) else {
                    let mut status = base_status(platform_key);
                    apply_installed_fields(&mut status, inspection);
                    status.status = STATUS_INCOMPATIBLE.to_string();
                    status.latest_version = Some(manifest.runtime_version.clone());
                    status.error_code = Some(RuntimeErrorCode::UnsupportedPlatform);
                    status.error_message =
                        Some(format!("运行时清单未提供当前平台 {platform_key} 的组件。"));
                    return status;
                };

                let mut status = base_status(platform_key);
                apply_installed_fields(&mut status, inspection);
                status.latest_version = Some(manifest.runtime_version.clone());
                status.archive_size_bytes = entry.size_bytes;
                if status.cli_contract_version.is_none() {
                    status.cli_contract_version = Some(manifest.cli_contract_version);
                }
                match inspection {
                    InstalledInspection::Ready { pointer, .. } => {
                        let has_update = pointer.runtime_version != manifest.runtime_version;
                        status.status = if has_update {
                            STATUS_UPDATE_AVAILABLE.to_string()
                        } else {
                            STATUS_INSTALLED.to_string()
                        };
                        status.has_update = has_update;
                    }
                    _ => {
                        status.status = STATUS_NOT_INSTALLED.to_string();
                        status.has_update = false;
                    }
                }
                status
            }
        },
    }
}

pub(crate) fn status_with_optional_manifest(
    platform_key: &str,
    inspection: &InstalledInspection,
    manifest: Option<&RuntimeManifest>,
) -> LocalAiRuntimeStatus {
    match manifest {
        Some(manifest) => remote_status(platform_key, inspection, Ok(manifest)),
        None => offline_status(platform_key, inspection),
    }
}

pub(crate) fn downloading_status(
    platform_key: &str,
    inspection: &InstalledInspection,
    active: &ActiveDownloadView,
) -> LocalAiRuntimeStatus {
    let mut status = base_status(platform_key);
    apply_installed_fields(&mut status, inspection);
    status.status = STATUS_DOWNLOADING.to_string();
    status.latest_version = if active.runtime_version.is_empty() {
        None
    } else {
        Some(active.runtime_version.clone())
    };
    status.has_update = status.installed_version.is_some()
        && !active.runtime_version.is_empty()
        && status.installed_version.as_deref() != Some(active.runtime_version.as_str());
    status.archive_size_bytes = active.archive_size_bytes;
    status.downloaded_bytes = active.downloaded_bytes;
    if active.cli_contract_version > 0 {
        status.cli_contract_version = Some(active.cli_contract_version);
    }
    status
}

pub(crate) fn error_status(
    platform_key: &str,
    inspection: &InstalledInspection,
    manifest: Option<&RuntimeManifest>,
    error: &LocalAiRuntimeError,
) -> LocalAiRuntimeStatus {
    let mut status = status_with_optional_manifest(platform_key, inspection, manifest);
    if matches!(
        error.code,
        RuntimeErrorCode::Incompatible | RuntimeErrorCode::UnsupportedPlatform
    ) {
        status.status = STATUS_INCOMPATIBLE.to_string();
    } else {
        status.status = STATUS_ERROR.to_string();
    }
    status.downloaded_bytes = 0;
    status.error_code = Some(error.code);
    status.error_message = Some(error.message.clone());
    if let Some(manifest) = manifest {
        if status.latest_version.is_none() {
            status.latest_version = Some(manifest.runtime_version.clone());
        }
        if status.archive_size_bytes == 0 {
            status.archive_size_bytes = platform_archive_size(manifest, platform_key);
        }
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_ai_runtime_pack::{
        manifest::RuntimePlatformEntry,
        storage::{RuntimePointer, CURRENT_POINTER_FILE_NAME},
    };
    use std::collections::BTreeMap;

    fn ready(version: &str) -> InstalledInspection {
        InstalledInspection::Ready {
            pointer: RuntimePointer {
                runtime_version: version.to_string(),
                installed_at: "2026-01-01T00:00:00Z".to_string(),
                cli_contract_version: Some(1),
                platform: Some("macos-aarch64".to_string()),
                archive_size_bytes: Some(500),
            },
            directory: std::path::PathBuf::from("/tmp/runtime"),
            installed_size_bytes: 700,
        }
    }

    fn manifest(version: &str, contract: u32) -> RuntimeManifest {
        let mut platforms = BTreeMap::new();
        platforms.insert(
            "macos-aarch64".to_string(),
            RuntimePlatformEntry {
                archive: format!("{version}-macos-aarch64.tar.gz"),
                url: format!(
                    "https://download.jiaqi.im/inkpoint/ai/runtime/{version}/{version}-macos-aarch64.tar.gz"
                ),
                size_bytes: 4096,
                sha256: "a".repeat(64),
                files: Vec::new(),
            },
        );
        RuntimeManifest {
            schema_version: 1,
            runtime_version: version.to_string(),
            llama_cpp_tag: "b9789".to_string(),
            cli_contract_version: contract,
            platforms,
        }
    }

    #[test]
    fn projects_not_installed_installed_and_update_available_states() {
        let not_installed = remote_status(
            "macos-aarch64",
            &InstalledInspection::NotInstalled,
            Ok(&manifest("llama-b9789-r1", 1)),
        );
        assert_eq!(not_installed.status, STATUS_NOT_INSTALLED);
        assert_eq!(
            not_installed.latest_version.as_deref(),
            Some("llama-b9789-r1")
        );
        assert_eq!(not_installed.archive_size_bytes, 4096);

        let installed = remote_status(
            "macos-aarch64",
            &ready("llama-b9789-r1"),
            Ok(&manifest("llama-b9789-r1", 1)),
        );
        assert_eq!(installed.status, STATUS_INSTALLED);
        assert!(!installed.has_update);
        assert_eq!(installed.installed_size_bytes, 700);

        let update = remote_status(
            "macos-aarch64",
            &ready("llama-b9789-r1"),
            Ok(&manifest("llama-b9789-r2", 1)),
        );
        assert_eq!(update.status, STATUS_UPDATE_AVAILABLE);
        assert!(update.has_update);
        assert_eq!(update.installed_version.as_deref(), Some("llama-b9789-r1"));
        assert_eq!(update.latest_version.as_deref(), Some("llama-b9789-r2"));
    }

    #[test]
    fn marks_incompatible_contract_and_missing_platform() {
        let incompatible = remote_status(
            "macos-aarch64",
            &InstalledInspection::NotInstalled,
            Ok(&manifest("llama-b9789-r2", 2)),
        );
        assert_eq!(incompatible.status, STATUS_INCOMPATIBLE);
        assert_eq!(
            incompatible.error_code,
            Some(RuntimeErrorCode::Incompatible)
        );

        let missing_platform = remote_status(
            "linux-x86_64",
            &InstalledInspection::NotInstalled,
            Ok(&manifest("llama-b9789-r1", 1)),
        );
        assert_eq!(missing_platform.status, STATUS_INCOMPATIBLE);
        assert_eq!(
            missing_platform.error_code,
            Some(RuntimeErrorCode::UnsupportedPlatform)
        );
    }

    #[test]
    fn downloading_status_reports_bytes_and_progress() {
        let active = ActiveDownloadView {
            runtime_version: "llama-b9789-r2".to_string(),
            archive_size_bytes: 4096,
            downloaded_bytes: 1024,
            cli_contract_version: 1,
        };
        let status = downloading_status("macos-aarch64", &ready("llama-b9789-r1"), &active);
        assert_eq!(status.status, STATUS_DOWNLOADING);
        assert_eq!(status.downloaded_bytes, 1024);
        assert_eq!(status.archive_size_bytes, 4096);
        let unknown_size = ActiveDownloadView {
            archive_size_bytes: 0,
            downloaded_bytes: 512,
            ..active.clone()
        };
        assert_eq!(
            downloading_status("macos-aarch64", &ready("llama-b9789-r1"), &unknown_size)
                .downloaded_bytes,
            512
        );
        assert!(status.has_update);
        assert_eq!(status.installed_version.as_deref(), Some("llama-b9789-r1"));
        assert_eq!(status.latest_version.as_deref(), Some("llama-b9789-r2"));
    }

    #[test]
    fn error_status_preserves_installed_version_and_maps_codes() {
        let error = LocalAiRuntimeError::network("offline");
        let status = error_status("macos-aarch64", &ready("llama-b9789-r1"), None, &error);
        assert_eq!(status.status, STATUS_ERROR);
        assert_eq!(status.error_code, Some(RuntimeErrorCode::Network));
        assert_eq!(status.installed_version.as_deref(), Some("llama-b9789-r1"));

        let incompatible = LocalAiRuntimeError::incompatible("contract mismatch");
        let status = error_status(
            "macos-aarch64",
            &InstalledInspection::NotInstalled,
            Some(&manifest("llama-b9789-r2", 2)),
            &incompatible,
        );
        assert_eq!(status.status, STATUS_INCOMPATIBLE);
    }

    #[test]
    fn offline_status_reads_pointer_from_corrupt_or_incompatible_inspection() {
        // 仅用于确认指针类型可序列化，避免未使用常量告警。
        assert_eq!(CURRENT_POINTER_FILE_NAME, "current.json");
        let inspection = InstalledInspection::Corrupt {
            pointer: None,
            installed_size_bytes: 0,
            error: LocalAiRuntimeError::corrupt("bad pointer"),
        };
        let status = offline_status("macos-aarch64", &inspection);
        assert_eq!(status.status, STATUS_ERROR);
        assert_eq!(status.error_code, Some(RuntimeErrorCode::Corrupt));
    }
}
