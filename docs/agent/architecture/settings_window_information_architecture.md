# 设置窗口信息结构与字号契约

用途：记录桌面设置窗口的标题归属、分区/分组顺序与「字号」设置的跨模式行为，避免再次出现"同一标题画两遍"、常用排版项被低频项挤到下面、以及一个字号设置只对一种编辑模式生效。

## 标题归属（谁画「设置」）

| 表面 | 可见标题来源 | 骨架（`SettingsShell`）行为 |
| --- | --- | --- |
| 桌面独立设置窗口（macOS） | `AppWindowChrome.AppTitleBar`（overlay 标题栏）+ 原生窗口 title | 只渲染 `sr-only` 的 `h1#settings-shell-title`，无标题带、无 54px 占位 |
| 桌面独立设置窗口（Windows/Linux） | 系统原生标题栏；前端挂载时用 `getCurrentWindow().setTitle(t("settings.title"))` 跟随界面语言同步（`document.title` 不会自动同步） | 同上 |
| 桌面主窗口内嵌降级（`open_settings_window` 不可用时） | macOS/dev 预览由 `AppTitleBar` 承担；无自绘标题栏时由骨架自绘 | 由 `SettingsPage.showTitleHeader` 传入 `!isMacPlatform()` |
| Web / uTools 弹窗 | 无宿主窗口标题栏 | `variant="modal"` 默认自绘标题区（含 uTools 的 `headerExtra` 关闭按钮） |

约束：

- 同一窗口里可见的「设置」只能出现一次；页面区域的无障碍名称仍由 `h1#settings-shell-title` 提供（`section[aria-labelledby]`）。
- 窗口拖拽只由 `AppTitleBar`（`data-tauri-drag-region` + `startTitleBarDrag`）承担，骨架不再保留第二条拖拽带。
- 导航 `TabList` 的 `aria-label` 仍是「设置」，`TabPanel` 内各分组的 `h2` 继续提供标题导航。

## 分区与分组

导航固定 7 项、单行标签（桌面不传 `description`；Web/uTools 可按需保留第二行说明）：

`编辑器 · 外观 · 插件 · AI · 快捷键 · 软件更新 · 通用`

「编辑器」分区的分组顺序按使用频率排列（`packages/app-ui/src/components/settings/EditorSettingsPanel.tsx`）：

| 分组 | 内容 | 说明 |
| --- | --- | --- |
| 排版 | 字号、正文字体（含自定义）、代码字体（含自定义） | 字号在最上方；Web 端的「编辑模式」选择器保留在本组 |
| 显示与检查 | 代码块行号、行内格式标记、markdownlint 实时检查 + 一行提示 | 规范检查并入同一张卡片，没有独立的「规范检查」分组（文案键 `settings.editor.displayAndCheckTitle`：「显示与检查」） |
| 图片资源 | 图片资源目录 + 一行路径规则提示 | 原「图片设置」模块（键从 `settings.general.assets*` 迁到 `settings.editor.assets*`）；仅桌面端传入 `assetsDirectory` 时渲染 |
| 语音输入（仅 macOS 桌面端） | 长按正文听写开关、听写语言、触感反馈、权限与模型状态 | 桌面端通过 `EditorSettingsPanel` 的 `children` 注入 `DictationSettingsSection`，位于分组栈末尾；Web / uTools / Windows / Linux 不渲染 |

移动项去向：以上分组都仍在「编辑器」分区内，没有跨分区搬移；当前顺序为「排版 → 显示与检查 → 图片资源」，规范检查已并入「显示与检查」卡片，字号保持在排版组第一行；macOS 桌面端额外在分组栈末尾追加宿主注入的「语音输入」分组。

## 字号设置（原「所见即所得字号」）

