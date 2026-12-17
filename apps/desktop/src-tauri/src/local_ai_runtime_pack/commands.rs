//! # 本地推理运行时 Tauri 命令与任务状态
//!
//! 负责下载任务并发保护（重复点击不相互踩踏）、进度事件广播、取消/删除/更新前停机，
//! 以及把清单、下载、安装与状态投影串成稳定命令契约：
//! - `get_local_ai_runtime_status`
//! - `check_local_ai_runtime_update`
//! - `download_local_ai_runtime`
//! - `cancel_local_ai_runtime_download`
//! - `delete_local_ai_runtime`
//! - 事件：`local-ai-runtime-progress`

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::time::sleep;

use crate::local_ai_runtime::LocalAiRuntimeState;

use super::{
    error::{LocalAiRuntimeError, RuntimeErrorCode},
    http::{download_archive_file, fetch_verified_manifest},
    install::install_staged_runtime,
    manifest::{
        current_platform_key, ensure_supported_cli_contract, validate_archive_url, RuntimeManifest,
        EMBEDDED_UPDATER_PUBKEY,
    },
    status::{
        downloading_status, error_status, remote_status, status_with_optional_manifest,
        unsupported_platform_status, ActiveDownloadView, LocalAiRuntimeStatus,
    },
    storage::{
        cleanup_temp_directories, download_part_path, inspect_installed, remove_runtime_root,
        runtime_root,
    },
};

pub(crate) const LOCAL_AI_RUNTIME_PROGRESS_EVENT: &str = "local-ai-runtime-progress";

const MANIFEST_CACHE_TTL: Duration = Duration::from_secs(300);
const CANCEL_WAIT_TIMEOUT: Duration = Duration::from_secs(10);
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

#[derive(Clone, Debug)]
struct ActiveDownload {
    cancel: Arc<AtomicBool>,
    runtime_version: String,
    archive_size_bytes: u64,
    downloaded_bytes: u64,
    cli_contract_version: u32,
}

impl ActiveDownload {
    fn view(&self) -> ActiveDownloadView {
        ActiveDownloadView {
            runtime_version: self.runtime_version.clone(),
            archive_size_bytes: self.archive_size_bytes,
            downloaded_bytes: self.downloaded_bytes,
            cli_contract_version: self.cli_contract_version,
        }
    }
}

struct CachedManifest {
    fetched_at: Instant,
    manifest: RuntimeManifest,
}

#[derive(Default)]
struct RuntimePackInner {
    active_download: Option<ActiveDownload>,
    cached_manifest: Option<CachedManifest>,
    deleting: bool,
}

/// 本地推理运行时组件管理状态（全局单例，通过 Tauri `manage` 注入）。
#[derive(Clone, Default)]
pub(crate) struct LocalAiRuntimePackState {
    inner: Arc<Mutex<RuntimePackInner>>,
}

enum DownloadClaim {
    Claimed(Arc<AtomicBool>),
    AlreadyActive(ActiveDownloadView),
    Deleting,
}

impl LocalAiRuntimePackState {
    fn claim_download(&self) -> DownloadClaim {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if inner.deleting {
            return DownloadClaim::Deleting;
        }
        if let Some(active) = &inner.active_download {
            return DownloadClaim::AlreadyActive(active.view());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        inner.active_download = Some(ActiveDownload {
            cancel: Arc::clone(&cancel),
            runtime_version: String::new(),
            archive_size_bytes: 0,
            downloaded_bytes: 0,
            cli_contract_version: 0,
        });
        DownloadClaim::Claimed(cancel)
    }

    fn update_download_manifest(
        &self,
        runtime_version: &str,
        archive_size_bytes: u64,
        contract: u32,
    ) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(active) = inner.active_download.as_mut() {
            active.runtime_version = runtime_version.to_string();
            active.archive_size_bytes = archive_size_bytes;
            active.cli_contract_version = contract;
            active.downloaded_bytes = 0;
        }
    }

