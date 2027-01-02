//! # Desktop File Commands Module
//!
//! 负责 Tauri 桌面端与文件系统相关的原生能力接口：
//! - 目录树扫描、过滤与工作区树构建 (`tree`)；
//! - 文件树变更操作：创建、重命名、移动、删除、路径复制与系统定位 (`mutations`)；
//! - 单文档打开、代际保存与临时原子落盘 (`document`)；
//! - 批量工作区文档改写与回滚 (`bulk_edit`)；
//! - 媒体资产粘贴保存、主题 CSS 读取与内联链接检验 (`assets`)；
//! - 右键上下文菜单展示与事件路由 (`context_menu`)；
//! - 路径与名称合法性安全校验 (`path_utils`)。

pub(crate) mod assets;
pub(crate) mod bulk_edit;
mod bulk_edit_directory;
mod bulk_edit_target;
pub(crate) mod context_menu;
pub(crate) mod document;
pub(crate) mod mutations;
pub(crate) mod path_utils;
pub(crate) mod save_target;
pub(crate) mod search;
pub(crate) mod tree;
pub(crate) mod types;
mod workspace_access;
mod write_coordination;

#[cfg(test)]
mod tests;

// Re-export all Tauri command entry points so lib.rs can use them unchanged
pub(crate) use assets::{
    allow_asset_path, inspect_linked_file, inspect_markdown_link_targets, inspect_resolved_path,
    pick_theme_css_file, read_theme_css_file, save_pasted_image,
};
pub(crate) use bulk_edit::{apply_workspace_text_edits, prepare_workspace_text_edit};
pub(crate) use context_menu::{route_file_tree_menu_action, show_file_tree_context_menu};
pub(crate) use document::{
    are_document_paths_equivalent, attach_save_runtime, export_html_to_pdf, open_markdown_document,
    open_markdown_document_at_path, read_workspace_markdown_file, save_markdown_document_ordered,
    write_exported_files,
};
pub(crate) use mutations::{
    check_path_exists, check_workspace_paths_exist, copy_file_tree_path, create_markdown_tree_item,
    delete_markdown_tree_item, move_markdown_tree_item, open_external_target,
    rename_markdown_tree_item, reveal_file_tree_item_in_finder,
};
// Command registration belongs to the desktop application.
pub(crate) use tree::{
    inspect_workspace_root_presence, open_markdown_folder, refresh_markdown_folder,
};
#[allow(unused_imports)]
pub(crate) use types::{
    CreateTreeItemKind, FileTreeContextMenuAction, FileTreeMutationResult, LinkedFileKind,
    LinkedFileTarget, MarkdownDocumentFile, MarkdownFileTreeNode, MarkdownFileTreeNodeKind,
    MarkdownFolder, PastedImageFile, ThemeCssFile, FILE_TREE_MENU_PREFIX,
};
#[allow(unused_imports)]
pub(crate) use write_coordination::{
    __cmd__set_document_protection, __tauri_command_name_set_document_protection,
    set_document_protection,
};
