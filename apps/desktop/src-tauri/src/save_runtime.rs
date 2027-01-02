//! # Save Runtime Concurrency Gate
//!
//! 提供文档保存事务的跨线程/跨进程代际（Epoch）与序列号（Sequence）并发协调保证：
//! - **代际隔离（Epoch Isolation）**：每次文档切换或运行时重新附加（Attach）时单调递增 `current_epoch`，
//!   并自动使所有前代尚未完成的落后写入请求作废（`RetiredEpoch`）；
//! - **单调水位线（Monotonic Watermark）**：记录 `highest_admitted_sequence` 与 `highest_committed_sequence`，
//!   拦截任何延迟到达或乱序到达的旧保存请求（`SupersededBeforeCommit`），防止旧内容覆盖新内容；
//! - **毒化恢复（Poison Recovery）**：当并发线程发生 panic 时，安全捕获并恢复锁状态，
//!   保证单例运行时不会永久死锁；
//! - **关键区追踪（Critical Jobs Tracking）**：追踪正在执行文件落盘的关键区作业，确保原子提交与诊断。

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    sync::{Arc, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::file_commands::save_target::ConfirmedSave;
use crate::platform_contract::is_editor_webview;

const MAX_JS_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const TOKEN_ID_SEED_MODULUS: u64 = u32::MAX as u64;

/// 线程安全的文档保存提交闸门。
/// 跨前端 Webview 与 Tauri 原生保存作业协调并发与代际顺序。
#[derive(Clone)]
pub(crate) struct SaveCommitGate {
    inner: Arc<Mutex<SaveGateState>>,
    retired: Arc<AtomicBool>,
}

/// Each editor owns its own ordering watermark and same-batch commit evidence.
pub(crate) struct WindowSaveRuntimes {
    windows: Mutex<HashMap<String, SaveCommitGate>>,
    next_token: AtomicU64,
}

impl Default for WindowSaveRuntimes {
    fn default() -> Self {
        Self {
            windows: Mutex::default(),
            next_token: AtomicU64::new(first_token_id(process_nonce())),
        }
    }
}

impl WindowSaveRuntimes {
    pub(crate) fn attach(&self, label: &str) -> Result<SaveCommitGate, String> {
        let mut windows = self.windows.lock().map_err(|error| error.to_string())?;
        Ok(windows.entry(label.to_owned()).or_default().clone())
    }

    pub(crate) fn gate(&self, label: &str) -> Option<SaveCommitGate> {
        self.windows.lock().ok()?.get(label).cloned()
    }

    pub(crate) fn next_token(&self) -> u64 {
        self.next_token.fetch_add(1, Ordering::Relaxed)
    }

    pub(crate) fn release_window(&self, label: &str) {
        if let Ok(mut windows) = self.windows.lock() {
            if let Some(gate) = windows.remove(label) {
                gate.retired.store(true, Ordering::Release);
            }
        }
    }
}

#[derive(Debug)]
struct SaveGateState {
    process_nonce: u64,
    current_epoch: u64,
    current_token_id: u64,
    highest_admitted_sequence: u64,
    highest_committed_sequence: u64,
    poison_recoveries: u64,
    active_critical_jobs: u64,
    max_critical_jobs: u64,
    confirmed_save: Option<ConfirmedSave>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeSaveOrderingToken {
    pub(crate) epoch: u64,
    pub(crate) id: u64,
    pub(crate) runtime_sequence: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum NativeSaveDestination {
    CurrentPath {
        path: String,
        /// 发起保存时观测到的磁盘内容版本令牌。
        ///
        /// 提供后，原生层会在原子 rename 之前与磁盘现状比对：内容已变或文件消失时不写入。
        #[serde(default)]
        expected_version: Option<String>,
    },
    Prompt {
        suggested_path: Option<String>,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveWarning {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum NativeSaveResult {
    Committed {
        runtime_sequence: u64,
        file_path: String,
        /// 已提交内容的磁盘版本令牌，供宿主同步推进期望基线
        version: String,
        warnings: Vec<SaveWarning>,
    },
    /// 保护性冲突：目标路径已不是期望基线，未写入任何字节
    Conflict {
        runtime_sequence: u64,
        reason: &'static str,
        file_path: String,
    },
    NotCommitted {
        disposition: &'static str,
        runtime_sequence: u64,
        phase: &'static str,
        error_code: Option<String>,
    },
    SupersededBeforeCommit {
        reason: &'static str,
        runtime_sequence: u64,
        current_epoch: u64,
        highest_admitted_runtime_sequence: u64,
    },
    Indeterminate {
        runtime_sequence: u64,
        error_code: String,
    },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum AttachSaveRuntimeResult {
    Attached {
        epoch: u64,
        id: u64,
        sequence_seed: u64,
    },
    Rejected {
        reason: &'static str,
    },
    Indeterminate {
        error_code: String,
    },
}

pub(crate) enum SavePathResolution {
    Selected {
        path: PathBuf,
        /// 期望的磁盘内容版本（仅当前路径保存会带）
        expected_version: Option<String>,
    },
    Cancelled,
    Failed {
        phase: &'static str,
        error_code: String,
    },
}

pub(crate) enum SaveCommitResult {
    Committed {
        file_path: String,
        version: String,
        warnings: Vec<SaveWarning>,
    },
    /// 落盘前基线比对失败：目标已被外部改动或已消失
    Conflict {
        file_path: String,
        reason: &'static str,
    },
    Failed {
        phase: &'static str,
        error_code: String,
    },
}

impl Default for SaveCommitGate {
    fn default() -> Self {
        Self::new(process_nonce())
    }
}

impl SaveCommitGate {
    fn new(process_nonce: u64) -> Self {
        Self {
            retired: Arc::new(AtomicBool::new(false)),
            inner: Arc::new(Mutex::new(SaveGateState {
                process_nonce,
                current_epoch: 0,
                current_token_id: 0,
                highest_admitted_sequence: 0,
                highest_committed_sequence: 0,
                poison_recoveries: 0,
                active_critical_jobs: 0,
                max_critical_jobs: 0,
                confirmed_save: None,
            })),
        }
    }

    #[cfg(test)]
    pub(crate) fn attach_blocking(&self) -> AttachSaveRuntimeResult {
        self.attach_with_token(None)
    }

    pub(crate) fn attach_with_token(&self, token: Option<u64>) -> AttachSaveRuntimeResult {
        let mut state = self.lock_recovering_poison();
        if self.retired.load(Ordering::Acquire) {
            return AttachSaveRuntimeResult::Rejected {
                reason: "editor-generation-retired",
            };
        }
        mark_critical_job_started(&mut state);
        let next_token_id = if token.is_some() {
            token
        } else if state.current_token_id == 0 {
            Some(first_token_id(state.process_nonce))
        } else {
            state.current_token_id.checked_add(1)
        };
        let result = match (state.current_epoch.checked_add(1), next_token_id) {
            (Some(epoch), Some(id)) => {
                if epoch > MAX_JS_SAFE_INTEGER || id > MAX_JS_SAFE_INTEGER {
                    mark_critical_job_finished(&mut state);
                    return AttachSaveRuntimeResult::Indeterminate {
                        error_code: "save-runtime-epoch-exhausted".to_string(),
                    };
                }
                state.current_epoch = epoch;
                state.current_token_id = id;
                state.highest_admitted_sequence = 0;
                state.highest_committed_sequence = 0;
                state.confirmed_save = None;
                AttachSaveRuntimeResult::Attached {
                    epoch,
                    id,
                    sequence_seed: 0,
                }
            }
            _ => AttachSaveRuntimeResult::Indeterminate {
                error_code: "save-runtime-epoch-exhausted".to_string(),
            },
        };
        mark_critical_job_finished(&mut state);
        result
    }

    #[cfg(test)]
    pub(crate) fn run_save_job<ResolvePath, Commit>(
        &self,
        ordering_token: NativeSaveOrderingToken,
        markdown_lf: &str,
        resolve_path: ResolvePath,
        commit: Commit,
    ) -> NativeSaveResult
    where
        ResolvePath: FnOnce() -> SavePathResolution,
        Commit: FnOnce(&PathBuf, Option<&str>, &[u8]) -> SaveCommitResult,
    {
        self.run_ordered_save(ordering_token, markdown_lf, |_, bytes| {
            finish_save_job(
                ordering_token.runtime_sequence,
                resolve_path,
                |path, expected| commit(path, expected, bytes),
            )
        })
    }

    pub(crate) fn run_ordered_save(
        &self,
        token: NativeSaveOrderingToken,
        markdown_lf: &str,
        save: impl FnOnce(&mut Option<ConfirmedSave>, &[u8]) -> NativeSaveResult,
    ) -> NativeSaveResult {
        let mut state = self.lock_recovering_poison();
        if self.retired.load(Ordering::Acquire) {
            return not_committed(
                token.runtime_sequence,
                "validation",
                "editor-generation-retired",
            );
        }
        run_save_job_with_state(&mut state, token, markdown_lf, save)
    }

    fn lock_recovering_poison(&self) -> MutexGuard<'_, SaveGateState> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                let mut state = poisoned.into_inner();
                state.poison_recoveries = state.poison_recoveries.saturating_add(1);
                state.active_critical_jobs = 0;
                state.confirmed_save = None;
                self.inner.clear_poison();
                state
            }
        }
    }

    #[cfg(test)]
    fn snapshot(&self) -> SaveGateSnapshot {
        let state = self.lock_recovering_poison();
        SaveGateSnapshot {
            process_nonce: state.process_nonce,
            current_epoch: state.current_epoch,
            current_token_id: state.current_token_id,
            highest_admitted_sequence: state.highest_admitted_sequence,
            highest_committed_sequence: state.highest_committed_sequence,
            poison_recoveries: state.poison_recoveries,
            active_critical_jobs: state.active_critical_jobs,
            max_critical_jobs: state.max_critical_jobs,
        }
    }
}

impl NativeSaveResult {
    pub(crate) fn indeterminate(runtime_sequence: u64, error_code: impl Into<String>) -> Self {
        Self::Indeterminate {
            runtime_sequence,
            error_code: error_code.into(),
        }
    }

    pub(crate) fn rejected_non_main(runtime_sequence: u64) -> Self {
        Self::NotCommitted {
            disposition: "failed",
            runtime_sequence,
            phase: "validation",
            error_code: Some("non-main-webview".to_string()),
        }
    }
}

pub(crate) fn reject_non_main_attach(label: &str) -> Option<AttachSaveRuntimeResult> {
    (!is_editor_webview(label)).then_some(AttachSaveRuntimeResult::Rejected {
        reason: "non-main-webview",
    })
}

pub(crate) fn reject_non_main_save(label: &str, runtime_sequence: u64) -> Option<NativeSaveResult> {
    (!is_editor_webview(label)).then(|| NativeSaveResult::rejected_non_main(runtime_sequence))
}

fn run_save_job_with_state(
    state: &mut SaveGateState,
    ordering_token: NativeSaveOrderingToken,
    markdown_lf: &str,
    save: impl FnOnce(&mut Option<ConfirmedSave>, &[u8]) -> NativeSaveResult,
) -> NativeSaveResult {
    if ordering_token.runtime_sequence == 0 {
        return not_committed(
            ordering_token.runtime_sequence,
            "validation",
            "runtime-sequence-zero",
        );
    }
    if ordering_token.runtime_sequence > MAX_JS_SAFE_INTEGER {
        return not_committed(
            ordering_token.runtime_sequence,
            "validation",
            "runtime-sequence-overflow",
        );
    }
    if markdown_lf.contains('\r') {
        return not_committed(
            ordering_token.runtime_sequence,
            "validation",
            "markdown-not-canonical-lf",
        );
    }
    if ordering_token.epoch != state.current_epoch || ordering_token.id != state.current_token_id {
        return NativeSaveResult::SupersededBeforeCommit {
            reason: "retired-epoch",
            runtime_sequence: ordering_token.runtime_sequence,
            current_epoch: state.current_epoch,
            highest_admitted_runtime_sequence: state.highest_admitted_sequence,
        };
    }
    if ordering_token.runtime_sequence <= state.highest_admitted_sequence {
        return NativeSaveResult::SupersededBeforeCommit {
            reason: "non-monotonic-sequence",
            runtime_sequence: ordering_token.runtime_sequence,
            current_epoch: state.current_epoch,
            highest_admitted_runtime_sequence: state.highest_admitted_sequence,
        };
    }

    state.highest_admitted_sequence = ordering_token.runtime_sequence;
    mark_critical_job_started(state);
    let result = save(&mut state.confirmed_save, markdown_lf.as_bytes());
    if matches!(result, NativeSaveResult::Committed { .. }) {
        state.highest_committed_sequence = ordering_token.runtime_sequence;
    }
    mark_critical_job_finished(state);
    result
}

pub(crate) fn finish_save_job(
    runtime_sequence: u64,
    resolve_path: impl FnOnce() -> SavePathResolution,
    commit: impl FnOnce(&PathBuf, Option<&str>) -> SaveCommitResult,
) -> NativeSaveResult {
    let (path, expected_version) = match resolve_path() {
        SavePathResolution::Selected {
            path,
            expected_version,
        } => (path, expected_version),
        SavePathResolution::Cancelled => {
            return NativeSaveResult::NotCommitted {
                disposition: "cancelled",
                runtime_sequence,
                phase: "dialog",
                error_code: None,
            };
        }
        SavePathResolution::Failed { phase, error_code } => {
            return not_committed(runtime_sequence, phase, error_code);
        }
    };

    match commit(&path, expected_version.as_deref()) {
        SaveCommitResult::Committed {
            file_path,
            version,
            warnings,
        } => NativeSaveResult::Committed {
            runtime_sequence,
            file_path,
            version,
            warnings,
        },
        SaveCommitResult::Conflict { file_path, reason } => NativeSaveResult::Conflict {
            runtime_sequence,
            reason,
            file_path,
        },
        SaveCommitResult::Failed { phase, error_code } => {
            not_committed(runtime_sequence, phase, error_code)
        }
    }
}

pub(crate) fn not_committed(
    runtime_sequence: u64,
    phase: &'static str,
    error_code: impl Into<String>,
) -> NativeSaveResult {
    NativeSaveResult::NotCommitted {
        disposition: "failed",
        runtime_sequence,
        phase,
        error_code: Some(error_code.into()),
    }
}

fn mark_critical_job_started(state: &mut SaveGateState) {
    state.active_critical_jobs = state.active_critical_jobs.saturating_add(1);
    state.max_critical_jobs = state.max_critical_jobs.max(state.active_critical_jobs);
}

fn mark_critical_job_finished(state: &mut SaveGateState) {
    state.active_critical_jobs = state.active_critical_jobs.saturating_sub(1);
}

fn process_nonce() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(1)
        .max(1)
}

fn first_token_id(process_nonce: u64) -> u64 {
    process_nonce % TOKEN_ID_SEED_MODULUS + 1
}

#[cfg(test)]
#[derive(Debug, PartialEq, Eq)]
struct SaveGateSnapshot {
    process_nonce: u64,
    current_epoch: u64,
    current_token_id: u64,
    highest_admitted_sequence: u64,
    highest_committed_sequence: u64,
    poison_recoveries: u64,
    active_critical_jobs: u64,
    max_critical_jobs: u64,
}

#[cfg(test)]
mod tests {
    use std::{
        panic::{catch_unwind, AssertUnwindSafe},
        path::Path,
        sync::{mpsc, Arc, Barrier},
        thread,
        time::Duration,
    };

    use super::*;

    #[test]
    fn attaching_or_closing_a_second_window_preserves_the_first_save_chain() {
        let runtimes = WindowSaveRuntimes::default();
        let first = runtimes.attach("main").unwrap();
        let second = runtimes.attach("editor-test").unwrap();
        let first_id = runtimes.next_token();
        let second_id = runtimes.next_token();
        assert_eq!(
            first.attach_with_token(Some(first_id)),
            attached(1, first_id)
        );
        assert_eq!(
            second.attach_with_token(Some(second_id)),
            attached(1, second_id)
        );
        assert!(matches!(
            run_success(&second, token(1, first_id, 1), "/tmp/foreign.md"),
            NativeSaveResult::SupersededBeforeCommit { .. }
        ));
        assert!(matches!(
            run_success(&first, token(1, first_id, 1), "/tmp/main.md"),
            NativeSaveResult::Committed { .. }
        ));
        runtimes.release_window("editor-test");
        assert!(runtimes.gate("editor-test").is_none());
        assert!(matches!(
            run_success(&second, token(1, second_id, 1), "/tmp/retired.md"),
            NativeSaveResult::NotCommitted { error_code: Some(error), .. }
                if error == "editor-generation-retired"
        ));
        assert!(matches!(
            run_success(&first, token(1, first_id, 2), "/tmp/main.md"),
            NativeSaveResult::Committed { .. }
        ));
    }

    #[test]
    fn attach_retires_the_previous_epoch_and_resets_sequence_watermarks() {
        let gate = SaveCommitGate::new(0);
        assert_eq!(gate.attach_blocking(), attached(1, 1));
        assert!(matches!(
            run_success(&gate, token(1, 1, 1), "/tmp/a.md"),
            NativeSaveResult::Committed { .. }
        ));
        assert_eq!(gate.attach_blocking(), attached(2, 2));

        let retired = run_success(&gate, token(1, 1, 2), "/tmp/old.md");
        assert!(matches!(
            retired,
            NativeSaveResult::SupersededBeforeCommit {
                reason: "retired-epoch",
                ..
            }
        ));
        assert_eq!(gate.snapshot().highest_admitted_sequence, 0);
    }

    #[test]
    fn higher_native_delivery_rejects_a_delayed_lower_sequence_before_side_effects() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        assert!(matches!(
            run_success(&gate, token(1, 1, 3), "/tmp/c.md"),
            NativeSaveResult::Committed { .. }
        ));
        let side_effect = Arc::new(Mutex::new(false));
        let observed = Arc::clone(&side_effect);
        let delayed = gate.run_save_job(
            token(1, 1, 2),
            "B\n",
            || {
                *observed.lock().unwrap() = true;
                SavePathResolution::Selected {
                    path: PathBuf::from("/tmp/b.md"),
                    expected_version: None,
                }
            },
            |path, _expected, _| committed(path),
        );

        assert!(matches!(
            delayed,
            NativeSaveResult::SupersededBeforeCommit {
                reason: "non-monotonic-sequence",
                ..
            }
        ));
        assert!(!*side_effect.lock().unwrap());
        assert_eq!(gate.snapshot().highest_committed_sequence, 3);
    }

    #[test]
    fn one_gate_serializes_jobs_and_reattach_behind_an_active_commit() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let worker_gate = gate.clone();
        let worker_entered = Arc::clone(&entered);
        let worker_release = Arc::clone(&release);
        let worker = thread::spawn(move || {
            worker_gate.run_save_job(
                token(1, 1, 1),
                "B\n",
                || SavePathResolution::Selected {
                    path: PathBuf::from("/tmp/b.md"),
                    expected_version: None,
                },
                |path, _, _| {
                    worker_entered.wait();
                    worker_release.wait();
                    committed(path)
                },
            )
        });
        entered.wait();

        let attach_gate = gate.clone();
        let (sender, receiver) = mpsc::channel();
        let attach = thread::spawn(move || sender.send(attach_gate.attach_blocking()).unwrap());
        assert!(receiver.recv_timeout(Duration::from_millis(20)).is_err());
        release.wait();
        assert!(matches!(
            worker.join().unwrap(),
            NativeSaveResult::Committed { .. }
        ));
        assert_eq!(
            receiver.recv_timeout(Duration::from_secs(1)).unwrap(),
            attached(2, 2)
        );
        attach.join().unwrap();
        assert_eq!(gate.snapshot().max_critical_jobs, 1);
    }

    #[test]
    fn poison_recovery_preserves_gate_identity_and_allows_higher_work() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        let panic = catch_unwind(AssertUnwindSafe(|| {
            gate.run_save_job(
                token(1, 1, 1),
                "panic\n",
                || SavePathResolution::Selected {
                    path: PathBuf::from("/tmp/panic.md"),
                    expected_version: None,
                },
                |_, _, _| panic!("simulated helper panic"),
            );
        }));
        assert!(panic.is_err());

        let recovered = run_success(&gate, token(1, 1, 2), "/tmp/recovered.md");
        assert!(matches!(recovered, NativeSaveResult::Committed { .. }));
        let snapshot = gate.snapshot();
        assert_eq!(snapshot.process_nonce, 0);
        assert_eq!(snapshot.poison_recoveries, 1);
        assert_eq!(snapshot.highest_committed_sequence, 2);
    }

    #[test]
    fn validation_cancel_failure_and_warning_keep_commit_certainty_explicit() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        let path_resolution_called = Arc::new(Mutex::new(false));
        let observed = Arc::clone(&path_resolution_called);
        let crlf = gate.run_save_job(
            token(1, 1, 1),
            "bad\r\n",
            || {
                *observed.lock().unwrap() = true;
                SavePathResolution::Selected {
                    path: PathBuf::from("/tmp/crlf.md"),
                    expected_version: None,
                }
            },
            |path, _expected, _| committed(path),
        );
        assert!(matches!(
            crlf,
            NativeSaveResult::NotCommitted {
                phase: "validation",
                ..
            }
        ));
        assert!(!*path_resolution_called.lock().unwrap());

        let cancelled = gate.run_save_job(
            token(1, 1, 2),
            "cancel\n",
            || SavePathResolution::Cancelled,
            |path, _expected, _| committed(path),
        );
        assert!(matches!(
            cancelled,
            NativeSaveResult::NotCommitted {
                disposition: "cancelled",
                phase: "dialog",
                ..
            }
        ));

        let failed = gate.run_save_job(
            token(1, 1, 3),
            "fail\n",
            || SavePathResolution::Selected {
                path: PathBuf::from("/tmp/fail.md"),
                expected_version: None,
            },
            |_, _, _| SaveCommitResult::Failed {
                phase: "rename",
                error_code: "rename-failed".to_string(),
            },
        );
        assert!(matches!(
            failed,
            NativeSaveResult::NotCommitted {
                disposition: "failed",
                phase: "rename",
                ..
            }
        ));

        let warned = gate.run_save_job(
            token(1, 1, 4),
            "warn\n",
            || SavePathResolution::Selected {
                path: PathBuf::from("/tmp/warn.md"),
                expected_version: None,
            },
            |path, _expected, _| SaveCommitResult::Committed {
                file_path: path.to_string_lossy().into_owned(),
                version: "sha256:warn".to_string(),
                warnings: vec![SaveWarning {
                    code: "asset-directory-registration-failed",
                    message: "scope failed".to_string(),
                }],
            },
        );
        assert!(matches!(
            warned,
            NativeSaveResult::Committed { warnings, .. } if warnings.len() == 1
        ));
        assert_eq!(gate.snapshot().highest_committed_sequence, 4);
    }

    #[test]
    fn conflict_keeps_the_commit_watermark_and_never_writes() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        let before = gate.snapshot();
        let observed_expected = Arc::new(Mutex::new(None::<String>));
        let observed = Arc::clone(&observed_expected);

        let conflicted = gate.run_save_job(
            token(1, 1, 1),
            "draft\n",
            || SavePathResolution::Selected {
                path: PathBuf::from("/tmp/conflicted.md"),
                expected_version: Some("sha256:baseline".to_string()),
            },
            move |path, expected, _| {
                *observed.lock().unwrap() = expected.map(str::to_string);
                SaveCommitResult::Conflict {
                    file_path: path.to_string_lossy().into_owned(),
                    reason: "target-changed",
                }
            },
        );

        assert_eq!(
            *observed_expected.lock().unwrap(),
            Some("sha256:baseline".to_string())
        );
        assert!(matches!(
            conflicted,
            NativeSaveResult::Conflict {
                reason: "target-changed",
                ..
            }
        ));
        // 冲突没有写入，因此提交水位线必须保持原样：否则后续成功保存会被误当作乱序而丢弃。
        assert_eq!(
            gate.snapshot().highest_committed_sequence,
            before.highest_committed_sequence
        );
        assert_eq!(gate.snapshot().highest_admitted_sequence, 1);
    }

    #[test]
    fn spawn_blocking_runs_the_native_helper_off_the_async_caller_thread() {
        let caller_thread = thread::current().id();
        let helper_thread = tauri::async_runtime::block_on(async {
            tauri::async_runtime::spawn_blocking(|| thread::current().id())
                .await
                .unwrap()
        });

        assert_ne!(helper_thread, caller_thread);
    }

    #[test]
    fn non_main_authorization_rejects_before_touching_the_gate() {
        let gate = SaveCommitGate::new(0);
        let _ = gate.attach_blocking();
        let before = gate.snapshot();

        assert!(matches!(
            reject_non_main_attach("settings"),
            Some(AttachSaveRuntimeResult::Rejected {
                reason: "non-main-webview"
            })
        ));
        assert!(matches!(
            reject_non_main_save("settings", 1),
            Some(NativeSaveResult::NotCommitted {
                error_code: Some(error),
                ..
            }) if error == "non-main-webview"
        ));
        assert!(reject_non_main_save("main", 1).is_none());
        assert_eq!(gate.snapshot(), before);
    }

    #[test]
    fn serde_contract_matches_the_typescript_adapter_payloads() {
        let attach = serde_json::to_value(AttachSaveRuntimeResult::Attached {
            epoch: 2,
            id: 7,
            sequence_seed: 0,
        })
        .unwrap();
        assert_eq!(
            attach,
            serde_json::json!({
                "status": "attached",
                "epoch": 2,
                "id": 7,
                "sequenceSeed": 0
            })
        );

        let committed = serde_json::to_value(NativeSaveResult::Committed {
            runtime_sequence: 4,
            file_path: "/chosen/post.md".to_string(),
            version: "sha256:committed".to_string(),
            warnings: vec![SaveWarning {
                code: "asset-directory-registration-failed",
                message: "scope failed".to_string(),
            }],
        })
        .unwrap();
        assert_eq!(committed["status"], "committed");
        assert_eq!(committed["runtimeSequence"], 4);
        assert_eq!(committed["filePath"], "/chosen/post.md");
        assert_eq!(committed["version"], "sha256:committed");

        let conflict = serde_json::to_value(NativeSaveResult::Conflict {
            runtime_sequence: 5,
            reason: "target-missing",
            file_path: "/chosen/gone.md".to_string(),
        })
        .unwrap();
        assert_eq!(conflict["status"], "conflict");
        assert_eq!(conflict["reason"], "target-missing");
        assert_eq!(conflict["filePath"], "/chosen/gone.md");

        let guarded: NativeSaveDestination = serde_json::from_value(serde_json::json!({
            "kind": "current-path",
            "path": "/notes/post.md",
            "expectedVersion": "sha256:baseline"
        }))
        .unwrap();
        assert_eq!(
            guarded,
            NativeSaveDestination::CurrentPath {
                path: "/notes/post.md".to_string(),
                expected_version: Some("sha256:baseline".to_string())
            }
        );

        // 老调用方不带期望版本时按「无基线保护」处理，不能因为缺字段而拒绝保存。
        let unguarded: NativeSaveDestination = serde_json::from_value(serde_json::json!({
            "kind": "current-path",
            "path": "/notes/post.md"
        }))
        .unwrap();
        assert_eq!(
            unguarded,
            NativeSaveDestination::CurrentPath {
                path: "/notes/post.md".to_string(),
                expected_version: None
            }
        );

        let destination: NativeSaveDestination = serde_json::from_value(serde_json::json!({
            "kind": "prompt",
            "suggestedPath": "/suggested/post.md"
        }))
        .unwrap();
        assert_eq!(
            destination,
            NativeSaveDestination::Prompt {
                suggested_path: Some("/suggested/post.md".to_string())
            }
        );
    }

    fn run_success(
        gate: &SaveCommitGate,
        ordering_token: NativeSaveOrderingToken,
        path: &str,
    ) -> NativeSaveResult {
        gate.run_save_job(
            ordering_token,
            "markdown\n",
            || SavePathResolution::Selected {
                path: PathBuf::from(path),
                expected_version: None,
            },
            |path, _expected, _| committed(path),
        )
    }

    fn committed(path: &Path) -> SaveCommitResult {
        SaveCommitResult::Committed {
            file_path: path.to_string_lossy().into_owned(),
            version: "sha256:committed".to_string(),
            warnings: vec![],
        }
    }

    fn token(epoch: u64, id: u64, runtime_sequence: u64) -> NativeSaveOrderingToken {
        NativeSaveOrderingToken {
            epoch,
            id,
            runtime_sequence,
        }
    }

    fn attached(epoch: u64, id: u64) -> AttachSaveRuntimeResult {
        AttachSaveRuntimeResult::Attached {
            epoch,
            id,
            sequence_seed: 0,
        }
    }
}
