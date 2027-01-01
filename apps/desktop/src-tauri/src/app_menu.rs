#[cfg(target_os = "macos")]
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuItemBuilder, SubmenuBuilder};
use tauri::Manager;

#[cfg(target_os = "macos")]
use crate::recent_files;
use crate::settings;

pub(crate) const MENU_ACTION_EVENT: &str = "md-editor-menu-action";
pub(crate) const SELECT_ALL_MENU_ITEM: &str = "md-editor:select-all";
pub(crate) const SELECT_ALL_MENU_EVENT: &str = "md-editor-menu-select-all";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum AppMenuLocale {
    Zh,
    ZhHant,
    Ja,
    En,
}

// 语言探测与平台无关：Windows/Linux 没有原生应用菜单，但关于窗口标题同样需要本地化。
pub(crate) fn detect_menu_locale() -> AppMenuLocale {
    let settings = settings::load_app_settings();
    match settings.language.as_deref() {
        Some("zh") => AppMenuLocale::Zh,
        Some("zh-Hant") => AppMenuLocale::ZhHant,
        Some("ja") => AppMenuLocale::Ja,
        Some("en") => AppMenuLocale::En,
        _ => {
            let lang = std::env::var("LANG").unwrap_or_default().to_lowercase();
            if lang.starts_with("zh-tw")
                || lang.starts_with("zh-hk")
                || lang.starts_with("zh-mo")
                || lang.starts_with("zh-hant")
            {
                AppMenuLocale::ZhHant
            } else if lang.starts_with("zh") {
                AppMenuLocale::Zh
            } else if lang.starts_with("ja") {
                AppMenuLocale::Ja
            } else {
                AppMenuLocale::En
            }
        }
    }
}

/// 「关于」标题的唯一来源：原生菜单项与关于窗口标题都从这里取，避免加语言时只改一处。
pub(crate) fn about_menu_title(locale: AppMenuLocale) -> &'static str {
    match locale {
        AppMenuLocale::Zh => "关于 Inkpoint",
        AppMenuLocale::ZhHant => "關於 Inkpoint",
        AppMenuLocale::Ja => "Inkpoint について",
        AppMenuLocale::En => "About Inkpoint",
    }
}

/// D-2：View 菜单勾选态的**镜像**（单一事实在 renderer 的 focusModeField / typewriterModeField）。
/// 前端每次切换后 invoke `set_mode_menu_checked` 写入本状态，菜单重建时按状态应用 `checked`
/// —— 从而 AC-D2-1 的「勾选态与实际开关一致」由构造成立（两端各只有一个写入路径）。
#[derive(Default)]
pub(crate) struct ModeMenuState(
    std::sync::Mutex<std::collections::HashMap<String, ModeMenuChecks>>,
);

#[derive(Default, Clone, Copy)]
pub(crate) struct ModeMenuChecks {
    pub(crate) focus: bool,
    pub(crate) typewriter: bool,
}

