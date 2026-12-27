use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
use crate::window_chrome::{APP_MAIN_TRAFFIC_LIGHT_LEFT, APP_MAIN_TRAFFIC_LIGHT_VERTICAL_INSET};

pub(crate) const SETTINGS_WINDOW_LABEL: &str = "settings";
pub(crate) const SETTINGS_WINDOW_SHOWN_EVENT: &str = "md-editor:settings-window-shown";
const SETTINGS_WINDOW_STARTS_VISIBLE: bool = false;
// 设置窗口必须等待前端主题应用完成后再显示，避免暴露 WebView 的白色首帧。
const _: () = assert!(!SETTINGS_WINDOW_STARTS_VISIBLE);
// 热复用兜底延迟：窗口 WebView 常驻内存，前端的正常时序只有「一次 IPC 读盘 + 应用主题 CSS
// + 两帧合成提交」，400ms 足以覆盖；超过该时间仍不可见说明前端异常或未接管，必须由原生兜底显示，
// 否则热复用路径会出现「前端没 reveal → 窗口永不出现」。
pub(crate) const SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS: u64 = 400;
// 冷建兜底延迟：首次启动 WebView 需要加载设置与主题 CSS，给前端充足时间水合；
// 若前端仍未完成 reveal（极端异常或页面脚本失败），原生侧在 1.5s 后兜底显示，避免窗口永久隐藏。
pub(crate) const COLD_REVEAL_FALLBACK_MS: u64 = 1_500;
const _: () = assert!(COLD_REVEAL_FALLBACK_MS >= 1_000 && COLD_REVEAL_FALLBACK_MS <= 2_000);
const _: () = assert!(COLD_REVEAL_FALLBACK_MS > SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS);
// 每次「请求前端水合后 reveal」都推进一次；关闭窗口同样推进，用于作废在途的兜底任务。
static SETTINGS_WINDOW_REVEAL_GENERATION: AtomicU64 = AtomicU64::new(0);
static SETTINGS_WEBVIEW_GENERATION: AtomicU64 = AtomicU64::new(0);

fn settings_webview_initialization_script() -> String {
    // A new document in the same WebView receives the same immutable generation.
    let generation = SETTINGS_WEBVIEW_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    format!(
        "Object.defineProperty(window, '__INKPOINT_SETTINGS_WINDOW_GENERATION__', {{ value: {generation} }});"
    )
}

/// 单例窗口再次打开时的处置方案。
///
/// 关键契约：热复用且窗口不可见时**绝不由原生侧直接 show**，必须交给前端在
/// 「读盘 → 应用主题 CSS → 两帧提交」之后 reveal，否则会先显示上一轮的旧主题/旧草稿一帧以上。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SettingsWindowReopenPlan {
    /// 窗口已可见：只做原生主题同步与聚焦。
    FocusOnly,
    /// 热复用且不可见：通知前端水合，由前端 reveal，原生侧只做超时兜底。
    RevealViaFrontend,
    /// 句柄已失效或处于销毁中：销毁后重建。
    Rebuild,
}

/// 由 `is_visible()` 的结果（`Err` 归一为 `None`）推导处置方案。
pub(crate) fn plan_settings_window_reopen(is_visible: Option<bool>) -> SettingsWindowReopenPlan {
    match is_visible {
        Some(true) => SettingsWindowReopenPlan::FocusOnly,
        Some(false) => SettingsWindowReopenPlan::RevealViaFrontend,
        None => SettingsWindowReopenPlan::Rebuild,
    }
}

/// 冷建成功后的兜底计划：推进 generation 并给出冷建兜底延迟，与热复用共用同一套失效机制。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RevealFallbackSchedule {
    pub(crate) generation: u64,
    pub(crate) delay_ms: u64,
}

pub(crate) fn cold_build_reveal_fallback(next_generation: u64) -> RevealFallbackSchedule {
    RevealFallbackSchedule {
        generation: next_generation,
        delay_ms: COLD_REVEAL_FALLBACK_MS,
    }
}

