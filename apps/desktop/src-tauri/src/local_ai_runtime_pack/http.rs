//! # 本地推理运行时纯 Rust HTTP 下载
//!
//! 使用 reqwest 异步客户端（复用 tauri-plugin-updater 同款 rustls 组合），只允许
//! `https://download.jiaqi.im` 同源访问与重定向；清单与签名先下载并验签再解析；
//! 归档采用流式写入临时文件、进度回调、取消检查、Range 续传与整包 SHA-256 校验。

use std::{
    fs,
    io::Write,
    path::Path,
    sync::Once,
    time::{Duration, Instant},
};

use futures_util::StreamExt;
use reqwest::{
    header::{CONTENT_RANGE, RANGE},
    redirect::Policy,
    Client, StatusCode,
};
use tokio::time::{sleep, timeout};

use super::{
    archive::sha256_file_hex,
    error::{LocalAiRuntimeError, RuntimeErrorCode},
    manifest::{
        parse_allowed_runtime_url, should_follow_redirect, verify_and_parse_manifest,
        RuntimeManifest, MAX_MANIFEST_BYTES, MAX_RUNTIME_ARCHIVE_BYTES, MAX_SIGNATURE_BYTES,
        RUNTIME_MANIFEST_URL, RUNTIME_SIGNATURE_URL,
    },
};

const MANIFEST_TIMEOUT: Duration = Duration::from_secs(20);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const ARCHIVE_REQUEST_TIMEOUT: Duration = Duration::from_secs(60 * 30);
const CHUNK_POLL_INTERVAL: Duration = Duration::from_millis(250);
const STREAM_STALL_TIMEOUT: Duration = Duration::from_secs(60);
const DOWNLOAD_ATTEMPTS: usize = 3;

fn ensure_tls_provider() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
    });
}

