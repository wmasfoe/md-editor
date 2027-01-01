//! # File Tree Context Menu
//!
//! 负责构建文件树右键原生上下文弹出菜单并分发选中事件。

use tauri::{
    menu::{Menu, MenuItemBuilder, PredefinedMenuItem},
    Emitter, EventTarget, WebviewWindow,
};

use super::types::{FileTreeContextMenuAction, FILE_TREE_MENU_PREFIX};

const OWNED_POPUP_PREFIX: &str = "md-editor:file-tree-owner:";

pub(crate) fn route_file_tree_menu_action(app: &tauri::AppHandle, native_id: &str) -> bool {
    let Some(encoded) = native_id.strip_prefix(OWNED_POPUP_PREFIX) else {
        return false;
    };
    if let Some((label, action)) = encoded.split_once(':') {
        if crate::platform_contract::is_editor_webview(label)
            && action.starts_with(FILE_TREE_MENU_PREFIX)
        {
            let _ = app.emit_to(
                EventTarget::webview_window(label),
                crate::app_menu::MENU_ACTION_EVENT,
                action,
            );
        }
    }
    true
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileTreeMenuRequest {
    x: f64,
    y: f64,
    menu_instance: String,
    has_node: bool,
    can_create: bool,
    can_rename: bool,
    can_delete: bool,
    rename_label: Option<String>,
    style_learning: Option<String>,
}

/// 在指定视口坐标弹出文件树右键快捷操作菜单。
#[tauri::command]
pub(crate) fn show_file_tree_context_menu(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request: FileTreeMenuRequest,
) -> Result<(), String> {
    if !crate::platform_contract::is_editor_webview(window.label()) {
        return Err("Only editor windows have a file tree.".into());
    }
    let FileTreeMenuRequest {
        x,
        y,
        menu_instance,
        has_node,
        can_create,
        can_rename,
        can_delete,
        rename_label,
        style_learning,
    } = request;
    let item = |action, label, enabled| {
        file_tree_context_menu_item(&app, window.label(), &menu_instance, action, label, enabled)
    };
    let new_markdown = item(
        FileTreeContextMenuAction::NewMarkdown,
        "新建文件",
        can_create,
    )?;
    let new_mdx = item(
        FileTreeContextMenuAction::NewMdx,
        "新建 MDX 文件",
        can_create,
    )?;
    let new_folder = item(
        FileTreeContextMenuAction::NewFolder,
        "新建文件夹",
        can_create,
    )?;
    let copy_relative_path = item(
        FileTreeContextMenuAction::CopyRelativePath,
        "复制路径",
        has_node,
    )?;
    let copy_absolute_path = item(
        FileTreeContextMenuAction::CopyAbsolutePath,
        "复制绝对路径",
        has_node,
    )?;
    let reveal_in_finder = item(
        FileTreeContextMenuAction::RevealInFinder,
        "在 Finder 中显示",
        has_node,
    )?;
    let rename = item(
        FileTreeContextMenuAction::Rename,
        rename_label.as_deref().unwrap_or("重命名"),
        can_rename,
    )?;
    let delete = item(FileTreeContextMenuAction::Delete, "删除", can_delete)?;
    let separator_one = PredefinedMenuItem::separator(&app).map_err(tauri_error_to_string)?;
    let separator_two = PredefinedMenuItem::separator(&app).map_err(tauri_error_to_string)?;
    let separator_three = PredefinedMenuItem::separator(&app).map_err(tauri_error_to_string)?;

    let menu = Menu::with_items(
        &app,
        &[
            &new_markdown,
            &new_mdx,
            &new_folder,
            &separator_one,
            &copy_relative_path,
            &copy_absolute_path,
            &reveal_in_finder,
            &separator_two,
            &rename,
            &delete,
        ],
    )
    .map_err(tauri_error_to_string)?;

    let style_item = match (has_node, style_learning.as_deref()) {
        (true, Some("exclude")) => {
            Some((FileTreeContextMenuAction::StyleExclude, "不参与风格学习"))
        }
        (true, Some("restore")) => {
            Some((FileTreeContextMenuAction::StyleRestore, "恢复参与风格学习"))
        }
        _ => None,
    };
    if let Some((action, label)) = style_item {
        let item = item(action, label, true)?;
        menu.append(&separator_three)
            .map_err(tauri_error_to_string)?;
        menu.append(&item).map_err(tauri_error_to_string)?;
    }

    window
        .popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
        .map_err(|error| format!("Failed to open file tree context menu: {error}"))
}

pub(crate) fn enabled_menu_item(
    app: &tauri::AppHandle,
    id: &str,
    label: &str,
    enabled: bool,
) -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
    MenuItemBuilder::with_id(id, label)
        .enabled(enabled)
        .build(app)
}

fn file_tree_context_menu_item(
    app: &tauri::AppHandle,
    window_label: &str,
    menu_instance: &str,
    action: FileTreeContextMenuAction,
    label: &str,
    enabled: bool,
) -> Result<tauri::menu::MenuItem<tauri::Wry>, String> {
    enabled_menu_item(
        app,
        &format!(
            "{OWNED_POPUP_PREFIX}{window_label}:{}",
            file_tree_menu_item_id(menu_instance, action)
        ),
        label,
        enabled,
    )
    .map_err(tauri_error_to_string)
}

fn file_tree_menu_item_id(menu_instance: &str, action: FileTreeContextMenuAction) -> String {
    format!("{FILE_TREE_MENU_PREFIX}{menu_instance}:{}", action.as_str())
}

pub(crate) fn tauri_error_to_string(error: tauri::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::{file_tree_menu_item_id, FileTreeContextMenuAction, FileTreeMenuRequest};
    use serde_json::Value;

    #[test]
    fn accepts_the_frontend_request_and_emits_its_instance_scoped_action() {
        // The TS IPC test checks the same fixture against invoke and the menu listener.
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/file-tree-native-menu.json"
        ))
        .unwrap();
        let request: FileTreeMenuRequest =
            serde_json::from_value(fixture["arguments"]["request"].clone()).unwrap();

        assert_eq!((request.x, request.y), (18.5, 41.0));
        assert!(request.has_node && request.can_create && request.can_rename);
        assert!(!request.can_delete);
        assert_eq!(request.rename_label.as_deref(), Some("Rename in tree"));
        assert_eq!(request.style_learning.as_deref(), Some("restore"));
        assert_eq!(
            file_tree_menu_item_id(&request.menu_instance, FileTreeContextMenuAction::Rename),
            fixture["renameEvent"].as_str().unwrap(),
        );
    }
}
