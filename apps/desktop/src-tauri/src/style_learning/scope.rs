//! 当前允许风格学习的工作区范围。

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::Manager;

use crate::file_commands::path_utils::{
    canonicalize_existing_path, ensure_path_inside_root, normalize_workspace_root_path,
    path_to_string, workspace_root_paths_match,
};
use crate::file_commands::tree::canonical_workspace_directory;

/// 记录用户当前在文件树中打开的工作区根目录。学习只允许读取这个目录内的文件。
#[derive(Default)]
pub(crate) struct StyleLearningScope {
    workspace: Mutex<(u64, RootAuthorization)>,
}

#[derive(Default)]
pub(crate) struct StyleLearningScopes(Mutex<HashMap<String, Arc<StyleLearningScope>>>);

impl StyleLearningScopes {
    fn open_for(&self, label: &str) -> Result<Arc<StyleLearningScope>, String> {
        let mut scopes = self.0.lock().map_err(|error| error.to_string())?;
        Ok(scopes.entry(label.to_owned()).or_default().clone())
    }

    pub(crate) fn existing(&self, label: &str) -> Result<Arc<StyleLearningScope>, String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .get(label)
            .cloned()
            .ok_or_else(|| "当前没有打开的工作区，无法进行风格学习。".into())
    }

    pub(crate) fn release_window(&self, label: &str) {
        if let Ok(mut scopes) = self.0.lock() {
            scopes.remove(label);
        }
    }
}

pub(crate) fn owner_label(window: &tauri::WebviewWindow) -> Option<String> {
    if crate::platform_contract::is_editor_webview(window.label()) {
        Some(window.label().to_owned())
    } else if window.label() == crate::settings_window::SETTINGS_WINDOW_LABEL {
        crate::recent_editor_label(window.app_handle())
    } else {
        None
    }
}

#[derive(Default)]
enum RootAuthorization {
    #[default]
    Closed,
    Pending(PathBuf),
    Ready(PathBuf),
}

impl StyleLearningScope {
    fn workspace(&self) -> Result<MutexGuard<'_, (u64, RootAuthorization)>, String> {
        self.workspace
            .lock()
            .map_err(|_| "风格学习范围状态锁已损坏。".to_string())
    }

    pub(super) fn set_workspace(&self, session: u64, root: Option<&str>) -> Result<(), String> {
        let stale = || "The workspace authorization has changed".to_string();
        let normalized = root.map(normalize_workspace_root_path);
        {
            let mut current = self.workspace()?;
            if session < current.0 {
                return Err(stale());
            }
            if session > current.0 {
                // Revoke the old authorization before touching the candidate directory.
                *current = (
                    session,
                    normalized
                        .clone()
                        .map_or(RootAuthorization::Closed, RootAuthorization::Pending),
                );
            }
            match (&current.1, normalized.as_deref()) {
                (RootAuthorization::Closed, None) => return Ok(()),
                (RootAuthorization::Ready(path), Some(candidate)) if path == candidate => {
                    return Ok(())
                }
                (RootAuthorization::Pending(pending), Some(candidate)) if pending == candidate => {}
                _ => return Err(stale()),
            }
        }
        let root = root.ok_or_else(stale)?;
        let expected_pending = normalized.as_deref().ok_or_else(stale)?;
        let canonical = canonical_workspace_directory(root)?;
        let mut current = self.workspace()?;
        if current.0 != session {
            return Err(stale());
        }
        match &current.1 {
            RootAuthorization::Pending(pending) if pending == expected_pending => {
                current.1 = RootAuthorization::Ready(canonical)
            }
            RootAuthorization::Ready(path) if path == &canonical => {}
            _ => return Err(stale()),
        }
        Ok(())
    }

    /// 返回当前工作区根目录，并确认它与调用方期望的根目录一致。
    ///
    /// 学习轮次可能跨越一次工作区切换：旧轮次带着旧根目录的排除列表与画像继续运行时，
    /// 必须拒绝读取新工作区，避免把新目录的内容记到旧画像上或绕过新目录的排除列表。
    pub(crate) fn expect_root(&self, expected: &str) -> Result<PathBuf, String> {
        let root = self.root()?;
        if !workspace_root_paths_match(&root, expected) {
            return Err("工作区已切换，本轮风格学习已停止。".to_string());
        }
        Ok(root)
    }

    /// 返回当前工作区根目录；未打开任何工作区时拒绝一切学习读取。
    pub(crate) fn root(&self) -> Result<PathBuf, String> {
        match &self.workspace()?.1 {
            RootAuthorization::Ready(root) => Ok(root.clone()),
            _ => Err("当前没有打开的工作区，无法进行风格学习。".into()),
        }
    }
}

/// Only the editor's committed workspace may change the learning scope.
#[tauri::command]
pub(crate) fn set_workspace_style_scope(
    window: tauri::WebviewWindow,
    scopes: tauri::State<'_, StyleLearningScopes>,
    workspace_session: u64,
    generation: u64,
    root_path: Option<String>,
) -> Result<(), String> {
    if !crate::platform_contract::is_editor_webview(window.label()) {
        return Err("Only the editor window can commit the workspace learning scope".into());
    }
    let scope = crate::editor_windows::with_current_generation(&window, generation, || {
        scopes.open_for(window.label())
    })?;
    // A page reload can detach this scope during canonicalization. The new
    // generation owns a different instance and cannot inherit the old grant.
    scope.set_workspace(workspace_session, root_path.as_deref())
}

/// 当前风格学习范围（主窗口打开的工作区根目录）；独立设置窗口据此展示当前工作区的数据。
#[tauri::command]
pub(crate) fn get_style_learning_root(
    window: tauri::WebviewWindow,
    scopes: tauri::State<'_, StyleLearningScopes>,
) -> Option<String> {
    let label = owner_label(&window)?;
    scopes
        .existing(&label)
        .ok()?
        .root()
        .ok()
        .map(|root| path_to_string(&root))
}

/// 把工作区相对路径解析为规范化绝对路径，并确认它仍在工作区内。
///
/// `canonicalize` 会解析符号链接，因此指向工作区外部的链接会被拒绝。
pub(crate) fn resolve_in_scope(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    validate_relative_path(rel_path)?;
    let joined = root.join(rel_path);
    let canonical = canonicalize_existing_path(&path_to_string(&joined), "style sample")?;
    ensure_path_inside_root(root, &canonical)?;
    Ok(canonical)
}

/// 工作区相对路径只能由普通路径段组成，统一使用 `/` 分隔。
pub(crate) fn validate_relative_path(rel_path: &str) -> Result<(), String> {
    let invalid = rel_path.is_empty()
        || rel_path.starts_with('/')
        || rel_path.contains('\\')
        || rel_path.contains(':')
        || rel_path
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..");
    if invalid {
        Err(format!("非法的工作区相对路径：{rel_path}"))
    } else {
        Ok(())
    }
}