impl ModeMenuState {
    /// 写入单个模式的勾选镜像（ai-slop-cleaner Pass 4：抽为可单测的纯状态变更，
    /// 不依赖 AppHandle/菜单重建）。
    pub(crate) fn apply(&self, label: &str, mode: &str, checked: bool) -> Result<(), String> {
        let mut guard = self
            .0
            .lock()
            .map_err(|error| format!("mode check lock poisoned: {error}"))?;
        let checks = guard.entry(label.to_owned()).or_default();
        match mode {
            "focus" => checks.focus = checked,
            "typewriter" => checks.typewriter = checked,
            other => return Err(format!("unknown view mode: {other}")),
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", test))]
    fn read(&self, label: &str) -> ModeMenuChecks {
        self.0
            .lock()
            .ok()
            .and_then(|map| map.get(label).copied())
            .unwrap_or_default()
    }

    pub(crate) fn release_window(&self, label: &str) {
        if let Ok(mut map) = self.0.lock() {
            map.remove(label);
        }
    }
}

#[cfg(test)]
mod mode_menu_tests {
    use super::ModeMenuState;
    #[test]
    fn mirrors_focus_and_typewriter_independently() {
        let state = ModeMenuState::default();
        // 初始全关（与 renderer StateField 默认一致）
        assert!(!state.read("main").focus);
        assert!(!state.read("main").typewriter);

        // 开专注：只动 focus（A1 压测：两模式可叠加 → 必须是独立布尔）
        state.apply("main", "focus", true).unwrap();
        assert!(state.read("main").focus);
        assert!(!state.read("main").typewriter);

        // 再开打字机：focus 不被清 —— 勾选态一致性镜像的关键不变量
        state.apply("main", "typewriter", true).unwrap();
        assert!(state.read("main").focus);
        assert!(state.read("main").typewriter);

        // 未知 mode 显式报错（不静默）
        assert!(state.apply("main", "nope", true).is_err());
    }
}

#[cfg(test)]
#[cfg(target_os = "macos")]
mod menu_accelerator_collision_tests {
    use super::{
        menu_accelerator_for_shortcut, resolve_menu_accelerator, MENU_ACCELERATOR_SHORTCUTS,
    };

    /// muda 解析时对键名 `to_uppercase()` 后匹配，故归一必须大小写不敏感。
    fn normalize(accelerator: &str) -> String {
        accelerator.to_uppercase()
    }

    fn menu_accelerators() -> Vec<(String, String)> {
        MENU_ACCELERATOR_SHORTCUTS
            .iter()
            .map(|(id, fallback)| {
                (
                    (*id).to_string(),
                    normalize(&menu_accelerator_for_shortcut(fallback)),
                )
            })
            .collect()
    }

    /// S1 回归锁：已删除的「编辑模式 (Cmd+1)」菜单项不得被重新加回加速键表。
    #[test]
    fn removed_edit_mode_menu_item_stays_removed() {
        assert!(
            MENU_ACCELERATOR_SHORTCUTS
                .iter()
                .all(|(id, _)| *id != "md-editor:mode-wysiwyg"),
            "「编辑模式」菜单项已按 S1 删除（编辑轴与视图轴正交；源码双向切换由 Mod-/ 覆盖），不得重新加入",
        );
    }

    /// 守卫自证：归一必须真的能抓住大小写碰撞，否则下面的“两两不同”是假保证。
    #[test]
    fn normalization_treats_uppercase_and_lowercase_as_the_same_accelerator() {
        assert_eq!(
            normalize(&menu_accelerator_for_shortcut("Mod-Alt-t")),
            normalize(&menu_accelerator_for_shortcut("Mod-Alt-T")),
            "归一自证：Mod-Alt-t 与 Mod-Alt-T 必须被判为同一 OS 级加速键",
        );
    }

    #[test]
    fn all_menu_accelerators_are_pairwise_distinct() {
        let entries = menu_accelerators();
        for (index, (id, accelerator)) in entries.iter().enumerate() {
            for (other_id, other) in entries.iter().skip(index + 1) {
                assert_ne!(
                    accelerator, other,
                    "菜单加速键碰撞：{id} 与 {other_id} 归一后相同（{accelerator}）",
                );
            }
        }
    }

    /// 回归锁：打字机模式曾用 `Mod-Alt-t`，与既有表格 `Mod-Alt-T` 碰撞。
    #[test]
    fn typewriter_mode_does_not_collide_with_table_insert() {
        let typewriter = MENU_ACCELERATOR_SHORTCUTS
            .iter()
            .find(|(id, _)| *id == "view.toggleTypewriterMode")
            .map(|(_, fallback)| normalize(&menu_accelerator_for_shortcut(fallback)))
            .expect("打字机模式必须在加速键表内登记");
        let table = normalize(&menu_accelerator_for_shortcut("Mod-Alt-T"));
        assert_ne!(typewriter, table, "打字机模式不得与表格插入共用加速键");
    }

    /// 回归锁：另存为采用 `Mod-Alt-S`，与删除线默认快捷键 `Mod-Shift-S` 绝不能碰撞。
    #[test]
    fn save_as_does_not_collide_with_strikethrough() {
        let save_as = MENU_ACCELERATOR_SHORTCUTS
            .iter()
            .find(|(id, _)| *id == "file.saveAs")
            .map(|(_, fallback)| normalize(&menu_accelerator_for_shortcut(fallback)))
            .expect("另存为必须在加速键表内登记");
        let strikethrough = normalize(&menu_accelerator_for_shortcut("Mod-Shift-S"));
        assert_ne!(save_as, strikethrough, "另存为不得与删除线共用加速键");
        assert_eq!(
            save_as,
            normalize("CmdOrCtrl+Alt+S"),
            "另存为菜单加速键必须是 Mod-Alt-S，与编辑器 keymap 一致",
        );
    }

    /// 文件三件套必须登记在加速键表内，且默认值与菜单实际使用的转换结果一致。
    ///
    /// 曾经的缺陷：`md-editor:new` / `md-editor:open` / `md-editor:save` 的加速键写死在
    /// `build_app_menu` 里，用户在设置里改绑或解绑后，原生菜单仍显示旧键并继续响应。
    #[test]
    fn file_commands_are_registered_with_default_accelerators() {
        for (id, expected) in [
            ("file.new", "CmdOrCtrl+N"),
            ("file.open", "CmdOrCtrl+O"),
            ("file.save", "CmdOrCtrl+S"),
        ] {
            let fallback = MENU_ACCELERATOR_SHORTCUTS
                .iter()
                .find(|(candidate, _)| *candidate == id)
                .map(|(_, fallback)| *fallback)
                .unwrap_or_else(|| panic!("{id} 必须在菜单加速键表内登记"));
            assert_eq!(
                normalize(&menu_accelerator_for_shortcut(fallback)),
                normalize(expected),
                "{id} 的默认菜单加速键必须是 {expected}",
            );
        }
    }

    /// 显式解绑（`key: ""`）解析出空串，绝不回落到表内默认值 —— 空串就是「不挂加速键」。
    #[test]
    fn explicit_unbind_never_falls_back_to_the_default_accelerator() {
        assert_eq!(resolve_menu_accelerator(""), "");
        assert_eq!(resolve_menu_accelerator("   "), "");
        // 有值时才转换：`Mod` -> `CmdOrCtrl`，`-` -> `+`（大小写原样保留，碰撞判定才归一）。
        assert_eq!(resolve_menu_accelerator("Mod-Shift-E"), "CmdOrCtrl+Shift+E");
        // 解绑结果与默认值必须不同：若相同，说明它偷偷回落到了表内默认值。
        assert_ne!(
            resolve_menu_accelerator(""),
            menu_accelerator_for_shortcut("Mod-S"),
        );
    }

    /// 回归锁：打开文件夹采用 Mod-Alt-O，不能再占用有序列表的 Mod-Shift-O。
    #[test]
    fn open_folder_does_not_collide_with_ordered_list() {
        let open_folder = MENU_ACCELERATOR_SHORTCUTS
            .iter()
            .find(|(id, _)| *id == "file.openFolder")
            .map(|(_, fallback)| normalize(&menu_accelerator_for_shortcut(fallback)))
            .expect("打开文件夹必须在加速键表内登记");
        let ordered_list = normalize(&menu_accelerator_for_shortcut("Mod-Shift-O"));
        assert_ne!(
            open_folder, ordered_list,
            "打开文件夹不得与有序列表共用加速键",
        );
        assert_eq!(
            open_folder,
            normalize("CmdOrCtrl+Alt+O"),
            "打开文件夹菜单加速键必须是 Mod-Alt-O",
        );
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn build_app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    // 菜单项 id 是原生命令契约的一半，React 再映射回 core command id。
    let locale = detect_menu_locale();
    let open_recent_menu = recent_files::build_open_recent_menu(app, locale)?;
    // D-2 勾选态：从镜像状态读取（默认全关，与 renderer StateField 初始态一致）。
    let mode_checks = app
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
        .map(|window| app.state::<ModeMenuState>().read(window.label()))
        .unwrap_or_default();

    let file_title = match locale {
        AppMenuLocale::Zh => "文件",
        AppMenuLocale::ZhHant => "檔案",
        AppMenuLocale::Ja => "ファイル",
        AppMenuLocale::En => "File",
    };
    let new_title = match locale {
        AppMenuLocale::Zh => "新建",
        AppMenuLocale::ZhHant => "新增",
        AppMenuLocale::Ja => "新規作成",
        AppMenuLocale::En => "New",
    };
    let new_window_title = match locale {
        AppMenuLocale::Zh => "新建窗口",
        AppMenuLocale::ZhHant => "新增視窗",
        AppMenuLocale::Ja => "新規ウィンドウ",
        AppMenuLocale::En => "New Window",
    };
    let close_window_title = match locale {
        AppMenuLocale::Zh => "关闭窗口",
        AppMenuLocale::ZhHant => "關閉視窗",
        AppMenuLocale::Ja => "ウィンドウを閉じる",
        AppMenuLocale::En => "Close Window",
    };
    let open_title = match locale {
        AppMenuLocale::Zh => "打开...",
        AppMenuLocale::ZhHant => "開啟...",
        AppMenuLocale::Ja => "開く...",
        AppMenuLocale::En => "Open...",
    };
    let open_folder_title = match locale {
        AppMenuLocale::Zh => "打开文件夹...",
        AppMenuLocale::ZhHant => "開啟資料夾...",
        AppMenuLocale::Ja => "フォルダーを開く...",
        AppMenuLocale::En => "Open Folder...",
    };
    let save_title = match locale {
        AppMenuLocale::Zh => "保存",
        AppMenuLocale::ZhHant => "儲存",
        AppMenuLocale::Ja => "保存",
        AppMenuLocale::En => "Save",
    };
    let save_as_title = match locale {
        AppMenuLocale::Zh => "另存为...",
        AppMenuLocale::ZhHant => "另存為...",
        AppMenuLocale::Ja => "名前を付けて保存...",
        AppMenuLocale::En => "Save As...",
    };

    let file_menu = SubmenuBuilder::new(app, file_title)
        .item(&menu_item(
            app,
            "md-editor:new-window",
            new_window_title,
            WINDOW_ACCELERATORS[0],
        )?)
        .item(&menu_item(
            app,
            "md-editor:new",
            new_title,
            &shortcut_accelerator("file.new"),
        )?)
        .item(&menu_item(
            app,
            "md-editor:open",
            open_title,
            &shortcut_accelerator("file.open"),
        )?)
        .items(&[&open_recent_menu])
        .item(&menu_item(
            app,
            "md-editor:open-folder",
            open_folder_title,
            // Mod-Alt-O：与有序列表 Mod-Shift-O 分开，见 MENU_ACCELERATOR_SHORTCUTS。
            &shortcut_accelerator("file.openFolder"),
        )?)
        .separator()
        .item(&menu_item(
            app,
            "md-editor:save",
            save_title,
            &shortcut_accelerator("file.save"),
        )?)
        .item(&menu_item(
            app,
            "md-editor:save-as",
            save_as_title,
            &shortcut_accelerator("file.saveAs"),
        )?)
        .separator()
        .item(&menu_item(
            app,
            "md-editor:close-window",
            close_window_title,
            WINDOW_ACCELERATORS[1],
        )?)
        .build()?;

    let edit_title = match locale {
        AppMenuLocale::Zh => "编辑",
        AppMenuLocale::ZhHant => "編輯",
        AppMenuLocale::Ja => "編集",
        AppMenuLocale::En => "Edit",
    };
    let select_all_title = match locale {
        AppMenuLocale::Zh => "全选",
        AppMenuLocale::ZhHant => "全選",
        AppMenuLocale::Ja => "すべてを選択",
        AppMenuLocale::En => "Select All",
    };
    let insert_table_title = match locale {
        AppMenuLocale::Zh => "插入表格...",
        AppMenuLocale::ZhHant => "插入表格...",
        AppMenuLocale::Ja => "テーブルを挿入...",
        AppMenuLocale::En => "Insert Table...",
    };
    let cjk_typography_title = match locale {
        AppMenuLocale::Zh => "中文排版规范化...",
        AppMenuLocale::ZhHant => "中文排版規範化...",
        AppMenuLocale::Ja => "中国語タイポグラフィの整形...",
        AppMenuLocale::En => "Normalize CJK Typography...",
    };
    let edit_menu = SubmenuBuilder::new(app, edit_title)
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        // The native selectAll responder selects projected WebKit DOM.
        // Route through the app so CodeMirror can select Markdown offsets.
        .item(&menu_item(
            app,
            SELECT_ALL_MENU_ITEM,
            select_all_title,
            "CmdOrCtrl+A",
        )?)
        .separator()
        .item(&menu_item(
            app,
            "md-editor:insert-table",
            insert_table_title,
            &shortcut_accelerator("table.insert"),
        )?)
        // 中文排版规范化：本批不绑默认加速键（与块操作同一范式），
        // 因此用无 accelerator 的构造，避免占用一个没有 keymap 与之对应的快捷键。
        .item(
            &MenuItemBuilder::with_id("md-editor:cjk-typography", cjk_typography_title)
                .build(app)?,
        )
        .build()?;

    let view_title = match locale {
        AppMenuLocale::Zh => "视图",
        AppMenuLocale::ZhHant => "檢視",
        AppMenuLocale::Ja => "表示",
        AppMenuLocale::En => "View",
    };
    let toggle_source_title = match locale {
        AppMenuLocale::Zh => "切换源码模式",
        AppMenuLocale::ZhHant => "切換原始碼模式",
        AppMenuLocale::Ja => "ソースコードモード切替",
        AppMenuLocale::En => "Toggle Source Mode",
    };
    let toggle_sidebar_title = match locale {
        AppMenuLocale::Zh => "切换文件树 / 大纲",
        AppMenuLocale::ZhHant => "切換檔案樹 / 大綱",
        AppMenuLocale::Ja => "ファイルツリー / アウトライン切替",
        AppMenuLocale::En => "Toggle File Tree / Outline",
    };
    let focus_mode_title = match locale {
        AppMenuLocale::Zh => "专注模式",
        AppMenuLocale::ZhHant => "專注模式",
        AppMenuLocale::Ja => "フォーカスモード",
        AppMenuLocale::En => "Focus Mode",
    };
    let typewriter_mode_title = match locale {
        AppMenuLocale::Zh => "打字机模式",
        AppMenuLocale::ZhHant => "打字機模式",
        AppMenuLocale::Ja => "タイプライターモード",
        AppMenuLocale::En => "Typewriter Mode",
    };

    let view_menu = SubmenuBuilder::new(app, view_title)
        // S1（编辑器交互 bug 批）：**删除「编辑模式 (Cmd+1)」菜单项**。
        //
        // 理由（属主确认的模型）：编辑轴（源码 ↔ 所见即所得）与视图轴（专注/打字机）**正交**，
        // 不在同一组里；源码模式的**双向**切换已由下方 `Mod-/` 一项覆盖，
        // 故不再单列“只回所见即所得”的菜单项（命令 `view.showWysiwyg` 仍供侧栏/命令面板使用）。
        .item(&menu_item(
            app,
            "md-editor:toggle-source",
            toggle_source_title,
            &shortcut_accelerator("view.toggleSource"),
        )?)
        .separator()
        .item(&menu_item(
            app,
            "md-editor:toggle-sidebar-primary",
            toggle_sidebar_title,
            &shortcut_accelerator("view.toggleSidebarPrimary"),
        )?)
        .separator()
        // D-2：两个独立勾选项（A1 已压测：两模式可叠加，单一 item 无法表达）。
        // 键位 = 属主从全量占用盘点选定的 ①；其中打字机模式因与既有表格 `Mod-Alt-T`
        // 在 muda 归一后**同一加速键**（键名 `to_uppercase()` 后匹配，`T` 与 `t` 等价）
        // 而改选 `Mod-Alt-y` —— 见 MENU_ACCELERATOR_SHORTCUTS 的说明与碰撞守卫测试。
        .item(&check_menu_item(
            app,
            "md-editor:toggle-focus-mode",
            focus_mode_title,
            &shortcut_accelerator("view.toggleFocusMode"),
            mode_checks.focus,
        )?)
        .item(&check_menu_item(
            app,
            "md-editor:toggle-typewriter-mode",
            typewriter_mode_title,
            &shortcut_accelerator("view.toggleTypewriterMode"),
            mode_checks.typewriter,
        )?)
        .build()?;

    let settings_title = match locale {
        AppMenuLocale::Zh => "设置",
        AppMenuLocale::ZhHant => "設定",
        AppMenuLocale::Ja => "設定",
        AppMenuLocale::En => "Settings",
    };
    let settings_item_title = match locale {
        AppMenuLocale::Zh => "设置...",
        AppMenuLocale::ZhHant => "設定...",
        AppMenuLocale::Ja => "設定...",
        AppMenuLocale::En => "Settings...",
    };
    let settings_menu = SubmenuBuilder::new(app, settings_title)
        .item(&menu_item(
            app,
            "md-editor:settings",
            settings_item_title,
            &shortcut_accelerator("settings.open"),
        )?)
        .build()?;

    // 关于入口走自绘窗口（含应用图标、版本、定位、链接与版权），
    // 因此不再使用预置 `.about()`：预置项会打开系统 NSAboutPanel，造成两个「关于」入口。
    let app_menu = SubmenuBuilder::new(app, "Inkpoint")
        .item(&MenuItemBuilder::with_id("md-editor:about", about_menu_title(locale)).build(app)?)
        .separator()
        .hide()
        .hide_others()
        .separator()
        .item(&menu_item(
            app,
            "md-editor:quit",
            match locale {
                AppMenuLocale::Zh => "退出 Inkpoint",
                AppMenuLocale::ZhHant => "結束 Inkpoint",
                AppMenuLocale::Ja => "Inkpoint を終了",
                AppMenuLocale::En => "Quit Inkpoint",
            },
            WINDOW_ACCELERATORS[2],
        )?)
        .build()?;

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &settings_menu,
        ],
    )
}

#[tauri::command]
pub(crate) fn update_recent_files_menu(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let new_menu =
            build_app_menu(&app).map_err(|error| format!("Failed to build menu: {error}"))?;

        app.set_menu(new_menu)
            .map_err(|error| format!("Failed to set menu: {error}"))?;
    }