    fn update_downloaded_bytes(&self, downloaded_bytes: u64) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(active) = inner.active_download.as_mut() {
            active.downloaded_bytes = downloaded_bytes;
        }
    }

    fn active_download(&self) -> Option<ActiveDownloadView> {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .active_download
            .as_ref()
            .map(ActiveDownload::view)
    }

    fn cancel_active_download(&self) -> Option<Arc<AtomicBool>> {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .active_download
            .as_ref()
            .map(|active| Arc::clone(&active.cancel))
    }

    fn clear_active_download(&self) {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .active_download = None;
    }

    fn store_manifest(&self, manifest: RuntimeManifest) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.cached_manifest = Some(CachedManifest {
            fetched_at: Instant::now(),
            manifest,
        });
    }

    fn cached_manifest(&self) -> Option<RuntimeManifest> {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .cached_manifest
            .as_ref()
            .map(|cached| cached.manifest.clone())
    }

    fn fresh_cached_manifest(&self) -> Option<RuntimeManifest> {
        let inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.cached_manifest.as_ref().and_then(|cached| {
            if cached.fetched_at.elapsed() < MANIFEST_CACHE_TTL {
                Some(cached.manifest.clone())
            } else {
                None
            }
        })
    }

    fn set_deleting(&self, deleting: bool) {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .deleting = deleting;
    }
}

fn emit_status(app: &AppHandle, status: &LocalAiRuntimeStatus) {
    let _ = app.emit(LOCAL_AI_RUNTIME_PROGRESS_EVENT, status);
}

/// 在更新/删除/激活前停止正在运行的 llama-server，并等待子进程回收。
fn stop_local_ai_runtime(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<LocalAiRuntimeState>() {
        if let Ok(mut manager) = runtime.manager().lock() {
            manager.stop_runtime();
        }
    }
}

fn offline_status_for_current_platform(
    root: &Path,
    state: &LocalAiRuntimePackState,
) -> LocalAiRuntimeStatus {
    let platform_key = current_platform_key().unwrap_or("unsupported");
    let inspection = inspect_installed(root, platform_key);
    match current_platform_key() {
        Some(platform_key) => {
            let manifest = state.cached_manifest();
            status_with_optional_manifest(platform_key, &inspection, manifest.as_ref())
        }
        None => unsupported_platform_status(&inspection),
    }
}

#[tauri::command]
pub(crate) async fn get_local_ai_runtime_status(
    state: State<'_, LocalAiRuntimePackState>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let state = (*state).clone();
    let root = runtime_root()?;
    let Some(platform_key) = current_platform_key() else {
        let inspection = inspect_installed(&root, "unsupported");
        return Ok(unsupported_platform_status(&inspection));
    };

    if let Some(active) = state.active_download() {
        let inspection = inspect_installed(&root, platform_key);
        return Ok(downloading_status(platform_key, &inspection, &active));
    }

    if let Some(manifest) = state.fresh_cached_manifest() {
        let inspection = inspect_installed(&root, platform_key);
        return Ok(remote_status(platform_key, &inspection, Ok(&manifest)));
    }

    let manifest_result = fetch_verified_manifest(EMBEDDED_UPDATER_PUBKEY, 2).await;
    let inspection = inspect_installed(&root, platform_key);
    match manifest_result {
        Ok(manifest) => {
            state.store_manifest(manifest.clone());
            Ok(remote_status(platform_key, &inspection, Ok(&manifest)))
        }
        Err(error) => Ok(remote_status(platform_key, &inspection, Err(&error))),
    }
}

#[tauri::command]
pub(crate) async fn check_local_ai_runtime_update(
    state: State<'_, LocalAiRuntimePackState>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let state = (*state).clone();
    let root = runtime_root()?;
    let Some(platform_key) = current_platform_key() else {
        let inspection = inspect_installed(&root, "unsupported");
        return Ok(unsupported_platform_status(&inspection));
    };

    if let Some(active) = state.active_download() {
        let inspection = inspect_installed(&root, platform_key);
        return Ok(downloading_status(platform_key, &inspection, &active));
    }

    let manifest = fetch_verified_manifest(EMBEDDED_UPDATER_PUBKEY, 3).await?;
    state.store_manifest(manifest.clone());
    let inspection = inspect_installed(&root, platform_key);
    Ok(remote_status(platform_key, &inspection, Ok(&manifest)))
}