fn build_client(timeout: Duration) -> Result<Client, LocalAiRuntimeError> {
    ensure_tls_provider();
    Client::builder()
        .redirect(Policy::custom(|attempt| {
            let previous = attempt.previous().len();
            if should_follow_redirect(previous, attempt.url().as_str()) {
                attempt.follow()
            } else {
                attempt.error("本地推理运行时请求被重定向到非白名单来源。")
            }
        }))
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .user_agent(format!("Inkpoint/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| LocalAiRuntimeError::network(format!("初始化网络客户端失败：{error}")))
}

fn retry_backoff(attempt: usize) -> Duration {
    Duration::from_millis(300 * (attempt as u64 + 1))
}

#[derive(Clone, Copy)]
enum FetchKind {
    Manifest,
    Signature,
}

fn fetch_kind_error(kind: FetchKind, message: impl Into<String>) -> LocalAiRuntimeError {
    match kind {
        FetchKind::Manifest => LocalAiRuntimeError::manifest_invalid(message),
        FetchKind::Signature => LocalAiRuntimeError::signature_invalid(message),
    }
}

async fn fetch_bytes(
    client: &Client,
    url: &str,
    max_bytes: usize,
    kind: FetchKind,
) -> Result<Vec<u8>, LocalAiRuntimeError> {
    if parse_allowed_runtime_url(url).is_none() {
        return Err(fetch_kind_error(kind, "请求地址不在允许的 HTTPS 来源内。"));
    }
    let response =
        client.get(url).send().await.map_err(|error| {
            LocalAiRuntimeError::network(format!("请求运行时元数据失败：{error}"))
        })?;
    if parse_allowed_runtime_url(response.url().as_str()).is_none() {
        return Err(fetch_kind_error(kind, "响应地址不在允许的 HTTPS 来源内。"));
    }
    let status = response.status();
    if !status.is_success() {
        return Err(LocalAiRuntimeError::network(format!(
            "请求运行时元数据失败（HTTP {status}）。"
        )));
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| {
            LocalAiRuntimeError::network(format!("读取运行时元数据失败：{error}"))
        })?;
        if bytes.len() + chunk.len() > max_bytes {
            return Err(fetch_kind_error(kind, "运行时元数据超出允许大小。"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn fetch_with_retries(
    client: &Client,
    url: &str,
    max_bytes: usize,
    kind: FetchKind,
    attempts: usize,
) -> Result<Vec<u8>, LocalAiRuntimeError> {
    let attempts = attempts.max(1);
    let mut last_error = None;
    for attempt in 0..attempts {
        match fetch_bytes(client, url, max_bytes, kind).await {
            Ok(bytes) => return Ok(bytes),
            Err(error) => {
                last_error = Some(error);
                if attempt + 1 < attempts {
                    sleep(retry_backoff(attempt)).await;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| LocalAiRuntimeError::network("请求运行时元数据失败。")))
}

/// 拉取清单与签名，先验签再解析。`max_attempts` 控制网络重试次数。
pub(crate) async fn fetch_verified_manifest(
    updater_pubkey: &str,
    max_attempts: usize,
) -> Result<RuntimeManifest, LocalAiRuntimeError> {
    let client = build_client(MANIFEST_TIMEOUT)?;
    let manifest_bytes = fetch_with_retries(
        &client,
        RUNTIME_MANIFEST_URL,
        MAX_MANIFEST_BYTES,
        FetchKind::Manifest,
        max_attempts,
    )
    .await?;
    let signature_bytes = fetch_with_retries(
        &client,
        RUNTIME_SIGNATURE_URL,
        MAX_SIGNATURE_BYTES,
        FetchKind::Signature,
        max_attempts,
    )
    .await?;
    let signature = std::str::from_utf8(&signature_bytes)
        .map_err(|_| LocalAiRuntimeError::signature_invalid("清单签名文件不是有效 UTF-8。"))?;
    verify_and_parse_manifest(&manifest_bytes, signature.trim(), updater_pubkey)
}

/// 下载归档到 `part_path`：支持 Range 续传、进度回调与取消检查。
/// 校验最终 sizeBytes 与整包 SHA-256，失败/取消时由调用方清理 `.downloads` 目录。
pub(crate) async fn download_archive_file<F>(
    url: &str,
    expected_size: u64,
    expected_sha256: &str,
    part_path: &Path,
    is_cancelled: &(dyn Fn() -> bool + Sync),
    mut on_progress: F,
) -> Result<(), LocalAiRuntimeError>
where
    F: FnMut(u64, u64) + Send,
{
    if parse_allowed_runtime_url(url).is_none() {
        return Err(LocalAiRuntimeError::manifest_invalid(
            "归档地址不在允许的 HTTPS 来源内。",
        ));
    }
    if expected_size == 0 || expected_size > MAX_RUNTIME_ARCHIVE_BYTES {
        return Err(LocalAiRuntimeError::archive_invalid("归档大小非法。"));
    }
    if let Some(parent) = part_path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            LocalAiRuntimeError::download_failed(format!("创建下载目录失败：{error}"))
        })?;
    }
    let client = build_client(ARCHIVE_REQUEST_TIMEOUT)?;

    let mut last_error: Option<LocalAiRuntimeError> = None;
    for attempt in 0..DOWNLOAD_ATTEMPTS {
        if is_cancelled() {
            return Err(LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。"));
        }
        let attempt_result = download_once(
            &client,
            url,
            expected_size,
            part_path,
            is_cancelled,
            &mut on_progress,
        )
        .await;
        if let Err(error) = attempt_result {
            if error.code == RuntimeErrorCode::DownloadCancelled {
                return Err(error);
            }
            if error.code == RuntimeErrorCode::ArchiveInvalid {
                let _ = fs::remove_file(part_path);
                return Err(error);
            }
            last_error = Some(error);
            if attempt + 1 < DOWNLOAD_ATTEMPTS {
                sleep(retry_backoff(attempt)).await;
            }
            continue;
        }

        let actual_size = fs::metadata(part_path).map(|meta| meta.len()).unwrap_or(0);
        if actual_size != expected_size {
            let _ = fs::remove_file(part_path);
            last_error = Some(LocalAiRuntimeError::download_failed(format!(
                "归档大小与清单不一致（期望 {expected_size}，实际 {actual_size}）。"
            )));
            if attempt + 1 < DOWNLOAD_ATTEMPTS {
                sleep(retry_backoff(attempt)).await;
            }
            continue;
        }

        let actual_sha = sha256_file_hex(part_path)?;
        if !actual_sha.eq_ignore_ascii_case(expected_sha256) {
            let _ = fs::remove_file(part_path);
            return Err(LocalAiRuntimeError::archive_invalid(
                "运行时归档 SHA-256 校验失败。",
            ));
        }
        return Ok(());
    }

    Err(last_error.unwrap_or_else(|| LocalAiRuntimeError::download_failed("下载运行时归档失败。")))
}

async fn download_once<F>(
    client: &Client,
    url: &str,
    expected_size: u64,
    part_path: &Path,
    is_cancelled: &(dyn Fn() -> bool + Sync),
    on_progress: &mut F,
) -> Result<(), LocalAiRuntimeError>
where
    F: FnMut(u64, u64) + Send,
{
    if is_cancelled() {
        return Err(LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。"));
    }
    let existing = fs::metadata(part_path).map(|meta| meta.len()).unwrap_or(0);
    let existing = if existing > expected_size {
        let _ = fs::remove_file(part_path);
        0
    } else {
        existing
    };

    let mut request = client.get(url);
    if existing > 0 {
        request = request.header(RANGE, format!("bytes={existing}-"));
    }
    let response = request.send().await.map_err(|error| {
        if is_cancelled() {
            LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。")
        } else {
            LocalAiRuntimeError::download_failed(format!("请求归档失败：{error}"))
        }
    })?;
    if parse_allowed_runtime_url(response.url().as_str()).is_none() {
        return Err(LocalAiRuntimeError::manifest_invalid(
            "归档响应地址不在允许的 HTTPS 来源内。",
        ));
    }

    let status = response.status();
    let offset = if status == StatusCode::PARTIAL_CONTENT {
        if existing == 0 {
            return Err(LocalAiRuntimeError::download_failed(
                "服务端返回了无法续传的 206 响应。",
            ));
        }
        let content_range = response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if !content_range.starts_with(&format!("bytes {existing}-")) {
            let _ = fs::remove_file(part_path);
            return Err(LocalAiRuntimeError::download_failed(
                "Range 续传响应的 Content-Range 与本地进度不匹配。",
            ));
        }
        existing
    } else if status == StatusCode::OK {
        0
    } else if status == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = fs::remove_file(part_path);
        return Err(LocalAiRuntimeError::download_failed(
            "服务器拒绝续传范围，已重置临时文件。",
        ));
    } else {
        return Err(LocalAiRuntimeError::download_failed(format!(
            "下载归档失败（HTTP {status}）。"
        )));
    };

    let mut file = if offset == 0 {
        fs::File::create(part_path).map_err(|error| {
            LocalAiRuntimeError::download_failed(format!("创建下载临时文件失败：{error}"))
        })?
    } else {
        fs::OpenOptions::new()
            .append(true)
            .open(part_path)
            .map_err(|error| {
                LocalAiRuntimeError::download_failed(format!("打开续传临时文件失败：{error}"))
            })?
    };

    let mut downloaded = offset;
    on_progress(downloaded, expected_size);
    let mut stream = response.bytes_stream();
    let mut last_data_at = Instant::now();

    loop {
        if is_cancelled() {
            drop(file);
            return Err(LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。"));
        }
        match timeout(CHUNK_POLL_INTERVAL, stream.next()).await {
            Err(_) => {
                if is_cancelled() {
                    drop(file);
                    return Err(LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。"));
                }
                if last_data_at.elapsed() >= STREAM_STALL_TIMEOUT {
                    drop(file);
                    return Err(LocalAiRuntimeError::download_failed(
                        "下载连接长时间无数据，准备重试。",
                    ));
                }
            }
            Ok(None) => break,
            Ok(Some(Ok(chunk))) => {
                last_data_at = Instant::now();
                if chunk.is_empty() {
                    continue;
                }
                downloaded = downloaded.saturating_add(chunk.len() as u64);
                if downloaded > expected_size {
                    drop(file);
                    let _ = fs::remove_file(part_path);
                    return Err(LocalAiRuntimeError::archive_invalid(
                        "下载归档大小超过清单声明。",
                    ));
                }
                file.write_all(&chunk).map_err(|error| {
                    LocalAiRuntimeError::download_failed(format!("写入下载临时文件失败：{error}"))
                })?;
                on_progress(downloaded, expected_size);
            }
            Ok(Some(Err(error))) => {
                drop(file);
                if is_cancelled() {
                    return Err(LocalAiRuntimeError::cancelled("本地推理运行时下载已取消。"));
                }
                return Err(LocalAiRuntimeError::download_failed(format!(
                    "读取下载流失败：{error}"
                )));
            }
        }
    }

    file.flush().map_err(|error| {
        LocalAiRuntimeError::download_failed(format!("保存下载临时文件失败：{error}"))
    })?;
    drop(file);

    if downloaded < expected_size {
        return Err(LocalAiRuntimeError::download_failed(format!(
            "下载未完成（已下载 {downloaded} / {expected_size} 字节）。"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "md-editor-runtime-http-{label}-{}-{nanos}",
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

    #[test]
    fn download_archive_observes_cancellation_before_network_request() {
        let temp = TempDir::new("cancel");
        let part_path = temp.0.join(".downloads").join("runtime.tar.gz.part");
        let error = tauri::async_runtime::block_on(download_archive_file(
            "https://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-test.tar.gz",
            16,
            &"a".repeat(64),
            &part_path,
            &|| true,
            |_, _| {},
        ))
        .unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::DownloadCancelled);
        assert!(!part_path.exists());
    }
}
