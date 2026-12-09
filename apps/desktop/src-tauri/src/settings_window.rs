use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
use crate::window_chrome::{APP_MAIN_TRAFFIC_LIGHT_LEFT, APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET};

pub(crate) const SETTINGS_WINDOW_LABEL: &str = "settings";
pub(crate) const SETTINGS_WINDOW_SHOWN_EVENT: &str = "md-editor:settings-window-shown";
const SETTINGS_WINDOW_STARTS_VISIBLE: bool = false;
// 设置窗口必须等待前端主题应用完成后再显示，避免暴露 WebView 的白色首帧。
const _: () = assert!(!SETTINGS_WINDOW_STARTS_VISIBLE);
#[cfg(target_os = "macos")]
const SETTINGS_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION: f64 = 0.0;
#[cfg(target_os = "macos")]
const SETTINGS_TRAFFIC_LIGHT_VERTICAL_COMPENSATION: f64 = 0.0;
#[cfg(target_os = "macos")]
const SETTINGS_TRAFFIC_LIGHT_LEFT: f64 =
    APP_MAIN_TRAFFIC_LIGHT_LEFT + SETTINGS_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION;
#[cfg(target_os = "macos")]
const SETTINGS_TRAFFIC_LIGHT_VERTICAL_INSET: f64 =
    APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET + SETTINGS_TRAFFIC_LIGHT_VERTICAL_COMPENSATION;

#[tauri::command]
pub(crate) async fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    let resolved_theme =
        crate::settings::resolved_window_theme(&crate::settings::load_app_settings());

    // 设置必须是单例窗口：菜单、快捷键和主窗口按钮都可能同时触发打开动作。
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        match window.is_visible() {
            Ok(true) => {
                let _ = window.set_theme(resolved_theme);
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.unminimize();
                }
                let _ = window.show();
                let _ = window.set_focus();
                return Ok(());
            }
            Ok(false) => {
                // 热复用分支：先同步原生主题再通知前端拉取最新草稿并立刻 show，避免冷建延迟与暗色闪黑。
                let _ = window.set_theme(resolved_theme);
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.unminimize();
                }
                let _ = app.emit_to(SETTINGS_WINDOW_LABEL, SETTINGS_WINDOW_SHOWN_EVENT, ());
                let _ = window.show();
                let _ = window.set_focus();
                return Ok(());
            }
            Err(_) => {
                // 原窗口 handle 已失效或处于销毁中，清理并重新构建
                let _ = window.destroy();
            }
        }
    }

    let build_window = |app: &tauri::AppHandle| {
        #[allow(unused_mut)]
        let mut builder = WebviewWindowBuilder::new(
            app,
            SETTINGS_WINDOW_LABEL,
            WebviewUrl::App("index.html?window=settings".into()),
        )
        // 设置窗口是桌面偏好设置面板，不占用主编辑器布局，也不绑定主窗口文件菜单行为。
        .title("设置")
        .inner_size(840.0, 620.0)
        .min_inner_size(680.0, 460.0)
        .visible(SETTINGS_WINDOW_STARTS_VISIBLE)
        .theme(resolved_theme)
        .center()
        .resizable(true);

        if let Some(background) = crate::settings::initial_window_background(resolved_theme) {
            builder = builder.background_color(background);
        }

        #[cfg(target_os = "macos")]
        {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(
                    SETTINGS_TRAFFIC_LIGHT_LEFT,
                    SETTINGS_TRAFFIC_LIGHT_VERTICAL_INSET,
                ));
        }

        builder.build()
    };

    match build_window(&app) {
        Ok(_) => Ok(()),
        Err(error) => {
            // 如果因上一窗口异步销毁延迟导致重名报错，尝试销毁旧句柄并重试一次
            if let Some(existing) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
                let _ = existing.destroy();
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                })
                .await;
                build_window(&app).map_err(tauri_error_to_string)?;
                Ok(())
            } else {
                Err(tauri_error_to_string(error))
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn close_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    // 热复用模式：关闭或保存时仅隐藏设置窗口，保留已加载的 WebView 供下次瞬开；
    // 主窗口关闭销毁时会统一销毁仍存在的隐藏辅助窗口，确保进程干净退出。
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        let _ = window.hide();
    }

    Ok(())
}

fn tauri_error_to_string(error: tauri::Error) -> String {
    error.to_string()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn dynamic_settings_window_tracks_main_window_traffic_light_baseline() {
        let config: Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid tauri config");
        let main_window = config
            .pointer("/app/windows/0")
            .expect("main window config exists");

        assert_eq!(
            main_window
                .pointer("/trafficLightPosition/x")
                .and_then(Value::as_f64),
            Some(APP_MAIN_TRAFFIC_LIGHT_LEFT)
        );
        assert_eq!(
            main_window
                .pointer("/trafficLightPosition/y")
                .and_then(Value::as_f64),
            Some(APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET)
        );
        assert_eq!(
            SETTINGS_TRAFFIC_LIGHT_VERTICAL_INSET,
            APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET + SETTINGS_TRAFFIC_LIGHT_VERTICAL_COMPENSATION
        );
        assert_eq!(
            SETTINGS_TRAFFIC_LIGHT_LEFT,
            APP_MAIN_TRAFFIC_LIGHT_LEFT + SETTINGS_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION
        );
    }
}
