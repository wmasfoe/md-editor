//! # 本地推理运行时归档安全解压（纯 Rust）
//!
//! 契约：归档为 `.tar.gz`，条目都位于归档根目录且与清单 `files` 完全一致——
//! 只允许普通文件，不允许目录项、符号链接、硬链接、重复条目、绝对路径或 `..`；
//! 逐文件校验 sizeBytes 与 sha256，限制总解压字节，并按 manifest 的 `executable`
//! 设置 Unix 权限（可执行 0o755，其余 0o644）。

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Write},
    path::Path,
};

use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use tar::EntryType;

use super::{
    error::LocalAiRuntimeError,
    manifest::{is_safe_root_file_name, RuntimeFileEntry, MAX_EXTRACTED_BYTES},
};

const COPY_BUFFER_SIZE: usize = 64 * 1024;

/// 计算单个文件的 SHA-256（流式读取，不把大文件读进内存）。
pub(crate) fn sha256_file_hex(path: &Path) -> Result<String, LocalAiRuntimeError> {
    let file = File::open(path)
        .map_err(|error| LocalAiRuntimeError::io(format!("无法读取文件校验和：{error}")))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; COPY_BUFFER_SIZE];
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| LocalAiRuntimeError::io(format!("读取文件校验和失败：{error}")))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

#[cfg(test)]
pub(crate) fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// 解压 `.tar.gz` 到 `staging_dir` 并逐条严格校验。成功返回解压总字节数。
///
/// 任何校验失败都返回 [`LocalAiRuntimeError`]，调用方负责清理 staging 与临时归档。
pub(crate) fn extract_runtime_archive(
    archive_path: &Path,
    staging_dir: &Path,
    files: &[RuntimeFileEntry],
    is_cancelled: &dyn Fn() -> bool,
) -> Result<u64, LocalAiRuntimeError> {
    if is_cancelled() {
        return Err(LocalAiRuntimeError::cancelled("本地推理运行时安装已取消。"));
    }
    let expected: HashMap<&str, &RuntimeFileEntry> = files
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect();
    if expected.len() != files.len() {
        return Err(LocalAiRuntimeError::archive_invalid(
            "清单文件列表包含重复路径。",
        ));
    }

    fs::create_dir_all(staging_dir).map_err(|error| {
        LocalAiRuntimeError::archive_invalid(format!("创建解压目录失败：{error}"))
    })?;

    let archive_file = File::open(archive_path)
        .map_err(|error| LocalAiRuntimeError::archive_invalid(format!("打开归档失败：{error}")))?;
    let decoder = GzDecoder::new(BufReader::new(archive_file));
    let mut archive = tar::Archive::new(decoder);
    let entries = archive
        .entries()
        .map_err(|error| LocalAiRuntimeError::archive_invalid(format!("读取归档失败：{error}")))?;

    let mut seen: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;

    for entry in entries {
        if is_cancelled() {
            return Err(LocalAiRuntimeError::cancelled("本地推理运行时安装已取消。"));
        }
        let mut entry = entry.map_err(|error| {
            LocalAiRuntimeError::archive_invalid(format!("解析归档条目失败：{error}"))
        })?;
        let entry_type = entry.header().entry_type();
        if entry_type != EntryType::Regular {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "归档只允许普通文件，发现 {entry_type:?}"
            )));
        }

        let path_bytes = entry.path_bytes();
        let path = std::str::from_utf8(&path_bytes)
            .map_err(|_| LocalAiRuntimeError::archive_invalid("归档条目路径不是有效 UTF-8。"))?
            .to_string();
        if !is_safe_root_file_name(&path) {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "归档条目路径非法：{path}"
            )));
        }
        let Some(spec) = expected.get(path.as_str()) else {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "归档包含清单外的条目：{path}"
            )));
        };
        if !seen.insert(path.clone()) {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "归档包含重复条目：{path}"
            )));
        }

        let declared_size = entry.header().size().map_err(|error| {
            LocalAiRuntimeError::archive_invalid(format!("读取归档条目体积失败：{error}"))
        })?;
        if declared_size != spec.size_bytes {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "文件 {path} 大小与清单不一致。"
            )));
        }
        total_bytes = total_bytes
            .checked_add(spec.size_bytes)
            .ok_or_else(|| LocalAiRuntimeError::archive_invalid("解压总体积溢出。"))?;
        if total_bytes > MAX_EXTRACTED_BYTES {
            return Err(LocalAiRuntimeError::archive_invalid(
                "归档解压总体积超出上限。",
            ));
        }

        let destination = staging_dir.join(&path);
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| {
                LocalAiRuntimeError::archive_invalid(format!("创建解压文件 {path} 失败：{error}"))
            })?;
        let mut hasher = Sha256::new();
        let mut written: u64 = 0;
        let mut buffer = [0_u8; COPY_BUFFER_SIZE];
        loop {
            if is_cancelled() {
                return Err(LocalAiRuntimeError::cancelled("本地推理运行时安装已取消。"));
            }
            let read = entry.read(&mut buffer).map_err(|error| {
                LocalAiRuntimeError::archive_invalid(format!("读取条目 {path} 失败：{error}"))
            })?;
            if read == 0 {
                break;
            }
            written = written
                .checked_add(read as u64)
                .ok_or_else(|| LocalAiRuntimeError::archive_invalid("条目体积溢出。"))?;
            if written > spec.size_bytes {
                return Err(LocalAiRuntimeError::archive_invalid(format!(
                    "文件 {path} 实际内容超过清单声明大小。"
                )));
            }
            hasher.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|error| {
                LocalAiRuntimeError::archive_invalid(format!("写入解压文件 {path} 失败：{error}"))
            })?;
        }
        output.flush().map_err(|error| {
            LocalAiRuntimeError::archive_invalid(format!("刷新解压文件 {path} 失败：{error}"))
        })?;
        drop(output);

        if written != spec.size_bytes {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "文件 {path} 实际大小与清单不一致。"
            )));
        }
        let actual_sha = format!("{:x}", hasher.finalize());
        if !actual_sha.eq_ignore_ascii_case(&spec.sha256) {
            return Err(LocalAiRuntimeError::archive_invalid(format!(
                "文件 {path} 的 SHA-256 与清单不一致。"
            )));
        }
        apply_file_permissions(&destination, spec.executable)?;
    }

    if seen.len() != expected.len() {
        let mut missing: Vec<&str> = expected
            .keys()
            .filter(|path| !seen.contains(**path))
            .copied()
            .collect();
        missing.sort_unstable();
        return Err(LocalAiRuntimeError::archive_invalid(format!(
            "归档缺少清单中的文件：{}",
            missing.join(", ")
        )));
    }

    Ok(total_bytes)
}

