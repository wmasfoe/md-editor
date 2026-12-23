# 设置页分组层级规范（Settings Section Hierarchy）

用途：定义 Inkpoint 设置页「一级分组 → 组内字段」的当前视觉契约，说明 `packages/app-ui/src/components/settings/settings-styles.ts` 里各令牌的职责与不能改回的做法。改动设置页样式、新增设置分组或新增设置面板前先读本文；机器可读的事实来源是 `settings-styles.ts`、根目录 `DESIGN.md` §5.4 与桌面 e2e `S-LAYOUT-5` / `S-FIELD-*`。

- 状态：已实现。当前契约为 **Apple Grouped Inset Card**：`13px / 600` 一级分组标题、1px 发丝线行分隔、`220px` 控件列、`<560px` 堆叠（当前落地范围为桌面设置七个分区与 Web / uTools 的共享面板；宿主自有旧分区见「已知例外」）
- 历史背景：见文末「历史背景（已废弃，仅存档）」；旧的平铺设置页、16px 标题、无卡片与 760px 断点已不再是契约
- 不改变：设置项集合、既有分组语义与顺序、保存行为

## 令牌契约

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `settingsGroupStackClassName` | `grid gap-4 [&>*]:min-w-0` | 分组堆叠层的唯一间距来源（16px 轨道）；`[&>*]:min-w-0` 防止网格项被最小内容宽度撑宽 |
| `settingsModuleClassName` | `py-1` | 单个一级分组容器的纵向内边距（4px），与 `gap-4` 合成 24px 组间距离 |
| `settingsSectionTitleClassName` | `13px / 600` / `--theme-title` / `line-height 1.35` / `mb-2`（8px）/ `ml-1`（4px） | 一级分组标题（`h2`）；相对卡片左边缘缩进 4px（e2e `S-LAYOUT-5` 断言 `title.left - card.left === 4`），下方 8px |
| `settingsDescriptionClassName` | `12px` / `--theme-muted` / `leading-normal` / `mb-2 ml-1 mt-0` | 分组标题下的辅助说明；与标题同样左缩进 4px，底部 8px |
| `settingsSubsectionTitleClassName` | `12px / 500` / `--theme-muted` / `line-height 1.45` | 组内小标题（MCP「连接」等分组内子块），必须明显轻于一级标题 |
| `settingsCardClassName` | `overflow-hidden rounded-xl`（12px）+ `--theme-card-bg` + `0 0 0 0.5px var(--theme-hairline)` 外环 + `0 1px 3px rgba(0,0,0,0.03)` 轻投影 | Apple Grouped Inset Card 容器；无硬边框 |
| `settingsRowDividerClassName` | 相邻行 `::before`：顶部、左右内缩 14px（`inset-x-3.5`）的 `1px` `--theme-hairline-soft` 发丝线 | 卡片内相邻行的唯一分隔；行间无 gap |
| `settingsRowClassName` | `flex min-h-[46px] items-center justify-between gap-3.5 px-3.5 py-2.5` + 行分隔线 | 紧凑交互行（开关、步进器、分段器、只读信息）；最小 46px 高 |
| `settingsFieldRowClassName` | 同 `settingsRowClassName` + `max-[560px]:flex-col max-[560px]:items-stretch max-[560px]:gap-2` | 带较宽输入 / 下拉的字段行；`<560px` 自动上下堆叠 |
| `settingsFieldLabelClassName` | `13px / 500` / `--theme-title` / `line-height 1.35` | 字段主标签；字重严格低于一级标题（500 < 600） |
| `settingsRowDescClassName` | `11.5px` / `--theme-muted` / `line-height 1.45` / `mt-0.5` | 字段行内次级说明，贴着所属字段 |
| `settingsFieldControlClassName` | `w-[220px] max-w-full shrink-0 max-[560px]:w-full` | 右侧控件列：固定 220px，`<560px` 铺满整行；只带宽度、不带任何 display 类 |
| `settingsInputClassName` / `settingsSmallButtonClassName` | `h-8`（32px）/ `rounded-lg` / `13px` | 输入框、下拉框、文本型小按钮的标准尺寸 |

控件高度：输入框 / 下拉框 / 小按钮 `h-8`（32px）；开关 `36×20px`（滑块 `16×16px`）；步进器数字输入 `h-7`（28px）位于 `p-0.5` 的胶囊槽内，外层合计 32px。

## 间距契约（桌面实测，浅色 1100×860）

