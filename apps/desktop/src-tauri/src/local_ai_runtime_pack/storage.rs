//! # 本地推理运行时存储布局与状态检查
//!
//! 数据目录布局（`<app-data>` 与本地模型 `<app-data>/ai/models/` 同级）：
//! - `<app-data>/ai/runtime/<runtimeVersion>/`：解压出的运行时文件；
//! - `<app-data>/ai/runtime/current.json`：当前激活版本指针（临时文件 + 原子 rename）；
//! - `<app-data>/ai/runtime/.staging/` 与 `.downloads/`：解压与下载临时目录，失败/取消时清理。

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use super::{
    error::{LocalAiRuntimeError, RuntimeErrorCode},
    manifest::{is_safe_runtime_version, SUPPORTED_CLI_CONTRACT_VERSION},
};

pub(crate) const RUNTIME_DIR_NAME: &str = "runtime";
pub(crate) const CURRENT_POINTER_FILE_NAME: &str = "current.json";
pub(crate) const STAGING_DIR_NAME: &str = ".staging";
pub(crate) const DOWNLOAD_DIR_NAME: &str = ".downloads";
pub(crate) const BACKUP_DIR_NAME: &str = ".backup";

/// 运行时数据根目录 `<app-data>/ai/runtime`。
pub(crate) fn runtime_root() -> Result<PathBuf, LocalAiRuntimeError> {
    let data_dir = crate::settings::app_data_dir()
        .ok_or_else(|| LocalAiRuntimeError::io("无法解析应用数据目录。"))?;
    Ok(data_dir.join("ai").join(RUNTIME_DIR_NAME))
}

/// 当前平台 llama-server 文件名；所有模块共用同一来源。
pub(crate) fn llama_server_binary_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

pub(crate) fn version_directory(root: &Path, runtime_version: &str) -> PathBuf {
    root.join(runtime_version)
}

pub(crate) fn staging_directory(root: &Path, runtime_version: &str) -> PathBuf {
    root.join(STAGING_DIR_NAME).join(runtime_version)
}

pub(crate) fn download_part_path(root: &Path, runtime_version: &str) -> PathBuf {
    root.join(DOWNLOAD_DIR_NAME)
        .join(format!("{runtime_version}.tar.gz.part"))
}

/// `current.json` 指针。契约要求至少包含 `runtimeVersion` 与 `installedAt`；
/// 额外记录契约版本与平台，便于激活前检查兼容性。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimePointer {
    pub(crate) runtime_version: String,
    pub(crate) installed_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cli_contract_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) platform: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) archive_size_bytes: Option<u64>,
}

