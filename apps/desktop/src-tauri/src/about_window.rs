use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::app_menu::{about_menu_title, detect_menu_locale};
#[cfg(target_os = "macos")]
use crate::window_chrome::{
    APP_MAIN_TRAFFIC_LIGHT_LEFT, AUXILIARY_WINDOW_TRAFFIC_LIGHT_VERTICAL_INSET,
};

pub(crate) const ABOUT_WINDOW_LABEL: &str = "about";
const ABOUT_WINDOW_STARTS_VISIBLE: bool = false;
// 关于窗口与设置窗口一样，必须等待前端主题应用完成后再显示，避免暴露 WebView 的白色首帧。
const _: () = assert!(!ABOUT_WINDOW_STARTS_VISIBLE);
// 关于窗口内容固定、无需拉伸；尺寸按内容一次定死，避免出现可拖拽却无信息增量的空白。
const ABOUT_WINDOW_WIDTH: f64 = 460.0;
const ABOUT_WINDOW_HEIGHT: f64 = 560.0;
#[cfg(target_os = "macos")]
const ABOUT_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION: f64 = 0.0;
#[cfg(target_os = "macos")]
const ABOUT_TRAFFIC_LIGHT_VERTICAL_COMPENSATION: f64 = 0.0;
#[cfg(target_os = "macos")]
const ABOUT_TRAFFIC_LIGHT_LEFT: f64 =
    APP_MAIN_TRAFFIC_LIGHT_LEFT + ABOUT_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION;
#[cfg(target_os = "macos")]
// 关于窗口沿用 44px 自绘顶栏，交通灯垂直基线保持 18px，避免被主编辑窗口 40px 基线影响。
const ABOUT_TRAFFIC_LIGHT_VERTICAL_INSET: f64 =
    AUXILIARY_WINDOW_TRAFFIC_LIGHT_VERTICAL_INSET + ABOUT_TRAFFIC_LIGHT_VERTICAL_COMPENSATION;

/// 打开（或聚焦）单例关于窗口。
/// 菜单项、命令面板与设置入口都走这一个入口，避免出现第二个「关于」窗口。
#[tauri::command]
pub(crate) async fn open_about_window(app: tauri::AppHandle) -> Result<(), String> {
    let resolved_theme =
        crate::settings::resolved_window_theme(&crate::settings::load_app_settings());

    if let Some(window) = app.get_webview_window(ABOUT_WINDOW_LABEL) {
        let _ = window.set_theme(resolved_theme);
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    let build_window = |app: &tauri::AppHandle| {
        #[allow(unused_mut)]
        let mut builder = WebviewWindowBuilder::new(
            app,
            ABOUT_WINDOW_LABEL,
            WebviewUrl::App("index.html?window=about".into()),
        )
        .title(about_menu_title(detect_menu_locale()))
        .inner_size(ABOUT_WINDOW_WIDTH, ABOUT_WINDOW_HEIGHT)
        .visible(ABOUT_WINDOW_STARTS_VISIBLE)
        .theme(resolved_theme)
        .center()
        .resizable(false)
        .maximizable(false)
        .minimizable(false);

        if let Some(background) = crate::settings::initial_window_background(resolved_theme) {
            builder = builder.background_color(background);
        }

        #[cfg(target_os = "macos")]
        {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(
                    ABOUT_TRAFFIC_LIGHT_LEFT,
                    ABOUT_TRAFFIC_LIGHT_VERTICAL_INSET,
                ));
        }

        builder.build()
    };

    match build_window(&app) {
        Ok(_) => {
            schedule_reveal_fallback(app);
            Ok(())
        }
        Err(error) => {
            // 上一窗口异步销毁尚未完成时会出现重名报错，销毁旧句柄后重试一次。
            if let Some(existing) = app.get_webview_window(ABOUT_WINDOW_LABEL) {
                let _ = existing.destroy();
                // 等待放在阻塞线程池，不占用 async runtime 的 worker。
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                })
                .await;
                build_window(&app).map_err(tauri_error_to_string)?;
                schedule_reveal_fallback(app);
                Ok(())
            } else {
                Err(tauri_error_to_string(error))
            }
        }
    }
}

/// 前端负责「主题就绪后再显示」。若前端异常未能 reveal，这里兜底显示，
/// 否则菜单「关于」会永久没有反应且没有任何错误提示。
fn schedule_reveal_fallback(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let _ = tauri::async_runtime::spawn_blocking(|| {
            std::thread::sleep(std::time::Duration::from_secs(3));
        })
        .await;

        if let Some(window) = app.get_webview_window(ABOUT_WINDOW_LABEL) {
            if !window.is_visible().unwrap_or(true) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    });
}

fn tauri_error_to_string(error: tauri::Error) -> String {
    error.to_string()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::window_chrome::APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET;
    use serde_json::Value;

    #[test]
    fn about_window_keeps_independent_44px_traffic_light_baseline() {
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
        assert_eq!(APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET, 22.0);
        assert_eq!(AUXILIARY_WINDOW_TRAFFIC_LIGHT_VERTICAL_INSET, 18.0);
        assert_eq!(
            ABOUT_TRAFFIC_LIGHT_VERTICAL_INSET,
            AUXILIARY_WINDOW_TRAFFIC_LIGHT_VERTICAL_INSET
                + ABOUT_TRAFFIC_LIGHT_VERTICAL_COMPENSATION
        );
        assert_ne!(
            ABOUT_TRAFFIC_LIGHT_VERTICAL_INSET,
            APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET
        );
        assert_eq!(
            ABOUT_TRAFFIC_LIGHT_LEFT,
            APP_MAIN_TRAFFIC_LIGHT_LEFT + ABOUT_TRAFFIC_LIGHT_HORIZONTAL_COMPENSATION
        );
    }
}
