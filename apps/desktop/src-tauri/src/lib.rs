use tauri::{Emitter, Manager};

mod about_window;
mod app_exit;
mod app_menu;
mod app_updater;
mod dictation;
mod document_sync;
mod document_watcher;
mod editor_windows;
mod file_commands;
mod file_identity;
mod file_lock;
mod file_open;
mod folder_watcher;
mod haptics;
mod history_diff;
mod local_ai_completion;
mod local_ai_model;
mod local_ai_runtime;
mod local_ai_runtime_pack;
mod mcp_bridge;
mod platform_contract;
mod plugin_storage;
mod process_utils;
#[cfg(target_os = "macos")]
mod quicklook;
mod recent_files;
mod recovery;
mod save_runtime;
mod session;
mod session_storage;
mod settings;
mod settings_window;
mod style_learning;
mod system_info;
mod text_substitutions;
mod update_prompt;
mod watcher_registry;
mod webview_snapshot;
#[cfg(target_os = "macos")]
mod window_chrome;

use about_window::open_about_window;
#[cfg(target_os = "macos")]
use app_menu::build_app_menu;
use app_menu::{
    reapply_app_menu, save_app_settings_and_update_menu, set_mode_menu_checked,
    update_recent_files_menu, ModeMenuState,
};
use app_menu::{MENU_ACTION_EVENT, SELECT_ALL_MENU_EVENT, SELECT_ALL_MENU_ITEM};
use document_sync::read_markdown_document_version;
use document_watcher::{unwatch_markdown_document, watch_markdown_document, DocumentWatcherState};
use file_commands::search::read_workspace_search_file;
use file_commands::{
    allow_asset_path, apply_workspace_text_edits, are_document_paths_equivalent,
    attach_save_runtime, check_path_exists, check_workspace_paths_exist, copy_file_tree_path,
    create_markdown_tree_item, delete_markdown_tree_item, export_html_to_pdf, inspect_linked_file,
    inspect_markdown_link_targets, inspect_resolved_path, inspect_workspace_root_presence,
    move_markdown_tree_item, open_external_target, open_markdown_document,
    open_markdown_document_at_path, open_markdown_folder, pick_theme_css_file,
    prepare_workspace_text_edit, read_theme_css_file, read_workspace_markdown_file,
    refresh_markdown_folder, rename_markdown_tree_item, reveal_file_tree_item_in_finder,
    save_markdown_document_ordered, save_pasted_image, show_file_tree_context_menu,
    write_exported_files,
};
use folder_watcher::{unwatch_folder, watch_folder, FolderWatcherState};
use local_ai_completion::{cancel_local_ai_request, request_local_ai_continuation};
use local_ai_model::{
    cancel_local_ai_model_download, check_local_ai_model_updates, delete_local_ai_model,
    download_local_ai_model, get_all_local_ai_models_status, get_local_ai_model_status,
};
use local_ai_runtime_pack::{
    cancel_local_ai_runtime_download, check_local_ai_runtime_update, delete_local_ai_runtime,
    download_local_ai_runtime, get_local_ai_runtime_status, LocalAiRuntimePackState,
};
use mcp_bridge::{mcp_bridge_respond, mcp_bridge_status, McpBridgeState};
use plugin_storage::{
    external_plugins_safe_start, load_external_plugins, remove_external_plugin,
    save_external_plugin,
};
use recent_files::{load_recent_files, save_recent_files};
use save_runtime::WindowSaveRuntimes;
use session::{
    compare_and_swap_history_index, delete_history_snapshot, load_history_index_versioned,
    load_history_snapshot, save_history_snapshot,
};
use settings::{command_palette_pins, load_app_settings};
use settings_window::{close_settings_window, open_settings_window};
use style_learning::{
    clear_style_learning_document, get_style_learning_root, load_style_learning_document,
    read_style_learning_sample, save_style_learning_document, scan_style_learning_samples,
    set_workspace_style_scope, StyleLearningScopes,
};
use system_info::get_system_specs;
use update_prompt::{load_update_prompt_state, save_update_prompt_state};

#[tauri::command]
fn sync_window_theme(app: tauri::AppHandle, mode: String) -> Result<(), String> {
    let theme = settings::window_theme_from_mode(&mode);
    for window in app.webview_windows().into_values() {
        let _ = window.set_theme(theme);
    }
    Ok(())
}