    #[cfg(not(target_os = "macos"))]
    let _ = app;

    Ok(())
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum SaveSettingsOutcome {
    WriteFailed {
        message: String,
    },
    MenuRefreshFailed {
        message: String,
        pinned_command_ids: Vec<String>,
    },
    Saved {
        pinned_command_ids: Vec<String>,
    },
}

fn save_settings_then_refresh_menu(
    write: impl FnOnce() -> Result<Vec<String>, String>,
    refresh: impl FnOnce() -> Result<(), String>,
) -> SaveSettingsOutcome {
    let pinned_command_ids = match write() {
        Ok(ids) => ids,
        Err(message) => return SaveSettingsOutcome::WriteFailed { message },
    };
    match refresh() {
        Ok(()) => SaveSettingsOutcome::Saved { pinned_command_ids },
        Err(message) => SaveSettingsOutcome::MenuRefreshFailed {
            message,
            pinned_command_ids,
        },
    }
}

#[tauri::command]
pub(crate) fn save_app_settings_and_update_menu(
    app: tauri::AppHandle,
    settings: settings::AppSettings,
) -> SaveSettingsOutcome {
    save_settings_then_refresh_menu(
        || settings::save_app_settings(settings),
        || {
            crate::mcp_bridge::sync_bridge_setting(&app, &settings::load_app_settings());
            reapply_app_menu(app)
        },
    )
}

#[cfg(test)]
mod settings_save_outcome_tests {
    use super::*;