- 上一组最后一项的控件 / 必要说明底部 → 下一组标题顶部：**24px**（`gap-4` 16px + 上下 `py-1` 各 4px）
- 分组标题底部 → 卡片顶部：无分组说明时 **8px**（标题 `mb-2`）；有说明时标题 → 说明 8px、说明 → 卡片 8px
- 卡片内行距：**0px**，相邻行紧贴，只靠左右内缩 14px 的 1px `--theme-hairline-soft` 发丝线分隔；每行最小 46px 高，内边距 `px-3.5 py-2.5`（14px / 10px）
- 字段行控件列：`≥560px` 固定 **220px**；`<560px` 随行堆叠为整行（行宽减 `px-3.5` 左右共 28px），行间距 `gap-2`（8px）
- 组间距离只允许从 `settingsGroupStackClassName` 改；不允许在分组容器或子分组上再叠 `mt-*` 制造「组间更大」

## 规则

1. **先分组、后字段**：一级分组标题 `13px / 600`，字段标签 `13px / 500`；两者同字号，层级靠 **600 > 500 的字重差 + 分组卡片与 24px 组间留白** 表达，禁止把分组标题缩回旧的 `14px / 400` / `16px / 600` 或靠加大字号破坏 13px 体系。
2. **组内小标题更轻**：分组内部已有子块时用 `settingsSubsectionTitleClassName`，不要把分组内所有标签一律加粗。
3. **有真实组才建组**：分组标题只加在语义上真实的一级分组上；单组短页（如「外观」「快捷键」）保留一个标题即可，不强行拆分。
4. **克制的 Apple Grouped Inset Card 装饰**：除「已知例外」列出的宿主自有分区外，一级分组必须包在 `settingsCardClassName`（`rounded-xl` + `--theme-card-bg` + `0.5px --theme-hairline` 外环与极弱投影）中，卡片内相邻行只用 `settingsRowDividerClassName` 的 1px `--theme-hairline-soft` 发丝线分隔（左右内缩 14px，不画通栏硬线）；不新增额外图标、徽章、渐变或第二层阴影，颜色只用既有 `--theme-*` 令牌。
5. **不缩小控件**：输入框 / 下拉框 / 小按钮保持 `h-8`（32px），开关保持 `36×20px`，步进控件维持 32px 槽高与点击区，行最小高度 46px；不要退回旧版 `h-[30px] rounded-[5px]` 强边框或缩小控件来换层级。
6. **共享作用域**：令牌由 `app-ui/settings` 提供，桌面、Web、uTools 共用；改令牌前先确认三个宿主都不出现换行、溢出或层级反转；宿主自有分区尚未迁移的旧写法见「已知例外」。
7. **窄窗不靠 overflow 藏内容**：分组堆叠层的 `[&>*]:min-w-0` 让网格项可收缩（否则 `auto` 轨道被最小内容宽度撑宽）；共享字段行统一用 `max-[560px]:flex-col max-[560px]:items-stretch max-[560px]:gap-2` 在 `<560px` 堆叠、标签在控件上方，控件列用 `max-[560px]:w-full` 铺满；只允许内容面板纵向滚动，`scrollWidth` 必须等于 `clientWidth`。`max-[760px]:grid-cols-1` 当前全仓仅剩桌面 `ExternalPluginCard` 的宿主自有旧写法，**不是共享字段行**，不得复制回来。
8. **控件列宽度只给容器**：`220px` 固定宽度只由 `settingsFieldControlClassName` 提供给右侧控件列容器，内部控件继续消费 `settingsInputClassName` 的 `w-full`。不要在控件上直接追加 `w-[220px]`：Tailwind 把 `w-full` 排在任意值宽度之后，同 specificity 下固定宽度会失效，控件会重新撑满整行并把中文标签压成一字一行。

## 各宿主的分辨率与迁移差异

- 桌面与 Web 的根字号是 16px，上表的 24px / 8px 按原值落地。
- `apps/utools/src/styles.css` 把 `:root` 设为 `font-size: 15px`（该端既有密度），Tailwind 的 rem 间距随之 ×0.9375：uTools 的组间距离为 **22.5px**（`gap-4` 15px + 上下 `py-1` 各 3.75px）、标题 `mb-2` 为 **7.5px**、左缩进 `ml-1` 为 **3.75px**；字号用像素值（`text-[13px]` / `text-[12px]`），仍为 13px / 600 与 13px / 500、说明 12px。这是宿主根字号缩放，不是宿主样式变体，令牌与比例保持一致。
- `WebAiSettingsPanel` 与 `UtoolsAiSettingsPanel` 已使用 `settingsCardClassName`、`settingsFieldRowClassName`、`settingsFieldLabelClassName`、`settingsFieldControlClassName`，落在共享 220px 控件列与 `<560px` 堆叠契约内，不再使用 `max-[760px]:grid-cols-1`；它们还直接引用 `settingsSectionTitleClassName` / `settingsDescriptionClassName` 等标题与说明令牌。`SettingsModal` 引用标题与说明令牌（字段标签由共享面板内部消费）；`WebSettingsDialog` 引用标题、说明与模块堆叠 / 按钮令牌（字段标签同样由共享面板内部消费）。它们都不再维护本地近似标题令牌。

