# 设置页分组层级规范（Settings Section Hierarchy）

用途：定义 Inkpoint 桌面 / Web / uTools 设置页「一级分组 → 组内字段」的视觉契约，说明 `packages/app-ui/src/components/settings/settings-styles.ts` 里各令牌的职责与不能改回的做法。改动设置页样式、新增设置分组或新增设置面板前先读本文，机器可读的事实来源是 `settings-styles.ts` 与 e2e `S-LAYOUT-5`。

- 状态：已实现（桌面设置七个分区 + Web 弹窗六个分区 + uTools 弹窗五个分区，共用同一套令牌）
- 问题起点：一级分组标题是 `14px / 400`，字段标签是 `13px / 600`——标题比字段还轻，设置页读起来像一片平铺字段
- 不改变：设置项集合、既有分组语义、分组顺序、保存行为、控件尺寸与点击区

## 令牌契约

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `settingsSectionTitleClassName` | `16px / 600` / `--theme-title` / `line-height 1.35` | 一级分组标题（`h2`）。与内容左边缘对齐，不加 margin |
| `settingsSubsectionTitleClassName` | `12px / 500` / `--theme-muted` | 组内小标题（MCP「连接」、快捷键分类等），必须明显轻于一级标题 |
| `settingsFieldLabelClassName` | `13px / 500` / `--theme-text` | 普通字段标签，比一级标题轻，保持可读与表单左列对齐 |
| `settingsDescriptionClassName` | `12px` / `--theme-muted` / `mt-1` | 帮助说明，贴着所属字段 |
| `settingsGroupStackClassName` | `grid gap-4` | 分组堆叠层的唯一间距来源 |
| `settingsModuleClassName` | `py-1` | 单个分组容器的纵向内边距，配合上面得出 24px 组间距离 |

## 间距契约（实测，浅色 1100×860）

- 上一组最后一项的控件/必要说明底部 → 下一组标题顶部：**24px**（`gap-4` 16px + 上下 `py-1` 各 4px）
- 分组标题底部 → 组内第一项顶部：**12px**（`mt-3` / `mb-3`），落在 8–12px 目标内
- 组内行距：排版 12px、显示 8px、规范 4px、图片 12px、AI 16px、插件 10px——**必须小于 24px 组间距离**
- 组间距离只允许从 `settingsGroupStackClassName` 改；不允许在分组容器或子分组上再叠 `mt-*` 制造「组间更大」

## 规则

1. **先分组、后字段**：一级分组标题必须比字段标签更大更重（16/600 vs 13/500），层级靠字号、字重和留白表达。
2. **组内小标题更轻**：分组内部已有子块时用 `settingsSubsectionTitleClassName`，不要把分组内所有标签一律加粗。
3. **有真实组才建组**：分组标题只加在语义上真实的一级分组上；单组短页（如「外观」「快捷键」）保留一个标题即可，不强行拆分。
4. **不引入装饰**：不新增卡片、分隔线、图标、徽章、渐变或阴影来表达分组；颜色只用既有 `--theme-*` 令牌。
5. **不缩小控件**：输入框、开关、步进按钮的尺寸与点击区不因层级调整而缩小。
6. **共享作用域**：令牌由 `app-ui/settings` 提供，桌面、Web、uTools 共用；改令牌前先确认三个宿主都不出现换行、溢出或层级反转。
7. **窄窗不靠 overflow 藏内容**：分组堆叠层的 `[&>*]:min-w-0` 让网格项可收缩（否则 `auto` 轨道被最小内容宽度撑宽），字段行统一用 `max-[760px]:grid-cols-1` 在窄窗单列、标签在控件上方；只允许内容面板纵向滚动，`scrollWidth` 必须等于 `clientWidth`。

## 各宿主的分辨率差异

- 桌面与 Web 的根字号是 16px，上表的 24px / 12px 按原值落地。
- `apps/utools/src/styles.css` 把 `:root` 设为 `font-size: 15px`（该端既有密度），Tailwind 的 rem 间距随之 ×0.9375：uTools 实测组间 **22.5px**、组内 **11.25px**、标题到首项 **11.25px**；标题与字段标签用像素值（`text-[16px]` / `text-[13px]`），仍为 16px/600 与 13px/500。这是宿主根字号缩放，不是宿主样式变体，令牌与比例保持一致。
- uTools 自己的 AI 面板（`UtoolsAiSettingsPanel`）不再维护本地近似令牌，直接引用这里的 `settingsSectionTitleClassName` / `settingsFieldLabelClassName` / `settingsDescriptionClassName`。

## 已知例外

- 字重：`unslop_desktop_ui_pass.md` 的「只用 400 和 500」对**界面正文**仍然有效；设置页一级分组标题是明确批准的例外，上限为 600，仅用于 `settingsSectionTitleClassName`。
- 组内 `10–16px` 的行距是各分组既有排版（插件卡片、AI 字段），本次不动，只保证它们全部小于组间 24px。
- 桌面插件页的「外部插件」是「插件管理」的同级分组（24px 组距），但仍由 `PluginSettingsPanel` 的 `children` 插槽渲染，功能（安装 / 启用 / 键位覆盖）完全保留。
- uTools 的输入框与按钮保持该端的 `h-8` / `rounded-lg` 尺寸，不用桌面端的 `30px` 控件高度；本次只统一字号层级与组间留白。

## 验收

- e2e `apps/desktop/e2e/settings-window-layout.spec.ts` 的 `S-LAYOUT-5`：断言分组标题 16px/600、与内容左边缘对齐、字段标签 13px 且字重低于标题、组间 24px 且大于组内行距；AI 页同样满足。
- 三端共享回归（改令牌前必须重跑）：桌面 `?window=settings`、Web `/playground/`（`Cmd+,`）与 uTools dev 入口逐页取「标题字号/字重、字段标签字号/字重/颜色、组间与组内距离、横向溢出」。基线：桌面 15 个、Web 11 个、uTools 7 个一级分组标题**全部 16px / 600**，组间 24px（uTools 22.5px 随 15px 根字号）。把任一宿主的取值单独收窄（如按 `variant` 分叉回 14px/400）都属于回归。
- 视觉实测：编辑器 / AI 页改前改后对比、浅色 / 深色 / 640px 窄窗口截图，用浏览器 e2e 模式的实际设置入口渲染后测量 `getComputedStyle` 与矩形，不拿静态 mockup 代替。
