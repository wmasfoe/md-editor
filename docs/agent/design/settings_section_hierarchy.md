# 设置页分组层级规范（Settings Section Hierarchy）

用途：定义 Inkpoint 设置页「一级分组 → 组内字段」的视觉契约，说明 `packages/app-ui/src/components/settings/settings-styles.ts` 里各令牌、`SettingsShell` 的宿主作用域变量，以及不能改回的做法。改动设置页样式、新增设置分组或新增设置面板前先读本文；机器可读的事实来源是 `settings-styles.ts` 与 e2e `S-LAYOUT-5`。

- 状态：已实现，**作用域限定在桌面设置（`variant="page"`）**
- 问题起点：桌面分组标题是 `14px / 400`，字段标签却是 `13px / 600`——标题比字段还轻，设置页读起来像一片平铺字段（用户截图为「设置 → 编辑器」）
- 确认范围：桌面七个分区。Web / uTools 的弹窗（`variant="modal"`）**保持改前外观**，不在本次确认范围内
- 不改变：设置项集合、既有分组语义、分组顺序、保存行为、控件尺寸与点击区

## 作用域机制（不要新增变体 API）

`SettingsShell` 按**已有的** `variant` 在设置外壳根节点写入层级 CSS 变量（`settingsHierarchyStyleForVariant`），子面板只消费变量：

| 变量 | `page`（桌面设置窗口 / 主窗口内嵌） | `modal`（Web / uTools 弹窗） |
| --- | --- | --- |
| `--settings-group-title-size` | `16px` | `0.875rem`（原 `text-sm`） |
| `--settings-group-title-weight` | `600` | `400` |
| `--settings-group-title-leading` | `1.35` | `1.4` |
| `--settings-field-label-weight` | `500` | `600` |
| `--settings-field-label-color` | `var(--theme-text)` | `var(--theme-title)` |
| `--settings-group-gap` | `16px` | `1.25rem`（原 `gap-5`） |

`modal` 的数值刻意用 rem 表达改前值，因此 Web（16px 根字号）与 uTools（15px 根字号）都落回各自改前的像素结果（uTools 标题 13.125px、组间 26.25px），无需为宿主写分支或额外 CSS 文件。

## 令牌契约

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `settingsSectionTitleClassName` | 字号/字重/行高取上面三个变量，颜色 `--theme-title` | 一级分组标题（`h2`），与内容左边缘对齐 |
| `settingsFieldLabelClassName` | `13px`，字重/颜色取上面两个变量 | 普通字段标签 |
| `settingsSubsectionTitleClassName` | `12px / 500` / `--theme-muted` | 组内小标题（目前只有桌面的 MCP「连接」） |
| `settingsDescriptionClassName` | `12px` / `--theme-muted` / `mt-1` | 帮助说明，贴着所属字段 |
| `settingsGroupStackClassName` | `grid gap-[var(--settings-group-gap)]` | 分组堆叠层的唯一间距来源 |
| `settingsModuleClassName` | `py-1` | 单个分组容器的纵向内边距，与组距相加得出组间距离 |

## 桌面间距契约（实测，浅色 1100×860）

- 上一组最后一项的控件/必要说明底部 → 下一组标题顶部：**24px**（`gap` 16px + 上下 `py-1` 各 4px）
- 分组标题底部 → 组内第一项顶部：**12px**（`mt-3` / `mb-3`），落在 8–12px 目标内
- 组内行距：排版 12px、显示 8px、规范 4px、图片 12px、AI 16px、插件 10px——必须小于 24px 组间距离
- 组间距离只允许从作用域变量（或 `settingsGroupStackClassName`）改；不允许在分组容器或子分组上再叠 `mt-*`

## 规则

1. **先分组、后字段（仅桌面）**：桌面分组标题必须比字段标签更大更重（16/600 vs 13/500）；Web / uTools 保持 14/400 vs 13/600。
2. **组内小标题更轻**：分组内部已有子块时用 `settingsSubsectionTitleClassName`，不要把分组内所有标签一律加粗。
3. **有真实组才建组**：分组标题只加在语义上真实的一级分组上；单组短页保留一个标题即可，不强行拆分。
4. **不引入装饰**：不新增卡片、分隔线、图标、徽章、渐变或阴影来表达分组；颜色只用既有 `--theme-*` 令牌。
5. **不缩小控件**：输入框、开关、步进按钮的尺寸与点击区不因层级调整而缩小（uTools 保留自己的 `h-8` 控件高度）。
6. **作用域不外扩**：新增宿主或新增弹窗形态时默认继承 `modal`，不要为某一端加专用样式类或分支标记。

## 已知例外

- 字重：`unslop_desktop_ui_pass.md` 的「只用 400 和 500」对界面正文仍然有效；**桌面**设置页一级分组标题是明确批准的例外，上限 600，仅用于 `settingsSectionTitleClassName` 的 `page` 取值。
- 桌面插件页的「外部插件」是「插件管理」的同级分组（24px 组距），但仍由 `PluginSettingsPanel` 的 `children` 插槽渲染，功能（安装 / 启用 / 键位覆盖）完全保留。

## 验收

- e2e `apps/desktop/e2e/settings-window-layout.spec.ts` 的 `S-LAYOUT-5`：断言桌面分组标题 16px/600、与内容左边缘对齐、字段标签 13px 且字重低于标题、组间 24px 且大于组内行距；AI 页同样满足。
- 作用域回归：同一套测量脚本对 Web 六个分区与 uTools 五个分区逐页取「标题字号/字重/行高、字段标签字号/字重/颜色、组间与组内距离、横向溢出」，与改前提交逐项一致（11/11 页无差异）。
- 视觉实测：编辑器 / AI 页改前改后对比、浅色 / 深色 / 640px 窄窗口截图，用浏览器 e2e 模式的实际桌面设置入口（`/?window=settings`）渲染后测量 `getComputedStyle` 与矩形，不拿静态 mockup 代替。