    #[test]
    fn write_failure_cannot_refresh_the_menu() {
        let outcome = save_settings_then_refresh_menu(
            || Err("write denied".into()),
            || panic!("cannot refresh the menu after a failed write"),
        );
        assert_eq!(
            serde_json::to_value(outcome).unwrap(),
            serde_json::json!({ "status": "writeFailed", "message": "write denied" }),
        );
    }

    #[test]
    fn reports_menu_failure_after_commit_and_success_after_both_stages() {
        let written = std::cell::Cell::new(false);
        let outcome = save_settings_then_refresh_menu(
            || {
                written.set(true);
                Ok(vec!["file.save".into()])
            },
            || {
                assert!(written.get());
                Err("menu unavailable".into())
            },
        );
        assert_eq!(
            serde_json::to_value(outcome).unwrap(),
            serde_json::json!({
                "status": "menuRefreshFailed", "message": "menu unavailable",
                "pinnedCommandIds": ["file.save"]
            }),
        );
        assert_eq!(
            serde_json::to_value(save_settings_then_refresh_menu(|| Ok(vec![]), || Ok(())))
                .unwrap(),
            serde_json::json!({ "status": "saved", "pinnedCommandIds": [] }),
        );
    }
}

/// D-2：写入 View 菜单勾选态镜像并重建菜单（macOS）。
/// `mode` = `"focus"` / `"typewriter"`；`checked` 为 renderer 切换后的权威状态。
#[tauri::command]
pub(crate) fn set_mode_menu_checked(
    window: tauri::WebviewWindow,
    mode: String,
    checked: bool,
) -> Result<(), String> {
    if !crate::platform_contract::is_editor_webview(window.label()) {
        return Err("Only an editor window can publish editor mode.".into());
    }
    let app = window.app_handle();
    app.state::<ModeMenuState>()
        .apply(window.label(), &mode, checked)?;

    // 照抄 update_recent_files_menu 的重建惯用法：重建时 build_app_menu 读镜像状态应用 checked。
    #[cfg(target_os = "macos")]
    {
        if window.is_focused().unwrap_or(false) {
            reapply_app_menu(app.clone())?;
        }
    }

    Ok(())
}

/// LOW-3：按镜像状态重建菜单（菜单点击会自旋勾选；前端在 renderer ports 不可用时
/// 无法写镜像 → 本命令重建读回真实镜像，让原生勾选回退，避免误导性勾选悬置）。
#[tauri::command]
pub(crate) fn reapply_app_menu(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let new_menu =
            build_app_menu(&app).map_err(|error| format!("Failed to build menu: {error}"))?;
        app.set_menu(new_menu)
            .map_err(|error| format!("Failed to set menu: {error}"))?;
    }