impl RuntimePointer {
    pub(crate) fn new(
        runtime_version: &str,
        cli_contract_version: u32,
        platform: &str,
        archive_size_bytes: u64,
    ) -> Self {
        Self {
            runtime_version: runtime_version.to_string(),
            installed_at: super::install::current_iso_timestamp(),
            cli_contract_version: Some(cli_contract_version),
            platform: Some(platform.to_string()),
            archive_size_bytes: Some(archive_size_bytes),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) enum InstalledInspection {
    NotInstalled,
    Ready {
        pointer: RuntimePointer,
        directory: PathBuf,
        installed_size_bytes: u64,
    },
    Incompatible {
        pointer: Option<RuntimePointer>,
        installed_size_bytes: u64,
        error: LocalAiRuntimeError,
    },
    Corrupt {
        pointer: Option<RuntimePointer>,
        installed_size_bytes: u64,
        error: LocalAiRuntimeError,
    },
}

impl InstalledInspection {
    pub(crate) fn pointer(&self) -> Option<&RuntimePointer> {
        match self {
            Self::NotInstalled => None,
            Self::Ready { pointer, .. }
            | Self::Incompatible {
                pointer: Some(pointer),
                ..
            }
            | Self::Corrupt {
                pointer: Some(pointer),
                ..
            } => Some(pointer),
            Self::Incompatible { pointer: None, .. } | Self::Corrupt { pointer: None, .. } => None,
        }
    }

    pub(crate) fn installed_size_bytes(&self) -> u64 {
        match self {
            Self::NotInstalled => 0,
            Self::Ready {
                installed_size_bytes,
                ..
            }
            | Self::Incompatible {
                installed_size_bytes,
                ..
            }
            | Self::Corrupt {
                installed_size_bytes,
                ..
            } => *installed_size_bytes,
        }
    }

    pub(crate) fn installed_version(&self) -> Option<&str> {
        self.pointer()
            .map(|pointer| pointer.runtime_version.as_str())
    }
}

pub(crate) fn read_pointer(root: &Path) -> Result<Option<RuntimePointer>, LocalAiRuntimeError> {
    let path = root.join(CURRENT_POINTER_FILE_NAME);
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|error| {
        LocalAiRuntimeError::corrupt(format!("读取本地推理运行时指针失败：{error}"))
    })?;
    let pointer = serde_json::from_str::<RuntimePointer>(&content).map_err(|error| {
        LocalAiRuntimeError::corrupt(format!("本地推理运行时指针已损坏：{error}"))
    })?;
    if !is_safe_runtime_version(&pointer.runtime_version) || pointer.installed_at.trim().is_empty()
    {
        return Err(LocalAiRuntimeError::corrupt("本地推理运行时指针字段无效。"));
    }
    Ok(Some(pointer))
}

/// 原子写入指针：先写同目录临时文件并 fsync，再 rename 覆盖 `current.json`。
pub(crate) fn write_runtime_pointer(
    root: &Path,
    pointer: &RuntimePointer,
) -> Result<(), LocalAiRuntimeError> {
    fs::create_dir_all(root).map_err(|error| {
        LocalAiRuntimeError::install_failed(format!("创建运行时目录失败：{error}"))
    })?;
    let json = serde_json::to_vec_pretty(pointer).map_err(|error| {
        LocalAiRuntimeError::install_failed(format!("序列化运行时指针失败：{error}"))
    })?;
    let final_path = root.join(CURRENT_POINTER_FILE_NAME);
    let temp_path = root.join(format!(
        ".{CURRENT_POINTER_FILE_NAME}.tmp-{}-{}",
        std::process::id(),
        unique_nanos()
    ));
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp_path)?;
        file.write_all(&json)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(LocalAiRuntimeError::install_failed(format!(
            "写入运行时指针临时文件失败：{error}"
        )));
    }
    if let Err(error) = fs::rename(&temp_path, &final_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(LocalAiRuntimeError::install_failed(format!(
            "更新运行时指针失败：{error}"
        )));
    }
    Ok(())
}

/// 检查当前已安装运行时状态，区分未安装、就绪、不兼容与损坏。
pub(crate) fn inspect_installed(root: &Path, platform_key: &str) -> InstalledInspection {
    let pointer = match read_pointer(root) {
        Ok(pointer) => pointer,
        Err(error) => {
            return InstalledInspection::Corrupt {
                pointer: None,
                installed_size_bytes: 0,
                error,
            }
        }
    };
    let Some(pointer) = pointer else {
        return InstalledInspection::NotInstalled;
    };

    let directory = version_directory(root, &pointer.runtime_version);
    let installed_size_bytes = if directory.is_dir() {
        directory_size(&directory)
    } else {
        0
    };

    if let Some(contract) = pointer.cli_contract_version {
        if contract != SUPPORTED_CLI_CONTRACT_VERSION {
            return InstalledInspection::Incompatible {
                pointer: Some(pointer),
                installed_size_bytes,
                error: LocalAiRuntimeError::incompatible(format!(
                    "本地推理运行时契约版本 {contract} 与当前应用不兼容。"
                )),
            };
        }
    }
    if let Some(platform) = pointer.platform.as_deref() {
        if platform != platform_key {
            let message =
                format!("本地推理运行时来自平台 {platform}，与当前平台 {platform_key} 不兼容。");
            return InstalledInspection::Incompatible {
                pointer: Some(pointer),
                installed_size_bytes,
                error: LocalAiRuntimeError::incompatible(message),
            };
        }
    }
    if !directory.is_dir() {
        return InstalledInspection::Corrupt {
            pointer: Some(pointer),
            installed_size_bytes: 0,
            error: LocalAiRuntimeError::corrupt(
                "本地推理运行时目录缺失，请重新安装本地推理运行时。",
            ),
        };
    }
    if !directory.join(llama_server_binary_name()).is_file() {
        return InstalledInspection::Corrupt {
            pointer: Some(pointer),
            installed_size_bytes,
            error: LocalAiRuntimeError::corrupt(
                "本地推理运行时缺少 llama-server，请重新安装本地推理运行时。",
            ),
        };
    }
    InstalledInspection::Ready {
        pointer,
        directory,
        installed_size_bytes,
    }
}

