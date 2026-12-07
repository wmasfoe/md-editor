//! # Workspace Bulk Markdown Edits
//!
//! 提供「一次 IPC 改写一批工作区 Markdown 文件」的原生能力，供移动/改名后的链接修复使用。
//!
//! 语义是**整批尽力写成、失败尽力回滚**（PRD §4.6 / §9.5）：
//! 1. 入口只做静态校验（canonicalize、工作区内、非目录、无重复路径），**不做**「全量预检后统一写」；
//! 2. 逐文件先读旧字节，再复用保存路径的 [`commit_markdown_save_with`]——它的
//!    `expected_version` 复验发生在 rename **紧前**，把 TOCTOU 窗口压到与普通保存一致；
//! 3. 任一文件失败即用旧字节尽力恢复已写文件，并如实上报哪些恢复了、哪些没恢复
//!    （没恢复的文件继续持有新内容，绝不谎报「全部回滚」）。
//!
//! 批量写不是跨文件原子操作：前端必须按返回的 `failure` / `rollback` 决定是否提交撤销记录。

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::save_runtime::SaveCommitResult;

use super::{
    document::commit_markdown_save_with,
    path_utils::{
        canonicalize_existing_path, ensure_path_inside_root, normalize_path_without_fs,
        path_to_string,
    },
};

/// 单个待写入文件：目标路径、期望的磁盘内容版本令牌与新的 Markdown 全文。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEdit {
    pub(crate) path: String,
    /// `None` 表示不校验基线（仅用于刻意覆盖的场景，链接修复一律携带令牌）。
    pub(crate) expected_version: Option<String>,
    pub(crate) markdown: String,
}

/// 成功写入的一个文件及其新的内容版本令牌（供撤销记录使用）。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppliedWorkspaceTextEdit {
    pub(crate) path: String,
    pub(crate) version: String,
}

/// 失败后回滚的结果：已恢复为旧字节的文件与未能恢复的文件。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditRollback {
    pub(crate) restored: Vec<String>,
    pub(crate) failed: Vec<String>,
}

/// 整批写入的失败信息（第一个失败的文件即整批的中止点）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditFailure {
    pub(crate) path: String,
    /// `read` / `conflict` / `temp-write` / `temp-sync` / `rename` 之一。
    pub(crate) phase: String,
    /// 具体原因（冲突原因或原生错误码）。
    pub(crate) code: String,
}

/// 批量写结果。
///
/// 成功时 `failure` 与 `rollback` 都是 `None`，`applied` 是全部写入的文件；
/// 失败时 `applied` **只包含回滚失败、仍持有新内容的文件**，其余文件已恢复为旧字节。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTextEditResult {
    pub(crate) applied: Vec<AppliedWorkspaceTextEdit>,
    pub(crate) failure: Option<WorkspaceTextEditFailure>,
    pub(crate) rollback: Option<WorkspaceTextEditRollback>,
}

/// 批量改写工作区内一批 Markdown 文件。
#[tauri::command]
pub(crate) async fn apply_workspace_text_edits(
    root_path: String,
    edits: Vec<WorkspaceTextEdit>,
) -> Result<WorkspaceTextEditResult, String> {
    // 与 `read_workspace_markdown_file` / 代际保存同一范式：读写磁盘都在阻塞线程池里跑，
    // 不占 Tauri 主线程。
    tauri::async_runtime::spawn_blocking(move || {
        apply_workspace_text_edits_blocking(&root_path, &edits)
    })
    .await
    .map_err(|error| format!("workspace edit join failed: {error}"))?
}

/// 批量写的同步实现：入口校验失败返回 `Err`，写入阶段的失败由结果结构体报告。
pub(crate) fn apply_workspace_text_edits_blocking(
    root_path: &str,
    edits: &[WorkspaceTextEdit],
) -> Result<WorkspaceTextEditResult, String> {
    let root = canonicalize_existing_path(root_path, "root folder")?;
    if !root.is_dir() {
        return Err(format!("{} is not a folder.", root.display()));
    }

    apply_workspace_text_edits_with(
        &root,
        edits,
        |path, expected_version, bytes| {
            commit_markdown_save_with(
                path,
                expected_version,
                bytes,
                |file| file.sync_all(),
                |temporary, target| fs::rename(temporary, target),
                |_| Ok(()),
            )
        },
        restore_previous_bytes,
    )
}

/// 入口校验 + 写入的可注入形式。
///
/// `commit` / `restore` 以闭包注入，测试可以复刻「sync 阶段被外部改写」与「回滚本身失败」
/// 这两种无法在真实文件系统上稳定构造的场景；生产实现的闭包见
/// [`apply_workspace_text_edits_blocking`]。
pub(super) fn apply_workspace_text_edits_with<Commit, Restore>(
    root: &Path,
    edits: &[WorkspaceTextEdit],
    commit: Commit,
    restore: Restore,
) -> Result<WorkspaceTextEditResult, String>
where
    Commit: FnMut(&Path, Option<&str>, &[u8]) -> SaveCommitResult,
    Restore: FnMut(&Path, &[u8]) -> Result<(), String>,
{
    let targets = resolve_targets(root, edits)?;
    Ok(apply_resolved_edits(edits, &targets, commit, restore))
}