    #[cfg(not(target_os = "macos"))]
    let _ = &app;

    Ok(())
}

#[cfg(target_os = "macos")]
fn check_menu_item(
    app: &tauri::AppHandle,
    id: &str,
    label: &str,
    accelerator: &str,
    checked: bool,
) -> tauri::Result<tauri::menu::CheckMenuItem<tauri::Wry>> {
    let builder = CheckMenuItemBuilder::with_id(id, label).checked(checked);
    // An explicitly cleared shortcut leaves the menu item available without an accelerator.
    if accelerator.is_empty() {
        builder.build(app)
    } else {
        builder.accelerator(accelerator).build(app)
    }
}

#[cfg(target_os = "macos")]
fn menu_item(
    app: &tauri::AppHandle,
    id: &str,
    label: &str,
    accelerator: &str,
) -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
    let builder = MenuItemBuilder::with_id(id, label);
    if accelerator.is_empty() {
        builder.build(app)
    } else {
        builder.accelerator(accelerator).build(app)
    }
}

#[cfg(target_os = "macos")]
fn menu_accelerator_for_shortcut(shortcut: &str) -> String {
    // 前端 keymap 使用 ProseMirror 风格的 Mod；Tauri 菜单加速键使用 CmdOrCtrl。
    shortcut.replace("Mod", "CmdOrCtrl").replace('-', "+")
}