## 已知例外

- 字重：`unslop_desktop_ui_pass.md` 的「只用 400 和 500」对**界面正文**仍然有效；设置页一级分组标题是明确批准的例外，上限为 600，仅用于 `settingsSectionTitleClassName`。
- 插件管理：官方插件以独立插件卡片列表（`PluginCard`，`gap-2.5` = 10px）呈现，不是单张 Grouped Inset Card；组内卡片间距仍必须小于 24px 组间距离。
- 桌面「外部插件」是「插件管理」的同级分组（24px 组距），仍由 `PluginSettingsPanel` 的 `children` 插槽渲染，功能（安装 / 启用 / 键位覆盖）完全保留；其内部卡片与定制控件行沿用宿主既有写法。
- 快捷键录制 / 速查行：`ShortcutSettingsPanel` 的「输入框 + 重置按钮」控件列使用内联 `w-[240px]`（而非 `settingsFieldControlClassName` 的 220px），但仍遵循 `settingsFieldRowClassName` 的 `<560px` 堆叠与整行铺满。
- 宿主自有分区尚未迁移为 Grouped Inset Card：Web 弹窗的「文档输出 / 重置演示」区与 uTools 的「uTools 全局快捷键」说明页只共用标题 / 说明 / 模块堆叠令牌（Web「文档输出」的按钮使用 `settingsSmallButtonClassName`，「重置演示」使用内联 danger 样式），未包卡片也不使用共享字段行；它们不在共享 220px 控件列与 `<560px` 堆叠契约内，不要用它们反推共享字段行的断点。

## 验收

- 桌面 e2e `apps/desktop/e2e/settings-window-layout.spec.ts`：
  - `S-LAYOUT-5`：断言分组标题 `13px / 600`、相对卡片左缩进 4px、字段标签 `13px / 500` 且字重低于标题；卡片圆角 12px、背景非透明、shadow 含 `0.5px` 发丝外环（实现 token 为 `--theme-card-bg` + `--theme-hairline`）；组内行最小 46px、行间距 0、1px 发丝分隔线（左右内缩 14px、alpha ≤ 0.08）；编辑器页组间 24px，AI 页同样满足 Grouped Inset Card 且组间 ≥16px。
  - `S-FIELD-1`：`1100 / 900 / 760` 宽度下固定控件列统一 220px（±1px），字段标签全部单行；外观页控件列 `display: grid`、行间距 8px。
  - `S-FIELD-2`：`1100 / 760`（≥560px）下 7 个设置页的字段行标签都不被压窄，且字段行总数 ≥10。
  - `S-FIELD-3`：`520px`（<560px）下 7 个设置页横向溢出 ≤0，编辑器「正文字体」控件列随行堆叠并铺满（行宽 − 28px 内边距）。
- Web 回归 `apps/web/tests/components/settings-modal-layout.spec.ts` 的 `S-MODAL-5` / `S-MODAL-6`：共享字段行在 `1280 / 760` 下单行且控件宽度满足 220px 契约（断言范围 219–260px）；`1280 / 760`（≥560px）下各页标签不被压窄，字段行总数 ≥8。
- 三端共享回归（改令牌前必须重跑）：桌面 `?window=settings`、Web `/playground/`（`Cmd+,`）与 uTools dev 入口逐页检查「标题字号 / 字重、字段标签字号 / 字重 / 颜色、组间距离、横向溢出」；任何宿主单独分叉回旧字号（如按 `variant` 分叉回 14px / 400）或把共享字段行改回 `max-[760px]:grid-cols-1` 都属于回归。
- 视觉实测：浅色 / 深色与窄窗口（含 `<560px`）截图，用浏览器 e2e 模式的实际设置入口渲染后测量 `getComputedStyle` 与矩形，不拿静态 mockup 代替。

## 历史背景（已废弃，仅存档）

以下内容记录本文档被 #350（Paper & Ink 重设计）与 #353（字段行控件列修复）改变前的旧契约，**已全部失效，不要据此实现或验收**：

- 旧版平铺设置页：一级分组标题从 `14px / 400` 起家，后续曾调整为 `16px / 600`、与内容左边缘对齐且无 margin；字段标签 `13px / 500`；说明 `12px` 带 `mt-1`；标题到首项 12px；各组行距 4–16px。
- 旧版规则曾要求「不引入卡片、分隔线、图标、徽章、渐变或阴影」来表达分组；当前契约改为 Apple Grouped Inset Card + 1px 内缩发丝线行分隔。
- 旧版窄窗规则曾要求共享字段行用 `max-[760px]:grid-cols-1` 单列；当前共享字段行在 `<560px` 堆叠、控件列固定 220px，`max-[760px]:grid-cols-1` 仅剩桌面 `ExternalPluginCard` 的宿主自有旧写法。
- 旧版控件高度记载为桌面 30px；当前输入框 / 下拉框 / 小按钮为 `h-8`（32px），开关 36×20px。

