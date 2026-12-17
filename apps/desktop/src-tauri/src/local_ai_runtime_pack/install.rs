//! # 本地推理运行时安装与激活
//!
//! 安装流水线：解压到 staging（逐文件校验）→ 停止运行中的 llama-server →
//! 原子切换版本目录 → 原子写入 `current.json` → 清理 staging / 下载残留 / 旧版本。
//! 任何一步失败都保留旧版本与旧指针，避免更新失败破坏已安装运行时。

use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use super::{
    archive::extract_runtime_archive,
    error::{LocalAiRuntimeError, RuntimeErrorCode},
    manifest::{ensure_supported_cli_contract, RuntimeManifest},
    storage::{
        cleanup_temp_directories, staging_directory, unique_nanos, version_directory,
        write_runtime_pointer, RuntimePointer, BACKUP_DIR_NAME,
    },
};

pub(crate) fn current_iso_timestamp() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| {
            let seconds = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_secs())
                .unwrap_or(0);
            format!("unix:{seconds}")
        })
}

/// 解压、校验并激活指定版本的运行时归档。
///
/// `before_activate` 用于在切换版本目录与指针前停止当前运行的 llama-server。
pub(crate) fn install_staged_runtime(
    root: &Path,
    manifest: &RuntimeManifest,
    platform_key: &str,
    archive_path: &Path,
    before_activate: impl FnOnce() -> Result<(), LocalAiRuntimeError>,
) -> Result<(), LocalAiRuntimeError> {
    ensure_supported_cli_contract(manifest)?;
    let platform = manifest.platforms.get(platform_key).ok_or_else(|| {
        LocalAiRuntimeError::new(
            RuntimeErrorCode::UnsupportedPlatform,
            format!("运行时清单未提供当前平台 {platform_key} 的组件。"),
        )
    })?;

    let version = manifest.runtime_version.as_str();
    let staging = staging_directory(root, version);
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| {
            LocalAiRuntimeError::install_failed(format!("清理旧 staging 目录失败：{error}"))
        })?;
    }
    fs::create_dir_all(&staging).map_err(|error| {
        LocalAiRuntimeError::install_failed(format!("创建 staging 目录失败：{error}"))
    })?;

    if let Err(error) = extract_runtime_archive(archive_path, &staging, &platform.files) {
        cleanup_staging_directory(root, &staging);
        return Err(error);
    }

    if let Err(error) = before_activate() {
        cleanup_staging_directory(root, &staging);
        return Err(error);
    }

    let pointer = RuntimePointer::new(
        version,
        manifest.cli_contract_version,
        platform_key,
        platform.size_bytes,
    );
    let result = activate_staged_version(root, version, &staging, &pointer, write_runtime_pointer);
    if let Err(error) = result {
        cleanup_staging_directory(root, &staging);
        return Err(error);
    }

    cleanup_temp_directories(root);
    cleanup_other_versions(root, version);
    Ok(())
}

fn cleanup_staging_directory(root: &Path, staging: &Path) {
    let _ = fs::remove_dir_all(staging);
    let _ = fs::remove_dir(root.join(super::storage::STAGING_DIR_NAME));
}

/// 原子切换版本目录与 `current.json`。`write_pointer` 可在测试中注入失败以验证回滚。
pub(crate) fn activate_staged_version<F>(
    root: &Path,
    runtime_version: &str,
    staging_dir: &Path,
    pointer: &RuntimePointer,
    write_pointer: F,
) -> Result<(), LocalAiRuntimeError>
where
    F: FnOnce(&Path, &RuntimePointer) -> Result<(), LocalAiRuntimeError>,
{
    fs::create_dir_all(root).map_err(|error| {
        LocalAiRuntimeError::install_failed(format!("创建运行时目录失败：{error}"))
    })?;
    let target = version_directory(root, runtime_version);
    let backup_dir = root.join(BACKUP_DIR_NAME);
    let backup = backup_dir.join(format!(
        "{runtime_version}-{}-{}.bak",
        std::process::id(),
        unique_nanos()
    ));
    let had_existing = target.exists();
    if had_existing {
        fs::create_dir_all(&backup_dir).map_err(|error| {
            LocalAiRuntimeError::install_failed(format!("创建备份目录失败：{error}"))
        })?;
        if backup.exists() {
            let _ = fs::remove_dir_all(&backup);
        }
        fs::rename(&target, &backup).map_err(|error| {
            LocalAiRuntimeError::install_failed(format!("备份旧运行时版本失败：{error}"))
        })?;
    }

    if let Err(error) = fs::rename(staging_dir, &target) {
        if had_existing {
            let _ = fs::rename(&backup, &target);
        }
        return Err(LocalAiRuntimeError::install_failed(format!(
            "激活新运行时版本失败：{error}"
        )));
    }

    if let Err(error) = write_pointer(root, pointer) {
        let _ = fs::remove_dir_all(&target);
        if had_existing {
            let _ = fs::rename(&backup, &target);
        }
        return Err(error);
    }

    if had_existing {
        let _ = fs::remove_dir_all(&backup);
    }
    let _ = fs::remove_dir(&backup_dir);
    Ok(())
}

