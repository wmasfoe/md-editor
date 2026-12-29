//! # External Document Change Support
//!
//! 为「跟随外部磁盘变更」提供两个原生能力，二者共享同一份**内容版本令牌**语义：
//!
//! 1. **带版本的磁盘读取**（`read_markdown_document_version`）：读取文档时同时返回内容摘要，
//!    前端把它记为「期望基线」。打开与成功保存都会产出同一形态的令牌。
//! 2. **落盘前的基线比对**（`verify_expected_version`）：原子 rename 之前把磁盘当前内容与
//!    期望基线比对，不一致或文件已消失即拒绝写入（`conflict`），绝不静默覆盖外部改动。
//!
//! 磁盘读取对 `NotFound` 做有限重试：外部编辑器常用「写临时文件 + rename」原子替换，
//! 在 unlink 与 rename 之间读取会短暂看到文件不存在。重试窗口把这种**瞬时缺失**与
//! 真正的删除区分开，避免把一次正常替换误判成文件消失。

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    thread::sleep,
    time::Duration,
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::file_commands::path_utils::path_to_string;

/// 瞬时缺失的重试次数与间隔（合计约 45ms 的观察窗口）。
const MISSING_READ_ATTEMPTS: u32 = 4;
const MISSING_READ_DELAY: Duration = Duration::from_millis(15);

/// 计算磁盘内容版本令牌（`sha256:<hex>`）。
pub(crate) fn content_version(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    format!("sha256:{hex}")
}

/// 落盘前基线与磁盘现状的比对结论。
#[cfg(test)]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DiskGuardVerdict {
    /// 磁盘内容与期望基线一致，可以安全覆盖
    Matches,
    /// 磁盘内容已被外部改动（含无法读取的保守判定）
    Changed,
    /// 目标文件已不存在
    Missing,
}

/// 读取文档时的原始结果。
enum FileReadOutcome {
    Bytes(Vec<u8>),
    Missing,
    Unreadable(String),
}

/// 读取磁盘文档，同时返回内容版本令牌。
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiskDocumentSnapshot {
    pub(crate) file_path: String,
    pub(crate) markdown: String,
    pub(crate) version: String,
}

/// 读取指定路径 Markdown 文档的文本与内容版本令牌。
///
/// 返回 `Ok(None)` 表示文件确实不存在（重试窗口内一直缺失）；读取失败返回 `Err`。
#[tauri::command]
pub(crate) async fn read_markdown_document_version(
    path: String,
) -> Result<Option<DiskDocumentSnapshot>, String> {
    tauri::async_runtime::spawn_blocking(move || read_disk_document(&path))
        .await
        .map_err(|error| format!("Disk document read task failed: {error}"))?
}

/// 同步实现：供命令、保存守卫与测试共用同一套重试与解码语义。
pub(crate) fn read_disk_document(path: &str) -> Result<Option<DiskDocumentSnapshot>, String> {
    read_disk_document_with_retry(path, || sleep(MISSING_READ_DELAY))
}

fn read_disk_document_with_retry(
    path: &str,
    wait: impl FnMut(),
) -> Result<Option<DiskDocumentSnapshot>, String> {
    let path_buf = PathBuf::from(path);
    match read_file_settling_missing(&path_buf, wait) {
        FileReadOutcome::Missing => Ok(None),
        FileReadOutcome::Unreadable(error) => Err(format!("Failed to read {path}: {error}")),
        FileReadOutcome::Bytes(bytes) => {
            let version = content_version(&bytes);
            let markdown = String::from_utf8(bytes)
                .map_err(|error| format!("File {path} is not valid UTF-8: {error}"))?;
            Ok(Some(DiskDocumentSnapshot {
                file_path: path_to_string(&path_buf),
                markdown,
                version,
            }))
        }
    }
}

/// 比较目标路径的磁盘内容与期望基线。
///
/// 无法读取（权限、非 UTF-8 等）按 `Changed` 处理：既然无法证明磁盘内容与基线一致，
/// 就不能覆盖它。
#[cfg(test)]
pub(crate) fn verify_expected_version(path: &Path, expected: &str) -> DiskGuardVerdict {
    match read_file_settling_missing(path, || sleep(MISSING_READ_DELAY)) {
        FileReadOutcome::Missing => DiskGuardVerdict::Missing,
        FileReadOutcome::Unreadable(_) => DiskGuardVerdict::Changed,
        FileReadOutcome::Bytes(bytes) => {
            if content_version(&bytes) == expected {
                DiskGuardVerdict::Matches
            } else {
                DiskGuardVerdict::Changed
            }
        }
    }
}