/// 超时兜底判定（纯函数，便于单测）。
///
/// 只有同时满足「仍属于当前这次 reveal 请求」「窗口仍不可见（查询失败也视为不可见）」
/// 「已等待满本次请求的兜底延迟」时才由原生侧 show 一次。前端成功 reveal 后 `show()` 已让窗口可见，
/// 这里自然失效，不会重复显示。
pub(crate) fn should_run_reveal_fallback(
    is_current_generation: bool,
    is_visible: Option<bool>,
    waited_ms: u64,
    required_delay_ms: u64,
) -> bool {
    is_current_generation && !matches!(is_visible, Some(true)) && waited_ms >= required_delay_ms
}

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
        match plan_settings_window_reopen(window.is_visible().ok()) {
            SettingsWindowReopenPlan::FocusOnly => {
                let _ = window.set_theme(resolved_theme);
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.unminimize();
                }
                let _ = window.show();
                let _ = window.set_focus();
                return Ok(());
            }
            SettingsWindowReopenPlan::RevealViaFrontend => {
                // 热复用分支：只同步原生外观（避免原生首帧底色跳变），然后通知前端
                // 「读盘 → 应用主题 CSS → 两帧提交 → show」，这里绝不先行 show。
                let _ = window.set_theme(resolved_theme);
                if window.is_minimized().unwrap_or(false) {
                    let _ = window.unminimize();
                }
                let generation = begin_reveal_request();
                let _ = app.emit_to(SETTINGS_WINDOW_LABEL, SETTINGS_WINDOW_SHOWN_EVENT, ());
                schedule_reveal_fallback_after(
                    app.clone(),
                    generation,
                    SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS,
                );
                return Ok(());
            }
            SettingsWindowReopenPlan::Rebuild => {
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
        .initialization_script(settings_webview_initialization_script())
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
        Ok(_) => {
            schedule_cold_build_fallback(&app);
            Ok(())
        }
        Err(error) => {
            // 如果因上一窗口异步销毁延迟导致重名报错，尝试销毁旧句柄并重试一次
            if let Some(existing) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
                let _ = existing.destroy();
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                })
                .await;
                build_window(&app).map_err(tauri_error_to_string)?;
                schedule_cold_build_fallback(&app);
                Ok(())
            } else {
                Err(tauri_error_to_string(error))
            }
        }
    }
}

/// 冷建同样进入 reveal generation + 原生超时兜底的统一流程，防止前端异常时窗口永久隐藏。
fn schedule_cold_build_fallback(app: &tauri::AppHandle) {
    let plan = cold_build_reveal_fallback(begin_reveal_request());
    schedule_reveal_fallback_after(app.clone(), plan.generation, plan.delay_ms);
}

#[tauri::command]
pub(crate) async fn close_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    // 热复用模式：关闭或保存时仅隐藏设置窗口，保留已加载的 WebView 供下次瞬开；
    // 主窗口关闭销毁时会统一销毁仍存在的隐藏辅助窗口，确保进程干净退出。
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        let _ = window.hide();
    }
    // 用户在前端 reveal 完成前就关闭/取消：作废在途兜底，避免窗口被兜底重新弹出。
    cancel_reveal_requests();

    Ok(())
}