/// 成功切换指针后清理旧版本目录，保留当前版本与隐藏临时目录。
pub(crate) fn cleanup_other_versions(root: &Path, keep_version: &str) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == keep_version {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

/// 构造用于测试的最小清单（仅含可序列化所需字段）。
#[cfg(test)]
fn test_manifest(version: &str, files: Vec<super::manifest::RuntimeFileEntry>) -> RuntimeManifest {
    let mut platforms = std::collections::BTreeMap::new();
    let archive = format!("{version}-macos-aarch64.tar.gz");
    let size_bytes: u64 = files.iter().map(|file| file.size_bytes).sum::<u64>().max(1);
    platforms.insert(
        "macos-aarch64".to_string(),
        super::manifest::RuntimePlatformEntry {
            archive,
            url: format!(
                "https://download.jiaqi.im/inkpoint/ai/runtime/{version}/{version}-macos-aarch64.tar.gz"
            ),
            size_bytes,
            sha256: "a".repeat(64),
            files,
        },
    );
    RuntimeManifest {
        schema_version: 1,
        runtime_version: version.to_string(),
        llama_cpp_tag: "b9789".to_string(),
        cli_contract_version: 1,
        platforms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_ai_runtime_pack::{
        archive::sha256_bytes_hex,
        manifest::RuntimeFileEntry,
        storage::{download_part_path, llama_server_binary_name, read_pointer, RuntimePointer},
    };
    use flate2::{write::GzEncoder, Compression};
    use std::path::PathBuf;
    use tar::{Builder, EntryType, Header};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "md-editor-runtime-install-{label}-{}-{}",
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

    fn make_archive(path: &Path, entries: &[(&str, &[u8])]) {
        let file = fs::File::create(path).unwrap();
        let encoder = GzEncoder::new(file, Compression::default());
        let mut builder = Builder::new(encoder);
        for (name, bytes) in entries {
            let mut header = Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.set_entry_type(EntryType::Regular);
            let old = header.as_old_mut();
            old.name.fill(0);
            old.name[..name.len()].copy_from_slice(name.as_bytes());
            header.set_cksum();
            builder.append(&header, *bytes).unwrap();
        }
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }

    fn file_entry(name: &str, bytes: &[u8], executable: bool) -> RuntimeFileEntry {
        RuntimeFileEntry {
            path: name.to_string(),
            size_bytes: bytes.len() as u64,
            sha256: sha256_bytes_hex(bytes),
            executable,
        }
    }

    fn create_staging(root: &Path, version: &str, content: &[u8]) -> PathBuf {
        let staging = staging_directory(root, version);
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join(llama_server_binary_name()), content).unwrap();
        staging
    }

    #[test]
    fn pointer_switch_failure_preserves_old_version_and_pointer() {
        let temp = TempDir::new("rollback-update");
        let root = temp.0.clone();
        let old_dir = version_directory(&root, "llama-b9789-r1");
        fs::create_dir_all(&old_dir).unwrap();
        fs::write(old_dir.join(llama_server_binary_name()), b"old-server").unwrap();
        let old_pointer = RuntimePointer::new("llama-b9789-r1", 1, "macos-aarch64", 10);
        write_runtime_pointer(&root, &old_pointer).unwrap();

        let staging = create_staging(&root, "llama-b9789-r2", b"new-server");
        let new_pointer = RuntimePointer::new("llama-b9789-r2", 1, "macos-aarch64", 20);
        let error =
            activate_staged_version(&root, "llama-b9789-r2", &staging, &new_pointer, |_, _| {
                Err(LocalAiRuntimeError::install_failed("模拟指针写入失败"))
            })
            .unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::InstallFailed);

        // 旧版本与旧指针保持不变，新版本目录已回滚删除。
        assert_eq!(read_pointer(&root).unwrap(), Some(old_pointer));
        assert_eq!(
            fs::read(old_dir.join(llama_server_binary_name())).unwrap(),
            b"old-server"
        );
        assert!(!root.join("llama-b9789-r2").exists());
    }

    #[test]
    fn reinstall_same_version_restores_old_files_when_pointer_fails() {
        let temp = TempDir::new("rollback-same-version");
        let root = temp.0.clone();
        let old_dir = version_directory(&root, "llama-b9789-r1");
        fs::create_dir_all(&old_dir).unwrap();
        fs::write(old_dir.join(llama_server_binary_name()), b"old-server").unwrap();
        write_runtime_pointer(
            &root,
            &RuntimePointer::new("llama-b9789-r1", 1, "macos-aarch64", 10),
        )
        .unwrap();

        let staging = create_staging(&root, "llama-b9789-r1", b"replacement-server");
        let pointer = RuntimePointer::new("llama-b9789-r1", 1, "macos-aarch64", 20);
        assert!(
            activate_staged_version(&root, "llama-b9789-r1", &staging, &pointer, |_, _| Err(
                LocalAiRuntimeError::install_failed("pointer failed")
            ),)
            .is_err()
        );

        assert_eq!(
            fs::read(old_dir.join(llama_server_binary_name())).unwrap(),
            b"old-server"
        );
    }

    #[test]
    fn successful_activation_switches_pointer_and_cleans_old_versions() {
        let temp = TempDir::new("switch");
        let root = temp.0.clone();
        fs::create_dir_all(version_directory(&root, "llama-b9789-r1")).unwrap();
        write_runtime_pointer(
            &root,
            &RuntimePointer::new("llama-b9789-r1", 1, "macos-aarch64", 10),
        )
        .unwrap();
        let staging = create_staging(&root, "llama-b9789-r2", b"new-server");
        let pointer = RuntimePointer::new("llama-b9789-r2", 1, "macos-aarch64", 20);
        activate_staged_version(
            &root,
            "llama-b9789-r2",
            &staging,
            &pointer,
            write_runtime_pointer,
        )
        .unwrap();

        assert_eq!(
            read_pointer(&root).unwrap().unwrap().runtime_version,
            "llama-b9789-r2"
        );
        assert!(root.join("llama-b9789-r2").is_dir());
        assert!(!staging.exists());

        cleanup_other_versions(&root, "llama-b9789-r2");
        assert!(!root.join("llama-b9789-r1").exists());
        assert!(root.join("llama-b9789-r2").exists());
    }

    #[test]
    fn install_pipeline_extracts_verifies_stops_runtime_and_activates() {
        let temp = TempDir::new("pipeline");
        let root = temp.0.join("ai").join("runtime");
        let archive = temp.0.join("runtime.tar.gz");
        let server = b"llama-server";
        let library = b"libllama";
        make_archive(
            &archive,
            &[("llama-server", server), ("libllama.so", library)],
        );
        let manifest = test_manifest(
            "llama-b9789-r1",
            vec![
                file_entry("llama-server", server, true),
                file_entry("libllama.so", library, false),
            ],
        );

        let stopped = std::cell::Cell::new(false);
        install_staged_runtime(&root, &manifest, "macos-aarch64", &archive, || {
            stopped.set(true);
            Ok(())
        })
        .unwrap();
        assert!(stopped.get(), "激活前必须停止正在运行的 runtime");
        assert_eq!(
            read_pointer(&root).unwrap().unwrap().runtime_version,
            "llama-b9789-r1"
        );
        assert_eq!(
            fs::read(root.join("llama-b9789-r1").join("llama-server")).unwrap(),
            server
        );
        assert!(!root.join(".staging").exists());
        assert!(!root.join(".downloads").exists());
    }

    #[test]
    fn install_failure_preserves_old_version_and_cleans_staging() {
        let temp = TempDir::new("failure");
        let root = temp.0.join("ai").join("runtime");
        fs::create_dir_all(version_directory(&root, "llama-b9789-r1")).unwrap();
        write_runtime_pointer(
            &root,
            &RuntimePointer::new("llama-b9789-r1", 1, "macos-aarch64", 10),
        )
        .unwrap();

        let archive = temp.0.join("bad.tar.gz");
        make_archive(&archive, &[("llama-server", b"tampered")]);
        let manifest = test_manifest(
            "llama-b9789-r2",
            vec![file_entry("llama-server", b"expected", true)],
        );
        // 下载临时文件与 staging 在失败后应被清理（由调用方调用 cleanup；此处先建立残留再验证）
        let part = download_part_path(&root, "llama-b9789-r2");
        fs::create_dir_all(part.parent().unwrap()).unwrap();
        fs::write(&part, b"partial").unwrap();

        let error = install_staged_runtime(&root, &manifest, "macos-aarch64", &archive, || Ok(()))
            .unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::ArchiveInvalid);
        assert!(!root.join(".staging").exists());
        // 旧版本与旧指针保持不变。
        assert_eq!(
            read_pointer(&root).unwrap().unwrap().runtime_version,
            "llama-b9789-r1"
        );
        // 临时下载文件由统一清理入口移除。
        cleanup_temp_directories(&root);
        assert!(!part.exists());
    }
}