/// 读取文件；`NotFound` 在重试窗口内会重复尝试，用于吸收原子替换的瞬时缺失。
fn read_file_settling_missing(path: &Path, mut wait: impl FnMut()) -> FileReadOutcome {
    let mut last_error = String::new();
    for attempt in 0..MISSING_READ_ATTEMPTS {
        match fs::read(path) {
            Ok(bytes) => return FileReadOutcome::Bytes(bytes),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                last_error = error.to_string();
                if attempt + 1 < MISSING_READ_ATTEMPTS {
                    wait();
                }
            }
            Err(error) => return FileReadOutcome::Unreadable(error.to_string()),
        }
    }
    // 重试窗口内始终不存在：区分「一直 NotFound」与其它瞬态错误。
    match fs::metadata(path) {
        Ok(_) => FileReadOutcome::Unreadable(last_error),
        Err(error) if error.kind() == ErrorKind::NotFound => FileReadOutcome::Missing,
        Err(error) => FileReadOutcome::Unreadable(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    fn fixture_dir(label: &str) -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("inkpoint-document-sync-{label}-{suffix}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn content_version_is_stable_and_content_sensitive() {
        assert_eq!(content_version(b"same"), content_version(b"same"));
        assert_ne!(content_version(b"same"), content_version(b"same\n"));
        assert!(content_version(b"x").starts_with("sha256:"));
    }

    #[test]
    fn read_disk_document_reports_text_and_matching_version() {
        let dir = fixture_dir("read");
        let path = dir.join("post.md");
        fs::write(&path, b"# Title\n").unwrap();

        let snapshot = read_disk_document(&path.to_string_lossy())
            .unwrap()
            .unwrap();
        assert_eq!(snapshot.markdown, "# Title\n");
        assert_eq!(snapshot.version, content_version(b"# Title\n"));
        assert_eq!(
            verify_expected_version(&path, &snapshot.version),
            DiskGuardVerdict::Matches
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn guard_distinguishes_changed_and_missing_targets() {
        let dir = fixture_dir("guard");
        let path = dir.join("post.md");
        fs::write(&path, b"external edit\n").unwrap();

        assert_eq!(
            verify_expected_version(&path, &content_version(b"baseline\n")),
            DiskGuardVerdict::Changed
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(
            verify_expected_version(&path, &content_version(b"baseline\n")),
            DiskGuardVerdict::Missing
        );
        assert!(read_disk_document(&path.to_string_lossy())
            .unwrap()
            .is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn missing_retries_absorb_an_atomic_replacement_window() {
        let dir = fixture_dir("replace");
        let path = dir.join("post.md");
        fs::write(&path, b"old\n").unwrap();

        let replacement = dir.join("replacement.tmp");
        fs::write(&replacement, b"replaced\n").unwrap();
        fs::remove_file(&path).unwrap();
        let mut retries = 0;
        let snapshot = read_disk_document_with_retry(&path.to_string_lossy(), || {
            // Publish the complete, closed file only once the reader has observed NotFound.
            assert_eq!(fs::metadata(&path).unwrap_err().kind(), ErrorKind::NotFound);
            fs::rename(&replacement, &path).unwrap();
            retries += 1;
        })
        .unwrap();
        assert_eq!(retries, 1);
        let snapshot = snapshot.expect("a transient unlink must not be reported as a missing file");
        assert_eq!(snapshot.markdown, "replaced\n");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_an_empty_file_without_retrying() {
        let dir = fixture_dir("empty");
        let path = dir.join("post.md");
        fs::write(&path, b"").unwrap();
        let snapshot = read_disk_document_with_retry(&path.to_string_lossy(), || {
            panic!("an existing empty file must not enter the missing-file retry");
        })
        .unwrap()
        .unwrap();
        assert_eq!(snapshot.markdown, "");
        assert_eq!(snapshot.version, content_version(b""));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn crlf_files_keep_raw_text_and_a_byte_exact_version() {
        let dir = fixture_dir("crlf");
        let path = dir.join("post.md");
        fs::write(&path, b"# Title\r\n\r\nbody\r\n").unwrap();

        let snapshot = read_disk_document(&path.to_string_lossy())
            .unwrap()
            .expect("the CRLF file exists");

        // 文本按原始字节解码：换行归一属于前端缓冲区语义，读取层不擅自改写文件内容。
        // 版本令牌必须同样是**原始字节**的摘要 —— 若先归一再算版本，令牌永远对不上磁盘
        // 上的 CRLF 文件，每次保存都会被守卫判成 `conflict`（用户看到的是「保存永远失败」）。
        assert_eq!(snapshot.markdown, "# Title\r\n\r\nbody\r\n");
        assert_eq!(
            snapshot.version,
            content_version(b"# Title\r\n\r\nbody\r\n")
        );
        assert_ne!(snapshot.version, content_version(b"# Title\n\nbody\n"));
        assert_eq!(
            verify_expected_version(&path, &snapshot.version),
            DiskGuardVerdict::Matches
        );
        // 换行风格变了（CRLF -> LF）就是真的内容变化：守卫必须拒绝这次覆盖。
        assert_eq!(
            verify_expected_version(&path, &content_version(b"# Title\n\nbody\n")),
            DiskGuardVerdict::Changed
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn serde_contract_matches_the_typescript_reader_payload() {
        let snapshot = DiskDocumentSnapshot {
            file_path: "/notes/post.md".to_string(),
            markdown: "# Title\n".to_string(),
            version: "sha256:abc".to_string(),
        };
        assert_eq!(
            serde_json::to_value(snapshot).unwrap(),
            serde_json::json!({
                "filePath": "/notes/post.md",
                "markdown": "# Title\n",
                "version": "sha256:abc"
            })
        );
    }
}