/// 用旧字节覆盖回滚：复用同一条原子写与 rename，不做基线复验。
pub(super) fn restore_previous_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    match commit_markdown_save_with(
        path,
        None,
        bytes,
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    ) {
        SaveCommitResult::Committed { .. } => Ok(()),
        SaveCommitResult::Conflict { reason, .. } => Err(reason.to_string()),
        SaveCommitResult::Failed { phase, error_code } => Err(format!("{phase}:{error_code}")),
    }
}

/// 入口校验：每个目标都必须存在、位于工作区内、不是目录，且整批没有重复路径。
///
/// 先做**词法**工作区包含判断（不存在/被挪走的路径无法 canonicalize），再对真实路径复核，
/// 符号链接逃逸到工作区外一律拒绝。返回规范化后的写入目标。
fn resolve_targets(root: &Path, edits: &[WorkspaceTextEdit]) -> Result<Vec<PathBuf>, String> {
    let mut seen: HashSet<PathBuf> = HashSet::with_capacity(edits.len());
    let mut targets = Vec::with_capacity(edits.len());

    for edit in edits {
        let lexical = normalize_path_without_fs(Path::new(&edit.path));
        ensure_path_inside_root(root, &lexical)?;

        let target = canonicalize_existing_path(&edit.path, "workspace document")?;
        ensure_path_inside_root(root, &target)?;

        let metadata = fs::metadata(&target)
            .map_err(|error| format!("Failed to inspect {}: {error}", target.display()))?;
        if metadata.is_dir() {
            return Err(format!("{} is a folder.", target.display()));
        }
        if !seen.insert(target.clone()) {
            return Err(format!(
                "Duplicate workspace edit for {}.",
                target.display()
            ));
        }
        targets.push(target);
    }

    Ok(targets)
}

/// 逐文件写入并记录旧字节；任一失败即回滚已写文件。
fn apply_resolved_edits<Commit, Restore>(
    edits: &[WorkspaceTextEdit],
    targets: &[PathBuf],
    mut commit: Commit,
    mut restore: Restore,
) -> WorkspaceTextEditResult
where
    Commit: FnMut(&Path, Option<&str>, &[u8]) -> SaveCommitResult,
    Restore: FnMut(&Path, &[u8]) -> Result<(), String>,
{
    let mut applied: Vec<AppliedWorkspaceTextEdit> = Vec::with_capacity(edits.len());
    // 已写入文件的旧字节，按写入顺序保存（回滚按同样的顺序尽力恢复）。
    let mut written: Vec<(PathBuf, Vec<u8>)> = Vec::with_capacity(edits.len());
    let mut failure: Option<WorkspaceTextEditFailure> = None;

    for (index, edit) in edits.iter().enumerate() {
        let path = &targets[index];
        // 旧字节必须在写入前读：它既是回滚来源，也证明目标在本次写入前确实是一份文档。
        let previous = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) => {
                failure = Some(WorkspaceTextEditFailure {
                    path: path_to_string(path),
                    phase: "read".to_string(),
                    code: format!("read-failed:{error}"),
                });
                break;
            }
        };

        match commit(
            path,
            edit.expected_version.as_deref(),
            edit.markdown.as_bytes(),
        ) {
            SaveCommitResult::Committed { version, .. } => {
                applied.push(AppliedWorkspaceTextEdit {
                    path: path_to_string(path),
                    version,
                });
                written.push((path.clone(), previous));
            }
            SaveCommitResult::Conflict { reason, .. } => {
                failure = Some(WorkspaceTextEditFailure {
                    path: path_to_string(path),
                    phase: "conflict".to_string(),
                    code: reason.to_string(),
                });
                break;
            }
            SaveCommitResult::Failed { phase, error_code } => {
                failure = Some(WorkspaceTextEditFailure {
                    path: path_to_string(path),
                    phase: phase.to_string(),
                    code: error_code,
                });
                break;
            }
        }
    }

    if failure.is_none() {
        return WorkspaceTextEditResult {
            applied,
            failure: None,
            rollback: None,
        };
    }

    let mut restored: Vec<String> = Vec::new();
    let mut unrecovered: Vec<String> = Vec::new();
    for (path, previous) in written {
        match restore(&path, &previous) {
            Ok(()) => restored.push(path_to_string(&path)),
            Err(error) => {
                // 不覆盖未回滚的文件：保留它现在的新内容，只如实上报。
                eprintln!("Failed to roll back {}: {error}", path_to_string(&path));
                unrecovered.push(path_to_string(&path));
            }
        }
    }

    let still_new: Vec<AppliedWorkspaceTextEdit> = applied
        .into_iter()
        .filter(|entry| unrecovered.contains(&entry.path))
        .collect();

    WorkspaceTextEditResult {
        applied: still_new,
        failure,
        rollback: Some(WorkspaceTextEditRollback {
            restored,
            failed: unrecovered,
        }),
    }
}