#[tauri::command]
pub(crate) async fn download_local_ai_runtime(
    app: AppHandle,
    state: State<'_, LocalAiRuntimePackState>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let state = (*state).clone();
    let root = runtime_root()?;
    let Some(platform_key) = current_platform_key() else {
        let inspection = inspect_installed(&root, "unsupported");
        let status = unsupported_platform_status(&inspection);
        emit_status(&app, &status);
        return Ok(status);
    };

    let cancel = match state.claim_download() {
        DownloadClaim::AlreadyActive(active) => {
            let inspection = inspect_installed(&root, platform_key);
            return Ok(downloading_status(platform_key, &inspection, &active));
        }
        DownloadClaim::Deleting => {
            return Err(LocalAiRuntimeError::new(
                RuntimeErrorCode::Busy,
                "本地推理运行时正在删除，请稍后再试。",
            ));
        }
        DownloadClaim::Claimed(cancel) => cancel,
    };

    let result = run_download_pipeline(
        app.clone(),
        state.clone(),
        root.clone(),
        platform_key,
        cancel,
    )
    .await;

    match result {
        Ok(status) => {
            state.clear_active_download();
            emit_status(&app, &status);
            Ok(status)
        }
        Err(error) => {
            cleanup_temp_directories(&root);
            let inspection = inspect_installed(&root, platform_key);
            let manifest = state.cached_manifest();
            let status = if error.code == RuntimeErrorCode::DownloadCancelled {
                status_with_optional_manifest(platform_key, &inspection, manifest.as_ref())
            } else {
                error_status(platform_key, &inspection, manifest.as_ref(), &error)
            };
            emit_status(&app, &status);
            state.clear_active_download();
            Err(error)
        }
    }
}

async fn run_download_pipeline(
    app: AppHandle,
    state: LocalAiRuntimePackState,
    root: PathBuf,
    platform_key: &'static str,
    cancel: Arc<AtomicBool>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let manifest = fetch_verified_manifest(EMBEDDED_UPDATER_PUBKEY, 3).await?;
    state.store_manifest(manifest.clone());
    ensure_supported_cli_contract(&manifest)?;
    let platform = manifest
        .platforms
        .get(platform_key)
        .cloned()
        .ok_or_else(|| {
            LocalAiRuntimeError::new(
                RuntimeErrorCode::UnsupportedPlatform,
                format!("运行时清单未提供当前平台 {platform_key} 的组件。"),
            )
        })?;
    validate_archive_url(&manifest.runtime_version, &platform.archive, &platform.url)?;
    state.update_download_manifest(
        &manifest.runtime_version,
        platform.size_bytes,
        manifest.cli_contract_version,
    );

    let inspection = inspect_installed(&root, platform_key);
    if let Some(active) = state.active_download() {
        emit_status(
            &app,
            &downloading_status(platform_key, &inspection, &active),
        );
    }

    let part_path = download_part_path(&root, &manifest.runtime_version);
    let progress_state = state.clone();
    let progress_app = app.clone();
    let progress_root = root.clone();
    let mut last_emit: Option<Instant> = None;
    let download_result = download_archive_file(
        &platform.url,
        platform.size_bytes,
        &platform.sha256,
        &part_path,
        &|| cancel.load(Ordering::SeqCst),
        |downloaded, total| {
            progress_state.update_downloaded_bytes(downloaded);
            let now = Instant::now();
            let should_emit = last_emit
                .map_or(true, |at| now.duration_since(at) >= PROGRESS_EMIT_INTERVAL)
                || downloaded >= total;
            if !should_emit {
                return;
            }
            last_emit = Some(now);
            if let Some(active) = progress_state.active_download() {
                let inspection = inspect_installed(&progress_root, platform_key);
                emit_status(
                    &progress_app,
                    &downloading_status(platform_key, &inspection, &active),
                );
            }
        },
    )
    .await;
    download_result?;

    let install_root = root.clone();
    let install_manifest = manifest.clone();
    let install_archive = part_path.clone();
    let install_app = app.clone();
    let install_cancel = Arc::clone(&cancel);
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || install_cancel.load(Ordering::SeqCst);
        install_staged_runtime(
            &install_root,
            &install_manifest,
            platform_key,
            &install_archive,
            &is_cancelled,
            || {
                stop_local_ai_runtime(&install_app);
                Ok(())
            },
        )
    })
    .await
    .map_err(|error| {
        LocalAiRuntimeError::install_failed(format!("安装运行时任务异常终止：{error}"))
    })?;
    install_result?;

    let inspection = inspect_installed(&root, platform_key);
    Ok(remote_status(platform_key, &inspection, Ok(&manifest)))
}

#[tauri::command]
pub(crate) async fn cancel_local_ai_runtime_download(
    app: AppHandle,
    state: State<'_, LocalAiRuntimePackState>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let state = (*state).clone();
    let root = runtime_root()?;
    let platform_key = current_platform_key().unwrap_or("unsupported");

    if let Some(cancel) = state.cancel_active_download() {
        cancel.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + CANCEL_WAIT_TIMEOUT;
        while state.active_download().is_some() && Instant::now() < deadline {
            sleep(Duration::from_millis(50)).await;
        }
        if let Some(active) = state.active_download() {
            // 在途网络请求可能仍在收尾；取消标记已写入，任务结束时会广播最终状态。
            let inspection = inspect_installed(&root, platform_key);
            return Ok(downloading_status(platform_key, &inspection, &active));
        }
    } else {
        // 无活动下载时清理上次残留临时文件。
        cleanup_temp_directories(&root);
    }

    let status = offline_status_for_current_platform(&root, &state);
    emit_status(&app, &status);
    Ok(status)
}