/// 把「设置里解析出的键」映射成菜单加速键。
///
/// 显式解绑（持久化 `key: ""`，或历史数据里的纯空白串）返回空串：
/// `menu_item` / `check_menu_item` 见到空串就不挂加速键，**绝不回落到表内默认值**。
/// 否则用户在设置里解绑 ⌘S 之后，原生菜单仍显示并响应 ⌘S，解绑形同虚设。
///
/// 单独成函数是为了让「空串解绑」这条不变量能脱离 app data 目录做单测
/// （`settings::shortcut_key` 会读磁盘，测试环境里不可控）。
#[cfg(target_os = "macos")]
fn resolve_menu_accelerator(configured: &str) -> String {
    if configured.trim().is_empty() {
        String::new()
    } else {
        menu_accelerator_for_shortcut(configured)
    }
}

/// 设置驱动的菜单加速键：`(settings 快捷键 id, 内联默认值)`。
///
/// 仅在 macOS 编译：原生菜单本体（`build_app_menu`）与 `menu_accelerator_for_shortcut`
/// 均为 `cfg(target_os = "macos")`，故本表与两个取用函数一并按平台门控，
/// 否则在 Linux/Windows 构建里会成为未使用项而被 `-D warnings` 判错（CI 实测）。
/// 碰撞守卫测试同样限 macOS —— 加速键只在 macOS 菜单上真实生效。
///
/// **id 必须与 JS 侧真实快捷键/命令 id 同名**（如 `view.toggleSource` ↔ `defaults.ts` 行 id），
/// 否则 `settings::shortcut_key` 永远命中不到用户配置、只能走内联默认值（曾经的缺陷：
/// 用了 `view.focusMode` 而真实 id 是 `view.toggleFocusMode`）。
///
/// ⚠️ **碰撞判定必须大小写不敏感**：muda 解析加速键时对键名做 `to_uppercase()`
///（`muda/src/accelerator.rs` 的 `parse_code`，`"KEYT" | "T" => KeyT`），
/// 故 `Mod-Alt-T` 与 `Mod-Alt-t` 是**同一个** OS 级加速键，不能靠大小写区分。
/// 该表由 `menu_accelerator_collision_tests` 锁定两两不同。
#[cfg(target_os = "macos")]
const MENU_ACCELERATOR_SHORTCUTS: &[(&str, &str)] = &[
    // 文件三件套：与前端 `HOST_COMMAND_KEYMAPS` 的 `Mod-n` / `Mod-o` / `Mod-s` 同族。
    // 写成大写主键是为了与表中既有写法一致；muda 对键名 `to_uppercase()` 后匹配，
    // 故大小写不构成碰撞差异（见下方碰撞守卫）。
    ("file.new", "Mod-N"),
    ("file.open", "Mod-O"),
    ("file.save", "Mod-S"),
    ("file.saveAs", "Mod-Alt-S"),
    // 打开文件夹不用 Mod-Shift-O：那是有序列表的默认键，OS 级加速键会先抢走按键。
    ("file.openFolder", "Mod-Alt-O"),
    ("table.insert", "Mod-Alt-T"),
    ("view.toggleSource", "Mod-/"),
    ("view.toggleSidebarPrimary", "Mod-Shift-B"),
    ("view.toggleFocusMode", "Mod-Alt-f"),
    ("view.toggleTypewriterMode", "Mod-Alt-y"),
    ("settings.open", "Mod-,"),
];