fn apply_file_permissions(path: &Path, executable: bool) -> Result<(), LocalAiRuntimeError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if executable { 0o755 } else { 0o644 };
        let mut permissions = fs::metadata(path)
            .map_err(|error| {
                LocalAiRuntimeError::archive_invalid(format!("读取文件权限失败：{error}"))
            })?
            .permissions();
        permissions.set_mode(mode);
        fs::set_permissions(path, permissions).map_err(|error| {
            LocalAiRuntimeError::archive_invalid(format!("设置文件权限失败：{error}"))
        })?;
    }
    #[cfg(not(unix))]
    {
        let _ = (path, executable);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::{
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };
    use tar::{Builder, EntryType, Header};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "md-editor-runtime-archive-{label}-{}-{nanos}",
                std::process::id()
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

    fn file_entry(path: &str, bytes: &[u8], executable: bool) -> RuntimeFileEntry {
        RuntimeFileEntry {
            path: path.to_string(),
            size_bytes: bytes.len() as u64,
            sha256: sha256_bytes_hex(bytes),
            executable,
        }
    }

    /// 绕过 tar builder 的路径清洗，直接写入原始头部，用于构造恶意路径或链接条目。
    fn append_raw(
        builder: &mut Builder<GzEncoder<File>>,
        name: &str,
        entry_type: EntryType,
        linkname: &str,
        bytes: &[u8],
    ) {
        let mut header = Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_entry_type(entry_type);
        {
            let old = header.as_old_mut();
            old.name.fill(0);
            old.name[..name.len()].copy_from_slice(name.as_bytes());
            if !linkname.is_empty() {
                old.linkname.fill(0);
                old.linkname[..linkname.len()].copy_from_slice(linkname.as_bytes());
            }
        }
        header.set_cksum();
        builder.append(&header, bytes).unwrap();
    }

    fn create_archive(path: &Path, build: impl FnOnce(&mut Builder<GzEncoder<File>>)) {
        let file = File::create(path).unwrap();
        let encoder = GzEncoder::new(file, Compression::default());
        let mut builder = Builder::new(encoder);
        build(&mut builder);
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }

    fn append_file(builder: &mut Builder<GzEncoder<File>>, name: &str, bytes: &[u8]) {
        append_raw(builder, name, EntryType::Regular, "", bytes);
    }

    #[test]
    fn extracts_valid_archive_and_sets_permissions() {
        let temp = TempDir::new("valid");
        let archive = temp.0.join("runtime.tar.gz");
        let server = b"llama-server-binary";
        let library = b"libllama-dylib";
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
            append_file(builder, "libllama.0.dylib", library);
        });
        let files = vec![
            file_entry("llama-server", server, true),
            file_entry("libllama.0.dylib", library, false),
        ];
        let staging = temp.0.join("staging");
        let total = extract_runtime_archive(&archive, &staging, &files, &|| false).unwrap();
        assert_eq!(total, (server.len() + library.len()) as u64);
        assert_eq!(fs::read(staging.join("llama-server")).unwrap(), server);
        assert_eq!(fs::read(staging.join("libllama.0.dylib")).unwrap(), library);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let server_mode = fs::metadata(staging.join("llama-server"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            let library_mode = fs::metadata(staging.join("libllama.0.dylib"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(server_mode, 0o755);
            assert_eq!(library_mode, 0o644);
        }
    }

    #[test]
    fn rejects_path_traversal_and_absolute_paths() {
        let temp = TempDir::new("traversal");
        let files = vec![file_entry("llama-server", b"server", true)];
        for bad_name in ["../evil", "/tmp/evil"] {
            let archive = temp.0.join("bad.tar.gz");
            create_archive(&archive, |builder| {
                append_raw(builder, bad_name, EntryType::Regular, "", b"server");
            });
            let staging = temp.0.join(format!("staging-{}", bad_name.len()));
            let error = extract_runtime_archive(&archive, &staging, &files, &|| false).unwrap_err();
            assert_eq!(
                error.code,
                super::super::error::RuntimeErrorCode::ArchiveInvalid
            );
        }
    }

    #[test]
    fn rejects_symlink_hardlink_and_directory_entries() {
        let temp = TempDir::new("links");
        let files = vec![file_entry("llama-server", b"server", true)];
        for entry_type in [EntryType::Symlink, EntryType::Link] {
            let archive = temp.0.join("link.tar.gz");
            create_archive(&archive, |builder| {
                append_raw(builder, "llama-server", entry_type, "/etc/passwd", b"");
            });
            let staging = temp.0.join("staging-link");
            let _ = fs::remove_dir_all(&staging);
            assert!(extract_runtime_archive(&archive, &staging, &files, &|| false).is_err());
        }

        let archive = temp.0.join("dir.tar.gz");
        create_archive(&archive, |builder| {
            append_raw(builder, "llama-server", EntryType::Directory, "", b"");
        });
        let staging = temp.0.join("staging-dir");
        let _ = fs::remove_dir_all(&staging);
        assert!(extract_runtime_archive(&archive, &staging, &files, &|| false).is_err());
    }

    #[test]
    fn rejects_extra_missing_duplicate_and_mismatched_files() {
        let temp = TempDir::new("mismatch");
        let server = b"server";

        // 多余条目
        let archive = temp.0.join("extra.tar.gz");
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
            append_file(builder, "extra.dll", b"extra");
        });
        let staging = temp.0.join("staging-extra");
        let error = extract_runtime_archive(
            &archive,
            &staging,
            &[file_entry("llama-server", server, true)],
            &|| false,
        )
        .unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::ArchiveInvalid
        );

        // 缺少条目
        let archive = temp.0.join("missing.tar.gz");
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
        });
        let staging = temp.0.join("staging-missing");
        let error = extract_runtime_archive(
            &archive,
            &staging,
            &[
                file_entry("llama-server", server, true),
                file_entry("libllama.so", b"lib", false),
            ],
            &|| false,
        )
        .unwrap_err();
        assert!(error.message.contains("缺少"));

        // 重复条目
        let archive = temp.0.join("duplicate.tar.gz");
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
            append_file(builder, "llama-server", server);
        });
        let staging = temp.0.join("staging-duplicate");
        let error = extract_runtime_archive(
            &archive,
            &staging,
            &[file_entry("llama-server", server, true)],
            &|| false,
        )
        .unwrap_err();
        assert!(error.message.contains("重复"));

        // 声明大小不符
        let archive = temp.0.join("size.tar.gz");
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
        });
        let staging = temp.0.join("staging-size");
        let mut wrong_size = file_entry("llama-server", server, true);
        wrong_size.size_bytes += 1;
        assert!(extract_runtime_archive(&archive, &staging, &[wrong_size], &|| false).is_err());

        // 哈希不符
        let staging = temp.0.join("staging-sha");
        let wrong_sha = RuntimeFileEntry {
            path: "llama-server".to_string(),
            size_bytes: server.len() as u64,
            sha256: "0".repeat(64),
            executable: true,
        };
        assert!(extract_runtime_archive(&archive, &staging, &[wrong_sha], &|| false).is_err());
    }

    #[test]
    fn cancels_extraction_when_cancellation_flag_is_set() {
        let temp = TempDir::new("cancel");
        let archive = temp.0.join("runtime.tar.gz");
        let server = b"llama-server-binary";
        create_archive(&archive, |builder| {
            append_file(builder, "llama-server", server);
        });
        let files = vec![file_entry("llama-server", server, true)];

        let staging = temp.0.join("staging-immediate-cancel");
        let error = extract_runtime_archive(&archive, &staging, &files, &|| true).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::DownloadCancelled
        );
        assert!(!staging.join("llama-server").exists());

        let staging = temp.0.join("staging-mid-cancel");
        let calls = std::cell::Cell::new(0);
        let is_cancelled = || {
            let call = calls.get();
            calls.set(call + 1);
            call >= 1
        };
        let error = extract_runtime_archive(&archive, &staging, &files, &is_cancelled).unwrap_err();
        assert_eq!(
            error.code,
            super::super::error::RuntimeErrorCode::DownloadCancelled
        );
    }
}