pub fn run() {
    // 在 WKWebView 启动前关闭本进程的 AppKit 智能引号 / 破折号替换。
    text_substitutions::disable_automatic_text_substitutions();

    // Rust 只保留桌面能力边界：菜单、弹窗、文件访问授权和持久化；Markdown 编辑语义在 TS 层。
    // 在 macOS 上使用原生应用菜单（显示在屏幕顶部系统栏）；Windows / Linux 不挂载原生窗口菜单栏，
    // 保持极简一体化现代化窗口布局，操作均由命令面板、快捷键与编辑器内控件承接。
    // Register single-instance forwarding before other plugins attach.
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if !file_open::enqueue_args(
                app,
                argv.into_iter().skip(1).map(Into::into),
                std::path::Path::new(&cwd),
            ) {
                file_open::activate(app);
            }
        }));

    #[cfg(target_os = "macos")]
    let builder = builder.menu(build_app_menu);

    let builder = builder.on_menu_event(|app, event| {
        let action = event.id().as_ref();
        let focused = app
            .webview_windows()
            .into_values()
            .find(|window| window.is_focused().unwrap_or(false));
        if action == SELECT_ALL_MENU_ITEM {
            if let Some(window) = focused {
                let _ = app.emit_to(
                    tauri::EventTarget::webview_window(window.label()),
                    SELECT_ALL_MENU_EVENT,
                    (),
                );
            }
            return;
        }
        if action == "md-editor:quit" {
            app_exit::request_quit(app);
            return;
        }
        if action == "md-editor:close-window" {
            if let Some(window) = focused {
                if let Err(error) = window.close() {
                    file_open::report_error(app, &error.to_string());
                }
            }
            return;
        }
        // 「关于」与「设置」由 Rust 直接开窗/唤醒，省掉广播给主窗再回传 Rust 的一跳 IPC。
        if action == "md-editor:about" {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = open_about_window(handle).await {
                    eprintln!("Failed to open about window: {error}");
                }
            });
            return;
        }
        if action == "md-editor:settings" {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = open_settings_window(handle).await {
                    eprintln!("Failed to open settings window: {error}");
                }
            });
            return;
        }
        if file_commands::route_file_tree_menu_action(app, action) {
            return;
        }
        if !action.starts_with("md-editor:") {
            return;
        }
        if action == "md-editor:new-window" {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = editor_windows::create_independent_from_app(&app).await {
                    file_open::report_error(&app, &error);
                }
            });
            return;
        }
        if let Some(window) = focused
            .as_ref()
            .filter(|window| platform_contract::is_editor_webview(window.label()))
        {
            if let Err(error) = app.emit_to(
                tauri::EventTarget::webview_window(window.label()),
                MENU_ACTION_EVENT,
                action,
            ) {
                file_open::report_error(app, &error.to_string());
            }
        } else if focused.is_none() && action == "md-editor:new" {
            file_open::activate(app);
        }
    });

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(WindowSaveRuntimes::default())
        .manage(app_exit::AppExit::default())
        .manage(app_updater::AppUpdater::default())
        .manage(editor_windows::EditorWindows::default())
        .manage(dictation::create_state())
        .manage(file_open::SystemOpenQueue::default())
        .manage(FolderWatcherState::default())
        .manage(DocumentWatcherState::default())
        .manage(StyleLearningScopes::default())
        .manage(local_ai_runtime::LocalAiRuntimeState::default())
        .manage(LocalAiRuntimePackState::default())
        // 本地 MCP 桥：仅当用户在设置中显式开启时由前端启动（Rust 不持久化开关）。
        .manage(McpBridgeState::default())
        // D-2：View 菜单勾选态镜像状态（app_menu::set_mode_menu_checked 写入，build_app_menu 读取）
        .manage(ModeMenuState::default())
        .setup(|_app| {
            editor_windows::register_main(_app.handle()).map_err(std::io::Error::other)?;
            if let Ok(cwd) = std::env::current_dir() {
                file_open::enqueue_args(_app.handle(), std::env::args_os().skip(1), &cwd);
            }
            let settings = settings::load_app_settings();
            mcp_bridge::sync_bridge_setting(_app.handle(), &settings);
            let initial_theme = settings::resolved_window_theme(&settings);
            if let Some(main_window) = _app.get_webview_window(platform_contract::MAIN_WINDOW_LABEL)
            {
                let _ = main_window.set_theme(initial_theme);
            }

            #[cfg(target_os = "macos")]
            window_chrome::install_initial_main_window_traffic_light_refresh(_app.handle());

            #[cfg(target_os = "macos")]
            quicklook::register_quicklook_extension_if_needed();

            file_open::start(_app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started
                && platform_contract::is_editor_webview(webview.label())
            {
                let app = webview.app_handle();
                app_exit::window_changed(app, webview.label());
                mcp_bridge::abandon_window_requests(app, webview.label());
            }
            editor_windows::on_page_load(webview, payload);
        })
        .on_window_event(|window, event| {
            editor_windows::on_window_event(window, event);
            if matches!(
                event,
                tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Destroyed
            ) {
                mcp_bridge::abandon_window_requests(window.app_handle(), window.label());
            }
            // 原生听写仅在 macOS 采集：失焦或销毁时立即取消，禁止后台继续采集。
            // 非 macOS 没有可运行的会话，避免每次窗口事件都白做一次 spawn_blocking。
            #[cfg(target_os = "macos")]
            {
                if matches!(
                    event,
                    tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Destroyed
                ) {
                    if let Some(state) =
                        window.app_handle().try_state::<dictation::DictationState>()
                    {
                        dictation::cancel_for_window(&state, window.label().to_owned());
                    }
                }
            }

            if platform_contract::is_editor_webview(window.label())
                && matches!(event, tauri::WindowEvent::Destroyed)
            {
                let app = window.app_handle();
                app_exit::window_changed(app, window.label());
                app.state::<app_updater::AppUpdater>()
                    .release_window(window.label());
                let _ = app.emit("md-editor:editor-window-closed", ());

                session_storage::window_leases().close_window(window.label());
                app.state::<WindowSaveRuntimes>()
                    .release_window(window.label());
                app.state::<ModeMenuState>().release_window(window.label());
                app.state::<StyleLearningScopes>()
                    .release_window(window.label());
                document_watcher::cleanup_window(app, window.label());
                folder_watcher::cleanup_window(app, window.label());
                #[cfg(not(target_os = "macos"))]
                if !app.webview_windows().into_values().any(|candidate| {
                    candidate.label() != window.label()
                        && (platform_contract::is_editor_webview(candidate.label())
                            || candidate.is_visible().unwrap_or(false))
                }) {
                    for label in [
                        settings_window::SETTINGS_WINDOW_LABEL,
                        about_window::ABOUT_WINDOW_LABEL,
                    ] {
                        if let Some(auxiliary) = app.get_webview_window(label) {
                            let _ = auxiliary.destroy();
                        }
                    }
                }
            }

            #[cfg(target_os = "macos")]
            {
                window_chrome::refresh_main_window_traffic_lights_after_layout_event(window, event);
                if matches!(event, tauri::WindowEvent::Focused(true)) {
                    let app = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = reapply_app_menu(app) {
                            eprintln!("Failed to refresh the active window menu: {error}");
                        }
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            history_diff::diff_history_lines,
            read_markdown_document_version,
            watch_markdown_document,
            unwatch_markdown_document,
            open_markdown_document,
            open_markdown_document_at_path,
            are_document_paths_equivalent,
            read_workspace_markdown_file,
            read_workspace_search_file,
            file_open::pick_editor_open_path,
            editor_windows::editor_window_ready,
            editor_windows::editor_window_update,
            editor_windows::editor_window_take_open,
            editor_windows::editor_window_reserve_document,
            editor_windows::editor_window_begin_apply,
            editor_windows::editor_window_verify_navigation_target,
            editor_windows::editor_window_complete_open,
            editor_windows::editor_window_open,
            editor_windows::editor_window_new,
            app_updater::check_app_update,
            app_updater::download_app_update,
            app_updater::install_app_update,
            app_updater::read_app_update_status,
            app_updater::is_app_update_owner,
            app_updater::send_app_update_command,
            app_exit::reply_app_exit,
            app_exit::wait_for_editor_start,
            app_exit::request_app_quit,
            app_exit::prepare_app_update,
            app_exit::finish_app_update,
            request_editor_window_close,
            destroy_editor_window,
            open_markdown_folder,
            refresh_markdown_folder,
            inspect_workspace_root_presence,
            allow_asset_path,
            watch_folder,
            unwatch_folder,
            scan_style_learning_samples,
            read_style_learning_sample,
            load_style_learning_document,
            save_style_learning_document,
            clear_style_learning_document,
            get_style_learning_root,
            set_workspace_style_scope,
            create_markdown_tree_item,
            rename_markdown_tree_item,
            move_markdown_tree_item,
            delete_markdown_tree_item,
            attach_save_runtime,
            save_markdown_document_ordered,
            file_commands::set_document_protection,
            save_pasted_image,
            inspect_markdown_link_targets,
            check_path_exists,
            check_workspace_paths_exist,
            prepare_workspace_text_edit,
            apply_workspace_text_edits,
            save_recent_files,
            update_recent_files_menu,
            reapply_app_menu,
            set_mode_menu_checked,
            pick_theme_css_file,
            read_theme_css_file,
            show_file_tree_context_menu,
            copy_file_tree_path,
            reveal_file_tree_item_in_finder,
            load_recent_files,
            load_app_settings,
            command_palette_pins,
            external_plugins_safe_start,
            load_external_plugins,
            save_external_plugin,
            remove_external_plugin,
            load_update_prompt_state,
            save_update_prompt_state,
            get_system_specs,
            get_local_ai_model_status,
            get_all_local_ai_models_status,
            check_local_ai_model_updates,
            download_local_ai_model,
            cancel_local_ai_model_download,
            delete_local_ai_model,
            get_local_ai_runtime_status,
            check_local_ai_runtime_update,
            download_local_ai_runtime,
            cancel_local_ai_runtime_download,
            delete_local_ai_runtime,
            cancel_local_ai_request,
            request_local_ai_continuation,
            open_settings_window,
            open_about_window,
            close_settings_window,
            sync_window_theme,
            save_app_settings_and_update_menu,
            inspect_linked_file,
            inspect_resolved_path,
            open_external_target,
            write_exported_files,
            export_html_to_pdf,
            mcp_bridge_status,
            mcp_bridge_respond,
            recovery::checkpoint_recovery_draft,
            recovery::list_recovery_drafts,
            recovery::retire_recovery_draft,
            recovery::verify_recovery_draft,
            recovery::release_recovery_draft,
            load_history_index_versioned,
            compare_and_swap_history_index,
            load_history_snapshot,
            save_history_snapshot,
            delete_history_snapshot,
            dictation::dictation_prepare,
            dictation::dictation_start,
            dictation::dictation_stop,
            dictation::dictation_download_resources,
            dictation::dictation_cancel_resource_download,
            dictation::dictation_open_system_settings,
            haptics::trigger_haptic_feedback,
            webview_snapshot::capture_self_webview_snapshot,
            webview_snapshot::ai_beam_dev_trace
        ])
        .build(tauri::generate_context!())
        .expect("error while building Inkpoint");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => file_open::enqueue_urls(app_handle, urls),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => file_open::activate(app_handle),
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            let exit = app_handle.state::<app_exit::AppExit>();
            if exit.admitted() {
                return;
            }
            if exit.active() || code.is_some() || !app_handle.webview_windows().is_empty() {
                api.prevent_exit();
                app_exit::request_quit(app_handle);
            } else {
                // On macOS the Dock can reopen an editor after the last window closes.
                #[cfg(target_os = "macos")]
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => {
            dictation::shutdown_for_app(app_handle);
            app_handle.state::<McpBridgeState>().stop();
            if let Some(runtime_state) =
                app_handle.try_state::<local_ai_runtime::LocalAiRuntimeState>()
            {
                local_ai_runtime::terminate_all_runtimes(&runtime_state);
            }
        }
        _ => {}
    });
}

fn recent_editor_label(app: &tauri::AppHandle) -> Option<String> {
    editor_windows::most_recent_editor(app).map(|window| window.label().to_owned())
}

#[tauri::command]
fn request_editor_window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    if !platform_contract::is_editor_webview(window.label()) {
        return Err("This command applies to editor windows.".into());
    }
    window.close().map_err(|error| error.to_string())
}

#[tauri::command]
fn destroy_editor_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if !platform_contract::is_editor_webview(window.label())
        || window.state::<app_exit::AppExit>().active()
    {
        return Err("This editor window cannot close during application exit preparation.".into());
    }
    window.destroy().map_err(|error| error.to_string())
}