#[cfg(target_os = "macos")]
const WINDOW_ACCELERATORS: [&str; 3] = ["CmdOrCtrl+Shift+N", "CmdOrCtrl+W", "CmdOrCtrl+Q"];

/// 取某菜单项的加速键：设置里若有同 id 配置则用用户键，否则用表内默认值。
/// 未登记 id 直接 panic（程序错误应当显式失败，不静默产出空加速键）。
#[cfg(target_os = "macos")]
fn shortcut_accelerator(id: &str) -> String {
    let fallback = MENU_ACCELERATOR_SHORTCUTS
        .iter()
        .find(|(candidate, _)| *candidate == id)
        .map(|(_, fallback)| *fallback)
        .unwrap_or_else(|| panic!("menu accelerator table is missing shortcut id: {id}"));
    let configured = resolve_menu_accelerator(&settings::shortcut_key(id, fallback));
    // Existing settings may contain a binding that predates the window shortcuts.
    // The native menu must reserve them even when those settings bypass the new UI.
    if WINDOW_ACCELERATORS.iter().any(|reserved| {
        let same = |value: &str| {
            let mut parts: Vec<_> = value.split('+').map(str::to_ascii_uppercase).collect();
            parts.sort_unstable();
            parts
        };
        same(reserved) == same(&configured)
    }) {
        String::new()
    } else {
        configured
    }
}