/// 解析当前激活版本的 llama-server 路径；缺失/损坏/不兼容返回结构化错误码。
pub(crate) fn active_llama_server_path(root: &Path) -> Result<PathBuf, LocalAiRuntimeError> {
    let platform_key = super::manifest::current_platform_key().ok_or_else(|| {
        LocalAiRuntimeError::new(
            RuntimeErrorCode::UnsupportedPlatform,
            "当前平台不支持本地推理运行时（仅支持 macOS arm64、Linux x86_64/aarch64、Windows x86_64）。",
        )
    })?;
    match inspect_installed(root, platform_key) {
        InstalledInspection::Ready { directory, .. } => {
            Ok(directory.join(llama_server_binary_name()))
        }
        InstalledInspection::NotInstalled => Err(LocalAiRuntimeError::missing(
            "本地推理运行时尚未安装，请在 AI 设置中下载安装本地推理运行时。",
        )),
        InstalledInspection::Incompatible { error, .. }
        | InstalledInspection::Corrupt { error, .. } => Err(error),
    }
}

/// 清理下载与解压临时目录（保留已安装版本与指针）。
pub(crate) fn cleanup_temp_directories(root: &Path) {
    let _ = fs::remove_dir_all(root.join(STAGING_DIR_NAME));
    let _ = fs::remove_dir_all(root.join(DOWNLOAD_DIR_NAME));
}

/// 删除整个运行时根目录（所有版本、指针、临时目录），用于「删除运行时」。
pub(crate) fn remove_runtime_root(root: &Path) -> Result<(), LocalAiRuntimeError> {
    if !root.exists() {
        return Ok(());
    }
    remove_dir_all_with_retry(root).map_err(|error| {
        LocalAiRuntimeError::delete_failed(format!(
            "删除本地推理运行时失败，请确认没有其他程序占用运行时文件后重试：{error}"
        ))
    })
}

fn remove_dir_all_with_retry(path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let mut last_error = None;
        for _ in 0..5 {
            match fs::remove_dir_all(path) {
                Ok(()) => return Ok(()),
                Err(error) => {
                    last_error = Some(error);
                    std::thread::sleep(std::time::Duration::from_millis(150));
                }
            }
        }
        Err(last_error.unwrap_or_else(|| std::io::Error::other("remove_dir_all failed")))
    }
    #[cfg(not(target_os = "windows"))]
    {
        fs::remove_dir_all(path)
    }
}

pub(crate) fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.is_dir() {
            total = total.saturating_add(directory_size(&entry.path()));
        } else if metadata.is_file() {
            total = total.saturating_add(metadata.len());
        }
    }
    total
}