async fn wait_for_delete_ready(
    state: &LocalAiRuntimePackState,
    wait_timeout: Duration,
) -> Result<(), LocalAiRuntimeError> {
    if let Some(cancel) = state.cancel_active_download() {
        cancel.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + wait_timeout;
        while state.active_download().is_some() && Instant::now() < deadline {
            sleep(Duration::from_millis(50)).await;
        }
        if state.active_download().is_some() {
            return Err(LocalAiRuntimeError::new(
                RuntimeErrorCode::Busy,
                "本地推理运行时仍在下载，请取消下载后再删除。",
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn delete_local_ai_runtime(
    app: AppHandle,
    state: State<'_, LocalAiRuntimePackState>,
) -> Result<LocalAiRuntimeStatus, LocalAiRuntimeError> {
    let state = (*state).clone();
    let root = runtime_root()?;
    state.set_deleting(true);

    if let Err(error) = wait_for_delete_ready(&state, CANCEL_WAIT_TIMEOUT).await {
        state.set_deleting(false);
        return Err(error);
    }

    let delete_app = app.clone();
    let delete_root = root.clone();
    let delete_result = match tauri::async_runtime::spawn_blocking(move || {
        stop_local_ai_runtime(&delete_app);
        cleanup_temp_directories(&delete_root);
        remove_runtime_root(&delete_root)
    })
    .await
    {
        Ok(result) => result,
        Err(error) => Err(LocalAiRuntimeError::delete_failed(format!(
            "删除运行时任务异常终止：{error}"
        ))),
    };
    // 无论删除任务是正常失败还是任务异常终止，都必须释放删除中标记，避免后续下载被永久拒绝。
    state.set_deleting(false);

    if let Err(error) = delete_result {
        let platform_key = current_platform_key().unwrap_or("unsupported");
        let inspection = inspect_installed(&root, platform_key);
        let manifest = state.cached_manifest();
        let status = error_status(platform_key, &inspection, manifest.as_ref(), &error);
        emit_status(&app, &status);
        return Err(error);
    }

    let status = offline_status_for_current_platform(&root, &state);
    emit_status(&app, &status);
    Ok(status)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_claim_is_exclusive_and_deleting_blocks_new_downloads() {
        let state = LocalAiRuntimePackState::default();
        let cancel = match state.claim_download() {
            DownloadClaim::Claimed(cancel) => cancel,
            _ => panic!("首次下载应成功占用活动下载槽"),
        };
        state.update_download_manifest("llama-b9789-r1", 4096, 1);
        state.update_downloaded_bytes(1024);
        match state.claim_download() {
            DownloadClaim::AlreadyActive(active) => {
                assert_eq!(active.runtime_version, "llama-b9789-r1");
                assert_eq!(active.archive_size_bytes, 4096);
                assert_eq!(active.downloaded_bytes, 1024);
                assert_eq!(active.cli_contract_version, 1);
            }
            _ => panic!("下载进行中再次下载应返回当前活动下载视图"),
        }
        state.clear_active_download();
        state.set_deleting(true);
        assert!(matches!(state.claim_download(), DownloadClaim::Deleting));
        state.set_deleting(false);
        assert!(matches!(state.claim_download(), DownloadClaim::Claimed(_)));
        assert!(!cancel.load(Ordering::SeqCst));
    }

    #[test]
    fn delete_during_active_download_returns_busy_and_requests_cancel() {
        let state = LocalAiRuntimePackState::default();
        let cancel = match state.claim_download() {
            DownloadClaim::Claimed(cancel) => cancel,
            _ => panic!("首次下载应成功占用活动下载槽"),
        };
        let error = tauri::async_runtime::block_on(wait_for_delete_ready(&state, Duration::ZERO))
            .unwrap_err();
        assert_eq!(error.code, RuntimeErrorCode::Busy);
        assert!(error.message.contains("仍在下载"));
        assert!(cancel.load(Ordering::SeqCst));
        assert!(state.active_download().is_some());
    }
}
