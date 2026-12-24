use std::{fs, path::Path};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

const SETTINGS_FILE_NAME: &str = "settings.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppSettings {
    pub(crate) shortcuts: Option<Vec<ShortcutSetting>>,
    pub(crate) assets_directory: Option<String>,
    #[serde(default, deserialize_with = "deserialize_object_settings")]
    pub(crate) editor: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_theme_settings")]
    pub(crate) theme: Option<Value>,
    pub(crate) ai: Option<AiSettings>,
    pub(crate) update: Option<UpdateSettings>,
    #[serde(default, deserialize_with = "deserialize_object_settings")]
    pub(crate) plugins: Option<Value>,
    #[serde(default, deserialize_with = "deserialize_object_settings")]
    pub(crate) error_reporting: Option<Value>,
    /// 本地 MCP 桥的 opt-in 开关。结构由前端 `settings/mcp` 定义并规范化，这里原样保留，
    /// 否则保存一次设置就会把用户的开关复位成「关闭」。
    #[serde(default, deserialize_with = "deserialize_object_settings")]
    pub(crate) mcp_bridge: Option<Value>,
    /// macOS 语音输入（听写）的 opt-in 开关与语言。结构由前端 `settings/dictation` 定义并规范化，
    /// 这里原样保留，否则保存一次设置就会把用户的开关复位成「关闭」。
    #[serde(default, deserialize_with = "deserialize_object_settings")]
    pub(crate) dictation: Option<Value>,
    /// AI 操作提示音总开关（默认关闭；独立于 AI 配置与听写触感）。
    #[serde(default)]
    pub(crate) operation_sound_enabled: Option<bool>,
    /// 开启 AI 时的触感反馈开关（默认关闭；仅 macOS 原生桌面）。
    #[serde(default)]
    pub(crate) activation_haptic_enabled: Option<bool>,
    pub(crate) language: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShortcutSetting {
    pub(crate) id: String,
    pub(crate) key: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiSettings {
    pub(crate) enabled: Option<bool>,
    /// v2 双开关模型的云端 AI 独立总开关。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cloud_enabled: Option<bool>,
    /// 设置结构版本号（v2 引入双开关与能力矩阵），原样往返以便后续迁移判定。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) settings_version: Option<u32>,
    pub(crate) provider: Option<String>,
    pub(crate) features: Option<AiFeatureSettings>,
    #[serde(default)]
    pub(crate) endpoints: Option<AiEndpointsSettings>,
    #[serde(default)]
    pub(crate) open_ai_compatible: Option<AiOpenAiCompatibleSettings>,
    pub(crate) local_model: Option<AiLocalModelSettings>,
    /// 风格学习设置。结构由前端 `@md-editor/ai` 定义并规范化，这里原样保留，
    /// 避免 serde 丢弃未知字段导致开关或云端授权在重启后复位。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_object_settings"
    )]
    pub(crate) style_learning: Option<Value>,
    /// 前端新增但 Rust 尚未声明的字段原样保留，避免保存时被 serde 静默丢弃。
    #[serde(flatten)]
    pub(crate) extra: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiEndpointsSettings {
    #[serde(default)]
    pub(crate) openai: Option<AiProtocolEndpointSettings>,
    #[serde(default)]
    pub(crate) anthropic: Option<AiProtocolEndpointSettings>,
    #[serde(default)]
    pub(crate) google: Option<AiProtocolEndpointSettings>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiProtocolEndpointSettings {
    pub(crate) base_url: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) api_key: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiFeatureSettings {
    /// 后台处理隐私授权（自动建议与文档上下文提炼）。缺省视为未授权；
    /// 必须在此显式声明，否则 serde 会丢弃该字段，重启后开关复位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) background_processing: Option<bool>,
    pub(crate) continuation: Option<bool>,
    pub(crate) editing: Option<bool>,
    /// 同上：保留未知的功能开关字段。
    #[serde(flatten)]
    pub(crate) extra: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiOpenAiCompatibleSettings {
    pub(crate) base_url: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) api_key: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiLocalModelSettings {
    pub(crate) enabled: Option<bool>,
    pub(crate) model_id: Option<String>,
    pub(crate) version: Option<String>,
    pub(crate) status: Option<String>,
    pub(crate) downloaded_bytes: Option<u64>,
    pub(crate) total_bytes: Option<u64>,
    pub(crate) error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateSettings {
    pub(crate) automatic_check: Option<bool>,
    pub(crate) automatic_download: Option<bool>,
}

#[tauri::command]
pub(crate) fn load_app_settings() -> AppSettings {
    let Some(data_dir) = app_data_dir() else {
        eprintln!("[Settings] Warning: cannot resolve app data dir, returning default settings");
        return default_settings();
    };

    let settings_path = data_dir.join(SETTINGS_FILE_NAME);
    let loaded = read_settings(&settings_path).unwrap_or_else(default_settings);
    if let Some(ai) = &loaded.ai {
        let has_endpoints = ai.endpoints.is_some();
        let provider = ai.provider.as_deref().unwrap_or("none");
        let openai_key_set = ai
            .endpoints
            .as_ref()
            .and_then(|e| e.openai.as_ref())
            .and_then(|o| o.api_key.as_ref())
            .map(|k| !k.is_empty())
            .unwrap_or(false);
        let openai_model = ai
            .endpoints
            .as_ref()
            .and_then(|e| e.openai.as_ref())
            .and_then(|o| o.model.as_ref())
            .map(|m| m.as_str())
            .unwrap_or("");
        eprintln!(
            "[Settings] load_app_settings: provider={provider}, model={openai_model}, hasEndpoints={has_endpoints}, openaiKeySet={openai_key_set} from {:?}",
            settings_path
        );
    }
    loaded
}

#[tauri::command]
pub(crate) fn save_app_settings(settings: AppSettings) -> Result<(), String> {
    let data_dir = app_data_dir().ok_or_else(|| "Cannot resolve app data directory".to_string())?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Failed to create app data directory: {error}"))?;
    let settings_path = data_dir.join(SETTINGS_FILE_NAME);
    if let Some(ai) = &settings.ai {
        let has_endpoints = ai.endpoints.is_some();
        let provider = ai.provider.as_deref().unwrap_or("none");
        let openai_key_set = ai
            .endpoints
            .as_ref()
            .and_then(|e| e.openai.as_ref())
            .and_then(|o| o.api_key.as_ref())
            .map(|k| !k.is_empty())
            .unwrap_or(false);
        let openai_model = ai
            .endpoints
            .as_ref()
            .and_then(|e| e.openai.as_ref())
            .and_then(|o| o.model.as_ref())
            .map(|m| m.as_str())
            .unwrap_or("");
        eprintln!(
            "[Settings] save_app_settings: provider={provider}, model={openai_model}, hasEndpoints={has_endpoints}, openaiKeySet={openai_key_set} to {:?}",
            settings_path
        );
    }
    write_settings(&settings_path, &settings)
}

/// 将主题模式字符串（`"light"` / `"dark"` / `"system"`）映射为 Tauri 窗口原生主题覆盖值。
pub(crate) fn window_theme_from_mode(mode: &str) -> Option<tauri::Theme> {
    match mode {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    }
}

/// 从持久化设置中解析窗口初始原生主题。
pub(crate) fn resolved_window_theme(settings: &AppSettings) -> Option<tauri::Theme> {
    settings
        .theme
        .as_ref()
        .and_then(|theme| theme.get("mode"))
        .and_then(Value::as_str)
        .and_then(window_theme_from_mode)
}

/// 根据已解析的原生窗口主题返回首帧底色（宣纸浅色 / 炭焙深色），避免系统暗色下打开浅色窗闪黑。
pub(crate) fn initial_window_background(
    theme: Option<tauri::Theme>,
) -> Option<tauri::window::Color> {
    match theme {
        Some(tauri::Theme::Light) => Some(tauri::window::Color(250, 248, 244, 255)),
        Some(tauri::Theme::Dark) => Some(tauri::window::Color(25, 23, 21, 255)),
        _ => None,
    }
}

#[allow(dead_code)]
pub(crate) fn shortcut_key(id: &str, fallback: &str) -> String {
    // 原生菜单在 React 外部重建，因此必须读取同一份持久化快捷键配置。
    let settings = load_app_settings();

    settings
        .shortcuts
        .as_deref()
        .and_then(|shortcuts| shortcuts.iter().find(|shortcut| shortcut.id == id))
        .map(|shortcut| shortcut.key.clone())
        .unwrap_or_else(|| fallback.to_string())
}

fn default_settings() -> AppSettings {
    AppSettings {
        shortcuts: None,
        assets_directory: None,
        editor: None,
        theme: None,
        ai: None,
        update: None,
        plugins: None,
        error_reporting: None,
        mcp_bridge: None,
        dictation: None,
        operation_sound_enabled: None,
        activation_haptic_enabled: None,
        language: None,
    }
}

pub(crate) fn app_data_dir() -> Option<std::path::PathBuf> {
    dirs::data_dir().map(|directory| directory.join("md-editor"))
}

fn read_settings(path: &Path) -> Option<AppSettings> {
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str::<AppSettings>(&content).ok()
}

fn write_settings(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings)
        .map_err(|error| format!("Failed to serialize settings: {error}"))?;
    fs::write(path, json).map_err(|error| format!("Failed to write settings: {error}"))
}

fn deserialize_theme_settings<'de, D>(deserializer: D) -> Result<Option<Value>, D::Error>
where
    D: Deserializer<'de>,
{
    deserialize_object_settings(deserializer)
}

fn deserialize_object_settings<'de, D>(deserializer: D) -> Result<Option<Value>, D::Error>
where
    D: Deserializer<'de>,
{
    let Some(value) = Option::<serde_json::Value>::deserialize(deserializer)? else {
        return Ok(None);
    };

    match value {
        Value::Object(_) => Ok(Some(value)),
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn settings_round_trip() {
        let path = std::env::temp_dir().join(format!(
            "md-editor-settings-{}-{}.json",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let settings = AppSettings {
            shortcuts: Some(vec![ShortcutSetting {
                id: "view.toggleSource".to_string(),
                key: "Mod-Shift-/".to_string(),
            }]),
            assets_directory: Some("images".to_string()),
            editor: Some(serde_json::json!({
                "showCodeBlockLineNumbers": true
            })),
            theme: Some(serde_json::json!({
                "mode": "dark",
                "light": {
                    "source": "builtin",
                    "builtinTheme": "github-light",
                    "customCssPath": null
                },
                "dark": {
                    "source": "custom",
                    "builtinTheme": "night-dark",
                    "customCssPath": "/tmp/md-editor-dark.css"
                }
            })),
            ai: Some(AiSettings {
                enabled: Some(true),
                cloud_enabled: None,
                settings_version: None,
                provider: Some("openai-compatible".to_string()),
                features: Some(AiFeatureSettings {
                    background_processing: Some(true),
                    continuation: Some(false),
                    editing: Some(true),
                    extra: Map::new(),
                }),
                endpoints: None,
                open_ai_compatible: Some(AiOpenAiCompatibleSettings {
                    base_url: Some("https://api.example.test/v1".to_string()),
                    model: Some("writer".to_string()),
                    api_key: Some("local-key".to_string()),
                }),
                style_learning: None,
                local_model: Some(AiLocalModelSettings {
                    enabled: Some(false),
                    model_id: Some("md-editor-writer-small-v1".to_string()),
                    version: None,
                    status: Some("not-downloaded".to_string()),
                    downloaded_bytes: Some(0),
                    total_bytes: Some(0),
                    error: None,
                }),
                extra: Map::new(),
            }),
            update: Some(UpdateSettings {
                automatic_check: Some(true),
                automatic_download: Some(false),
            }),
            plugins: Some(serde_json::json!({
                "enabled": {
                    "markdown.math": true,
                    "markdown.mermaid": false,
                    "markdown.directive": true
                }
            })),
            error_reporting: Some(serde_json::json!({
                "enabled": true
            })),
            mcp_bridge: Some(serde_json::json!({ "enabled": true })),
            dictation: Some(serde_json::json!({
                "enabled": true,
                "locale": "zh-CN",
                "hapticFeedback": true
            })),
            operation_sound_enabled: Some(true),
            activation_haptic_enabled: Some(true),
            language: Some("zh".to_string()),
        };

        write_settings(&path, &settings).unwrap();
        assert_eq!(read_settings(&path), Some(settings));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn mcp_bridge_opt_in_survives_rust_round_trip() {
        let raw = r#"{"mcpBridge":{"enabled":true}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["mcpBridge"]["enabled"], true);

        // 旧配置没有该字段时不得凭空写入一个「已开启」：与 plugins/errorReporting 一致，
        // 缺失存成 null，前端 normalize 后回落为「关闭」。
        let legacy: AppSettings = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        let legacy_json = serde_json::to_value(&legacy).unwrap();
        assert!(legacy_json["mcpBridge"].is_null());
    }

    #[test]
    fn dictation_settings_survive_rust_round_trip() {
        let raw = r#"{"dictation":{"enabled":true,"locale":"zh-CN"}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["dictation"]["enabled"], true);
        assert_eq!(json["dictation"]["locale"], "zh-CN");

        // 再往返一次仍然一致：保存设置不得丢掉听写字段（否则用户的开关每次保存都会复位）。
        let again: AppSettings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&again).unwrap(), json);

        // 旧配置没有该字段时不得凭空写入「已开启」。
        let legacy: AppSettings = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        let legacy_json = serde_json::to_value(&legacy).unwrap();
        assert!(legacy_json["dictation"].is_null());
    }

    #[test]
    fn dictation_haptic_feedback_survives_rust_round_trip() {
        // 听写触控板振动开关默认为 true；显式写入 false 后保存/重载必须原样保留。
        for value in [true, false] {
            let raw = format!(
                r#"{{"dictation":{{"enabled":true,"locale":"zh-CN","hapticFeedback":{value}}}}}"#
            );
            let settings: AppSettings = serde_json::from_str(&raw).unwrap();
            let json = serde_json::to_value(&settings).unwrap();
            assert_eq!(json["dictation"]["enabled"], true);
            assert_eq!(json["dictation"]["locale"], "zh-CN");
            assert_eq!(json["dictation"]["hapticFeedback"], value);

            // 再往返一次仍然一致：保存设置不得丢掉触感开关。
            let again: AppSettings = serde_json::from_value(json.clone()).unwrap();
            assert_eq!(serde_json::to_value(&again).unwrap(), json);
        }
    }

    #[test]
    fn dictation_locale_null_is_preserved_through_rust_round_trip() {
        // `locale: null` 是合法状态（跟随界面语言），不能被 serde 当成缺失字段丢弃。
        let raw = r#"{"dictation":{"enabled":true,"locale":null}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["dictation"]["enabled"], true);
        assert!(json["dictation"]["locale"].is_null());
    }

    #[test]
    fn ai_background_processing_survives_rust_round_trip() {
        let raw = r#"{"ai":{"features":{"backgroundProcessing":true,"continuation":true,"editing":false}}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let features = settings
            .ai
            .as_ref()
            .and_then(|ai| ai.features.as_ref())
            .unwrap();
        assert_eq!(features.background_processing, Some(true));

        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"backgroundProcessing\":true"));
    }

    #[test]
    fn ai_features_without_background_processing_stay_unset() {
        let raw = r#"{"ai":{"features":{"continuation":true,"editing":false}}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let features = settings
            .ai
            .as_ref()
            .and_then(|ai| ai.features.as_ref())
            .unwrap();
        assert_eq!(features.background_processing, None);

        // 旧配置不应在保存时被写入任何授权值。
        let json = serde_json::to_string(&settings).unwrap();
        assert!(!json.contains("backgroundProcessing"));
    }

    #[test]
    fn ai_settings_keep_unknown_fields_through_rust_round_trip() {
        let raw = r#"{"ai":{"provider":"openai","futureSection":{"enabled":true},"features":{"editing":true,"futureToggle":true}}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["ai"]["futureSection"]["enabled"], true);
        assert_eq!(json["ai"]["features"]["futureToggle"], true);

        // 再次往返后保持一致。
        let again: AppSettings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&again).unwrap(), json);
    }

    #[test]
    fn ai_cloud_enabled_and_settings_version_survive_rust_round_trip() {
        let path = std::env::temp_dir().join(format!(
            "md-editor-settings-ai-v2-{}-{}.json",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let raw = r#"{"ai":{"enabled":true,"cloudEnabled":true,"settingsVersion":2,"provider":"openai","localModel":{"enabled":false}}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let ai = settings.ai.as_ref().unwrap();
        assert_eq!(ai.cloud_enabled, Some(true));
        assert_eq!(ai.settings_version, Some(2));

        write_settings(&path, &settings).unwrap();
        let reloaded = read_settings(&path).unwrap();
        assert_eq!(reloaded, settings);
        let reloaded_ai = reloaded.ai.as_ref().unwrap();
        assert_eq!(reloaded_ai.cloud_enabled, Some(true));
        assert_eq!(reloaded_ai.settings_version, Some(2));
        fs::remove_file(path).unwrap();

        // 显式关闭云端必须序列化为 false 而不是被省略；缺失字段则保持不写入。
        let disabled: AppSettings = serde_json::from_str(
            r#"{"ai":{"enabled":false,"cloudEnabled":false,"settingsVersion":2}}"#,
        )
        .unwrap();
        let disabled_json = serde_json::to_value(&disabled).unwrap();
        assert_eq!(disabled_json["ai"]["cloudEnabled"], false);
        assert_eq!(disabled_json["ai"]["settingsVersion"], 2);

        let legacy: AppSettings = serde_json::from_str(r#"{"ai":{"enabled":true}}"#).unwrap();
        let legacy_json = serde_json::to_value(&legacy).unwrap();
        assert!(legacy_json["ai"]["cloudEnabled"].is_null());
        assert!(legacy_json["ai"]["settingsVersion"].is_null());
    }

    #[test]
    fn ai_style_learning_survives_rust_round_trip() {
        let raw = r#"{"ai":{"styleLearning":{"enabled":true,"autoRelink":false,"cloudConsent":{"provider":"openai","origin":"https://api.openai.com","grantedAt":"2026-11-09T00:00:00Z"}}}}"#;
        let settings: AppSettings = serde_json::from_str(raw).unwrap();
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["ai"]["styleLearning"]["enabled"], true);
        assert_eq!(
            json["ai"]["styleLearning"]["cloudConsent"]["origin"],
            "https://api.openai.com"
        );

        // 旧配置没有该字段时不写入。
        let legacy: AppSettings = serde_json::from_str(r#"{"ai":{"enabled":true}}"#).unwrap();
        assert!(!serde_json::to_string(&legacy)
            .unwrap()
            .contains("styleLearning"));
    }

    #[test]
    fn settings_round_trip_with_multi_protocol_endpoints() {
        let path = std::env::temp_dir().join(format!(
            "md-editor-settings-endpoints-{}-{}.json",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let settings = AppSettings {
            shortcuts: None,
            assets_directory: None,
            editor: None,
            theme: None,
            ai: Some(AiSettings {
                enabled: Some(true),
                cloud_enabled: Some(true),
                settings_version: Some(2),
                provider: Some("openai".to_string()),
                features: Some(AiFeatureSettings {
                    background_processing: None,
                    continuation: Some(false),
                    editing: Some(true),
                    extra: Map::new(),
                }),
                endpoints: Some(AiEndpointsSettings {
                    openai: Some(AiProtocolEndpointSettings {
                        base_url: Some("https://api.openai.com/v1".to_string()),
                        model: Some("gpt-4.1-mini".to_string()),
                        api_key: Some("sk-secret-key-123".to_string()),
                    }),
                    anthropic: Some(AiProtocolEndpointSettings {
                        base_url: Some("https://api.anthropic.com".to_string()),
                        model: Some("claude-3-7-sonnet".to_string()),
                        api_key: Some("sk-ant-test".to_string()),
                    }),
                    google: Some(AiProtocolEndpointSettings {
                        base_url: Some("https://generativelanguage.googleapis.com".to_string()),
                        model: Some("gemini-2.5-flash".to_string()),
                        api_key: Some("AIzaSyTestKey".to_string()),
                    }),
                }),
                open_ai_compatible: Some(AiOpenAiCompatibleSettings {
                    base_url: Some("https://api.openai.com/v1".to_string()),
                    model: Some("gpt-4.1-mini".to_string()),
                    api_key: Some("sk-secret-key-123".to_string()),
                }),
                local_model: None,
                style_learning: None,
                extra: Map::new(),
            }),
            update: None,
            plugins: None,
            error_reporting: None,
            mcp_bridge: None,
            dictation: None,
            operation_sound_enabled: None,
            activation_haptic_enabled: None,
            language: None,
        };

        write_settings(&path, &settings).unwrap();
        assert_eq!(read_settings(&path), Some(settings));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn operation_sound_enabled_survives_rust_round_trip() {
        for value in [true, false] {
            let raw = format!(r#"{{"operationSoundEnabled":{value}}}"#);
            let settings: AppSettings = serde_json::from_str(&raw).unwrap();
            assert_eq!(settings.operation_sound_enabled, Some(value));
            let json = serde_json::to_value(&settings).unwrap();
            assert_eq!(json["operationSoundEnabled"], value);
            let again: AppSettings = serde_json::from_value(json.clone()).unwrap();
            assert_eq!(serde_json::to_value(&again).unwrap(), json);
        }

        // 旧配置缺少字段：保持 null，由前端 normalize 回落到默认关闭。
        let legacy: AppSettings = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        assert!(serde_json::to_value(&legacy).unwrap()["operationSoundEnabled"].is_null());
    }

    #[test]
    fn activation_haptic_enabled_survives_rust_round_trip() {
        for value in [true, false] {
            let raw = format!(r#"{{"activationHapticEnabled":{value}}}"#);
            let settings: AppSettings = serde_json::from_str(&raw).unwrap();
            assert_eq!(settings.activation_haptic_enabled, Some(value));
            let json = serde_json::to_value(&settings).unwrap();
            assert_eq!(json["activationHapticEnabled"], value);
            let again: AppSettings = serde_json::from_value(json.clone()).unwrap();
            assert_eq!(serde_json::to_value(&again).unwrap(), json);
        }

        // 旧配置缺少字段：保持 null，由前端 normalize 回落到默认关闭。
        let legacy: AppSettings = serde_json::from_str(r#"{"language":"zh"}"#).unwrap();
        assert!(serde_json::to_value(&legacy).unwrap()["activationHapticEnabled"].is_null());
    }

    #[test]
    fn legacy_theme_string_does_not_drop_other_settings() {
        let settings = serde_json::from_str::<AppSettings>(
            r#"{
                "shortcuts": [{ "id": "settings.open", "key": "Mod-," }],
                "assetsDirectory": "images",
                "theme": "typora-dark"
            }"#,
        )
        .unwrap();

        assert_eq!(settings.theme, None);
        assert_eq!(settings.editor, None);
        assert_eq!(settings.update, None);
        assert_eq!(settings.assets_directory, Some("images".to_string()));
        assert_eq!(
            settings.shortcuts,
            Some(vec![ShortcutSetting {
                id: "settings.open".to_string(),
                key: "Mod-,".to_string(),
            }])
        );
    }

    #[test]
    fn resolved_window_theme_maps_light_dark_and_system() {
        let mut settings = default_settings();
        assert_eq!(resolved_window_theme(&settings), None);

        settings.theme = Some(serde_json::json!({ "mode": "light" }));
        assert_eq!(resolved_window_theme(&settings), Some(tauri::Theme::Light));

        settings.theme = Some(serde_json::json!({ "mode": "dark" }));
        assert_eq!(resolved_window_theme(&settings), Some(tauri::Theme::Dark));

        settings.theme = Some(serde_json::json!({ "mode": "system" }));
        assert_eq!(resolved_window_theme(&settings), None);

        settings.theme = Some(serde_json::json!({ "light": {} }));
        assert_eq!(resolved_window_theme(&settings), None);

        settings.theme = Some(serde_json::json!({ "mode": "unexpected" }));
        assert_eq!(resolved_window_theme(&settings), None);
    }

    #[test]
    fn initial_window_background_matches_paper_and_charcoal() {
        assert_eq!(
            initial_window_background(Some(tauri::Theme::Light)),
            Some(tauri::window::Color(250, 248, 244, 255))
        );
        assert_eq!(
            initial_window_background(Some(tauri::Theme::Dark)),
            Some(tauri::window::Color(25, 23, 21, 255))
        );
        assert_eq!(initial_window_background(None), None);
    }
}