- 设置键：`editor.wysiwygFontSize`（不改名、不新增键，历史配置直接复用）。
- 范围与默认值：`WYSIWYG_FONT_SIZE_MIN = 13`、`WYSIWYG_FONT_SIZE_MAX = 22`、默认 `17`（`packages/app-ui/src/themes/editor-fonts.ts`、`apps/desktop/src/app/settings/editor/defaults.ts`）。
- 命名：中英文案统一为「字号 / Font size」（`settings.appearance.fontSize`），不再声称只影响所见即所得。
- 生效链路：`theme.typography.fontSize` → `--theme-editor-font-size` → `.cm-md-editor .cm-scroller { font-size }`。源码模式只覆盖字体族与行高，不覆盖 `font-size`，因此两个模式共用同一个值；标题层级用 `em` 继承（H1 = 1.65em），代码字号用相对值，比例不变。
- 即时预览：设置窗口把 `editorSettingsDraft` 通过 `md-editor-app-editor-preview-changed` 广播给主窗口（`surface="main"` 的 coordinator 应用为 `previewEditor`），取消/关闭时发 `editor: null` 回滚到已保存值。
- 持久化：保存走 `saveAppSettings`（Tauri 配置文件 / localStorage 降级），加载时 `normalizeEditorDisplaySettings` 夹取范围；重新打开窗口或应用后仍使用已保存值。

### 数值步进控件（`SettingsNumberField`）

`packages/app-ui/src/components/settings/SettingsNumberField.tsx`，当前唯一消费者是字号：

- 中间 `role="spinbutton"` 文本输入（`inputMode="numeric"`），左右「− / +」按钮每次 1px，边界处禁用；
- 键入时保留本地草稿：空值、非法文本、越界值都不会写回设置草稿；只有区间内整数才即时预览；
- 失焦 / Enter / 点击字段外部（pointerdown）提交：夹取到 `[13, 22]` 并回落步进栅格；空值/非法值回退最近一次有效值。外部 pointerdown 提交是为了 WKWebView/Safari 点击按钮不让输入框失焦的路径（否则「输入越界值 → 直接点保存」会跳过夹取）；
- Esc 不在控件内处理：设置窗口/弹窗的 Esc 语义仍是关闭界面（保留既有行为，避免同一次按键既回滚草稿又丢掉其它分区未保存改动）；
- ArrowUp / ArrowDown 与按钮同语义；按钮与输入的可访问名称来自 i18n（`fontSize` / `fontSizeDecrease` / `fontSizeIncrease`）；
- 保存流程额外对 `editorSettingsDraft` 做一次 `normalizeEditorDisplaySettings`，避免任何临时草稿进入落盘。

## 修改入口

- 骨架与导航：`packages/app-ui/src/components/settings/SettingsShell.tsx`
- 编辑器分组与字号行：`packages/app-ui/src/components/settings/EditorSettingsPanel.tsx`
- 步进控件与样式令牌：`SettingsNumberField.tsx`、`settings-styles.ts`
- 桌面接线（标题自绘开关、保存规范化）：`apps/desktop/src/components/SettingsDialog.tsx`、`apps/desktop/src/app/SettingsWindowApp.tsx`、`apps/desktop/src/app/App.tsx`、`apps/desktop/src/app/controller/useSettingsController.ts`
- 文案：`packages/i18n/src/locales/{zh,zh-Hant,en,ja}.ts`

## 验收与护栏

- `apps/desktop/e2e/settings-window-layout.spec.ts`：单标题 + 无占位、7 个分区单行可达、窄窗口横向导航、深浅主题表面、字号输入/步进/边界/持久化。
- `apps/desktop/e2e/settings-font-size-editor.spec.ts`：保存后 `.cm-scroller` 的 computed font-size 即时变化、真实切换两种模式、reload 后保持、实时预览与回滚、标题 1.65em 比例、旧配置兼容。
- `packages/app-ui/tests/components/SettingsNumberField.test.ts`：控件级空值/非法/边界/键盘行为。
- `apps/desktop/tests/editor-font-preview.test.ts`：跨窗口预览会话的排序、门禁与回滚（未改动的既有护栏）。