## 渐进披露（非 AI 五页，2026-12-22）

适用范围：Desktop / Web / uTools 的非 AI 设置页（编辑器、外观、插件、快捷键、软件更新；Web / uTools 按平台能力提供其中可用页）。AI 页与通用页不在本节范围内。

- **共享折叠**：`packages/app-ui/src/components/settings/SettingsDisclosure.tsx` + `packages/app-ui/styles/tailwind-sources.css` 的 `.ink-disclosure`。只动画 `grid-template-rows: 0fr ↔ 1fr`（展开 `200ms`、收起 `160ms`，统一 `--motion-ease-panel`；内层 `overflow: hidden` 淡入延迟 `35ms`），行分隔线挂在折叠外层随 `overflow: hidden` 一起收起；收起时内层 `inert` + `aria-hidden`，展开即时解除；`prefers-reduced-motion: reduce` 下瞬切。三个宿主 `:root` 均声明 `--motion-ease-panel` / `--motion-ease-out`。
- **快捷键面板**（三端共享 `ShortcutSettingsPanel`）：四类唯一归类（文档与视图 / 文本格式 / 段落与插入 / AI 与听写），隐藏空组；整页实际条数 `≤12` 全部展开，否则默认仅首个非空组展开。组头右侧 `tabular-nums` 显示总数与非零已改数；默认键仅改过时显示。顶部搜索支持功能名与快捷键（平台符号与按键名均可），**以当前展示的草稿键为准**（未保存修改立即生效，旧保存键不再误中；逗号 / 减号 / 加号 / 竖线 / 斜杠等标点主键保留为独立 token，`Mod-,` 与 `Command+,` / `⌘,` 等价可搜），实时只展开命中组，空结果提示，清空（含 Esc 拦截优先）恢复搜索前展开状态；搜索期间只保留单项恢复，非搜索显示「已改 N 项 + 重置全部」，多项重置经 `ConfirmActionDialog` 确认；只读端不出现重置入口。录制输入框与输入法组字受保护，Esc 不误关设置。`useSettingsEscape` 保留保存确认框优先，并在关闭前咨询共享搜索拦截器。
- **编辑器**：规范检查并入「显示与检查」；图片资源目录直显。macOS 语音输入关闭时折叠语言 / 触感 / 状态，开启或授权 / 下载错误时展开（`DictationSettingsSection`）；用户显式发起的「允许 / 重试 / 换语言」权限检查进行中（checking）保持展开并标记 `aria-busy`，与初始化被动探测（保持收起）区分。
- **外观**：浅色 / 深色只显示对应主题行，跟随系统显示两行；自定义 CSS 跟随所属主题行，切换只隐藏不改值。
- **更新**：关闭自动检测只收起自动下载行并保留原偏好；关闭期间 `useAppUpdates` 不触发自动下载；`normalizeUpdateSettings` 不再把自动下载写成 false。
- **插件**：内置四卡直显，移除官方徽标、技术标签与「敬请期待」空占位；每卡一个语法示例、简洁描述与可访问 `role="switch"`；`markdown.directive` 中文显示名为「提示卡片」，示例使用 `:::info`，ID 与功能不变。桌面外部插件已装 / 不可读列表优先直显，安装区默认折叠（仓库、浏览目录与信任说明），目录结果或安装错误自动展开且组头仍可折叠；无已装只显示安装入口。插件管理错误（开关 / 移除 / 更新 / 快捷键 / 状态监听）就地显示在管理区，与安装错误分离，不展开安装区。
- **验收**：单测 `packages/app-ui/tests/components/{SettingsDisclosure,ShortcutSettingsPanel,EditorAndPluginSettings,AppearanceSettingsPanel}.test.ts`、`shortcut-settings-model.test.ts`、`settings-escape.test.ts`；桌面 `tests/components/{update-settings-panel,external-plugin-settings-disclosure,dictation-settings-section}.test.*`、`tests/app/settings/updates/normalize.test.ts`、`tests/app/updates/use-app-updates.test.ts`；Web / uTools 各自有 `web-settings-shortcuts.test.ts` / `settings-shortcuts.test.ts`。浏览器实测：桌面 `e2e/settings-progressive-disclosure.spec.ts`、Web `tests/components/settings-progressive-disclosure.spec.ts`、uTools `tests/settings-progressive-disclosure.e2e.ts`（`pnpm --filter @md-editor/utools test:browser:settings`）。