pub(crate) fn unique_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WRONG_PLATFORM_KEY: &str = "other-platform";

    /// 当前测试进程对应的平台 key；存储测试必须覆盖真实当前平台，不能硬编码某一平台。
    fn test_platform_key() -> &'static str {
        super::super::manifest::current_platform_key()
            .expect("本地推理运行时存储测试需要受支持的平台")
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "md-editor-runtime-storage-{label}-{}-{}",
                std::process::id(),
                unique_nanos()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn install_fake_version(root: &Path, version: &str, platform: &str, contract: u32) {
        let directory = root.join(version);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join(llama_server_binary_name()), b"fake-server").unwrap();
        write_runtime_pointer(
            root,
            &RuntimePointer {
                runtime_version: version.to_string(),
                installed_at: "2026-01-01T00:00:00Z".to_string(),
                cli_contract_version: Some(contract),
                platform: Some(platform.to_string()),
                archive_size_bytes: Some(123),
            },
        )
        .unwrap();
    }

    #[test]
    fn writes_pointer_atomically_and_leaves_no_temp_file() {
        let temp = TempDir::new("pointer");
        let pointer = RuntimePointer::new("llama-b9789-r1", 1, test_platform_key(), 1024);
        write_runtime_pointer(&temp.0, &pointer).unwrap();

        let entries: Vec<String> = fs::read_dir(&temp.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![CURRENT_POINTER_FILE_NAME.to_string()]);
        let content = fs::read_to_string(temp.0.join(CURRENT_POINTER_FILE_NAME)).unwrap();
        let parsed: RuntimePointer = serde_json::from_str(&content).unwrap();
        assert_eq!(parsed.runtime_version, "llama-b9789-r1");
        assert!(content.contains("runtimeVersion"));
        assert!(content.contains("installedAt"));
        assert_eq!(read_pointer(&temp.0).unwrap(), Some(pointer));
    }

    #[test]
    fn inspect_reports_missing_corrupt_incompatible_and_ready_states() {
        let temp = TempDir::new("inspect");
        assert!(matches!(
            inspect_installed(&temp.0, test_platform_key()),
            InstalledInspection::NotInstalled
        ));

        fs::write(temp.0.join(CURRENT_POINTER_FILE_NAME), "{not valid").unwrap();
        let corrupt = inspect_installed(&temp.0, test_platform_key());
        match corrupt {
            InstalledInspection::Corrupt { error, .. } => {
                assert_eq!(error.code, RuntimeErrorCode::Corrupt)
            }
            other => panic!("expected corrupt, got {other:?}"),
        }

        let temp = TempDir::new("incompatible");
        install_fake_version(&temp.0, "llama-b9789-r1", test_platform_key(), 2);
        match inspect_installed(&temp.0, test_platform_key()) {
            InstalledInspection::Incompatible { error, pointer, .. } => {
                assert_eq!(error.code, RuntimeErrorCode::Incompatible);
                assert!(pointer.is_some());
            }
            other => panic!("expected incompatible, got {other:?}"),
        }
        let error = active_llama_server_path(&temp.0).unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::Incompatible);

        let temp = TempDir::new("wrong-platform");
        install_fake_version(&temp.0, "llama-b9789-r1", WRONG_PLATFORM_KEY, 1);
        match inspect_installed(&temp.0, test_platform_key()) {
            InstalledInspection::Incompatible { error, .. } => {
                assert_eq!(error.code, RuntimeErrorCode::Incompatible)
            }
            other => panic!("expected incompatible, got {other:?}"),
        }

        let temp = TempDir::new("missing-dir");
        install_fake_version(&temp.0, "llama-b9789-r1", test_platform_key(), 1);
        fs::remove_dir_all(temp.0.join("llama-b9789-r1")).unwrap();
        match inspect_installed(&temp.0, test_platform_key()) {
            InstalledInspection::Corrupt { error, .. } => {
                assert_eq!(error.code, RuntimeErrorCode::Corrupt)
            }
            other => panic!("expected corrupt, got {other:?}"),
        }
        assert_eq!(
            active_llama_server_path(&temp.0).unwrap_err().code,
            RuntimeErrorCode::Corrupt
        );

        let temp = TempDir::new("ready");
        install_fake_version(&temp.0, "llama-b9789-r1", test_platform_key(), 1);
        match inspect_installed(&temp.0, test_platform_key()) {
            InstalledInspection::Ready {
                pointer,
                directory,
                installed_size_bytes,
            } => {
                assert_eq!(pointer.runtime_version, "llama-b9789-r1");
                assert!(directory.is_dir());
                assert!(installed_size_bytes > 0);
            }
            other => panic!("expected ready, got {other:?}"),
        }
        let path = active_llama_server_path(&temp.0).unwrap();
        assert_eq!(
            path,
            temp.0
                .join("llama-b9789-r1")
                .join(llama_server_binary_name())
        );
    }

    #[test]
    fn missing_runtime_reports_missing_error_code() {
        let temp = TempDir::new("missing");
        let error = active_llama_server_path(&temp.0).unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::Missing);
        assert_eq!(error.code.as_str(), "local-ai-runtime-missing");
    }

    #[test]
    fn cleanup_temp_removes_only_staging_and_downloads() {
        let temp = TempDir::new("cleanup");
        install_fake_version(&temp.0, "llama-b9789-r1", test_platform_key(), 1);
        fs::create_dir_all(temp.0.join(STAGING_DIR_NAME).join("x")).unwrap();
        fs::create_dir_all(temp.0.join(DOWNLOAD_DIR_NAME)).unwrap();
        fs::write(temp.0.join(DOWNLOAD_DIR_NAME).join("a.part"), b"part").unwrap();

        cleanup_temp_directories(&temp.0);
        assert!(!temp.0.join(STAGING_DIR_NAME).exists());
        assert!(!temp.0.join(DOWNLOAD_DIR_NAME).exists());
        assert!(temp.0.join("llama-b9789-r1").exists());
        assert!(temp.0.join(CURRENT_POINTER_FILE_NAME).exists());
    }

    #[test]
    fn delete_removes_entire_runtime_root_and_is_idempotent() {
        let temp = TempDir::new("delete");
        let root = temp.0.join("ai").join("runtime");
        fs::create_dir_all(&root).unwrap();
        install_fake_version(&root, "llama-b9789-r1", test_platform_key(), 1);
        fs::create_dir_all(root.join(STAGING_DIR_NAME)).unwrap();
        remove_runtime_root(&root).unwrap();
        assert!(!root.exists());
        assert!(matches!(
            inspect_installed(&root, test_platform_key()),
            InstalledInspection::NotInstalled
        ));
        remove_runtime_root(&root).unwrap();
    }
}