/// 推进 reveal 代号并返回本次请求的代号。
fn begin_reveal_request() -> u64 {
    SETTINGS_WINDOW_REVEAL_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

/// 作废所有在途的 reveal 请求（关闭窗口时调用）。
fn cancel_reveal_requests() {
    SETTINGS_WINDOW_REVEAL_GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// 冷建与热复用共用的原生兜底：前端异常（未注册监听、IPC 失败、脚本报错、隐藏 WebView rAF 挂起）
/// 时窗口会一直隐藏，这里在兜底延迟后检查一次可见性，仍不可见才直接 show 并聚焦。
fn schedule_reveal_fallback_after(app: tauri::AppHandle, generation: u64, delay_ms: u64) {
    tauri::async_runtime::spawn(async move {
        // 等待放在阻塞线程池，不占用 async runtime 的 worker。
        let _ = tauri::async_runtime::spawn_blocking(move || {
            std::thread::sleep(Duration::from_millis(delay_ms));
        })
        .await;

        if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
            let is_current_generation =
                SETTINGS_WINDOW_REVEAL_GENERATION.load(Ordering::SeqCst) == generation;
            let is_visible = window.is_visible().ok();
            if !should_run_reveal_fallback(is_current_generation, is_visible, delay_ms, delay_ms) {
                return;
            }
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
}

fn tauri_error_to_string(error: tauri::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod reveal_sequencing_tests {
    use super::*;

    #[test]
    fn webview_bootstrap_uses_a_distinct_increasing_read_only_generation() {
        let before = SETTINGS_WEBVIEW_GENERATION.load(Ordering::SeqCst);
        let cold = settings_webview_initialization_script();
        let rebuilt = settings_webview_initialization_script();
        assert!(cold.contains(&format!("{{ value: {} }}", before + 1)));
        assert!(rebuilt.contains(&format!("{{ value: {} }}", before + 2)));
        assert!(cold.starts_with(
            "Object.defineProperty(window, '__INKPOINT_SETTINGS_WINDOW_GENERATION__'"
        ));
    }

    #[test]
    fn hidden_singleton_window_defers_show_to_frontend_reveal() {
        // 热复用且不可见时绝不能走「原生立即 show」，否则会先显示上一轮的旧主题。
        let plan = plan_settings_window_reopen(Some(false));
        assert_eq!(plan, SettingsWindowReopenPlan::RevealViaFrontend);
        assert_ne!(plan, SettingsWindowReopenPlan::FocusOnly);
    }

    #[test]
    fn visible_singleton_window_only_gets_focus() {
        assert_eq!(
            plan_settings_window_reopen(Some(true)),
            SettingsWindowReopenPlan::FocusOnly
        );
    }

    #[test]
    fn invalid_window_handle_rebuilds_instead_of_revealing() {
        assert_eq!(
            plan_settings_window_reopen(None),
            SettingsWindowReopenPlan::Rebuild
        );
    }

    #[test]
    fn fallback_shows_only_when_still_hidden_after_the_delay() {
        assert!(should_run_reveal_fallback(
            true,
            Some(false),
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS
        ));
        // 查询失败按不可见处理，同样是兜底场景。
        assert!(should_run_reveal_fallback(
            true,
            None,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS
        ));
    }

    #[test]
    fn fallback_lets_a_completed_frontend_reveal_win() {
        assert!(!should_run_reveal_fallback(
            true,
            Some(true),
            5_000,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS
        ));
    }

    #[test]
    fn fallback_is_dropped_when_superseded_or_the_window_was_closed() {
        // 更晚的 reveal 请求，或用户在 reveal 前关闭窗口（close 也会推进代号）。
        assert!(!should_run_reveal_fallback(
            false,
            Some(false),
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS
        ));
    }

    #[test]
    fn fallback_waits_for_the_configured_delay() {
        assert!(!should_run_reveal_fallback(
            true,
            Some(false),
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS - 1,
            SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS
        ));
        assert!((300..=500).contains(&SETTINGS_WINDOW_REVEAL_FALLBACK_DELAY_MS));
    }

    #[test]
    fn cold_build_plans_a_longer_fallback_and_close_invalidates_it() {
        let plan = cold_build_reveal_fallback(begin_reveal_request());
        assert_eq!(plan.delay_ms, COLD_REVEAL_FALLBACK_MS);
        let is_current =
            SETTINGS_WINDOW_REVEAL_GENERATION.load(Ordering::SeqCst) == plan.generation;
        assert!(is_current);
        assert!(!should_run_reveal_fallback(
            is_current,
            Some(false),
            COLD_REVEAL_FALLBACK_MS - 1,
            plan.delay_ms
        ));
        assert!(should_run_reveal_fallback(
            is_current,
            Some(false),
            plan.delay_ms,
            plan.delay_ms
        ));

        // 关闭窗口会调用 cancel_reveal_requests 推进 generation，作废冷建兜底任务。
        cancel_reveal_requests();
        let is_current_after_close =
            SETTINGS_WINDOW_REVEAL_GENERATION.load(Ordering::SeqCst) == plan.generation;
        assert!(!is_current_after_close);
        assert!(!should_run_reveal_fallback(
            is_current_after_close,
            Some(false),
            plan.delay_ms,
            plan.delay_ms
        ));
    }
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
