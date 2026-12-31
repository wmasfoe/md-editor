# VMark 竞品分析与功能借鉴建议

> 用途：记录对竞品 VMark（vmark.app / `xiaolai/vmark`）的功能调研结论、可借鉴项、应拒绝项，以及落地时的架构边界归属，作为需求优先级调整的输入。
>
> 调研日期：2026-09-22
> 本项目实现状态复核：2026-11-18（2026-12-30 补记 PR #419 桌面端编辑锁状态），基于本次工作区代码；§3 和 §7.1 区分已实现能力与剩余缺口。竞品信息仍以原调研日期为准。
> **决策记录（opt-in 补记）**：本文档属 spec §12 列出的 opt-in 项（当时标注「未自动执行」），后经属主**显式批准执行**并落盘 —— 系主动选择性产出，非流程自动触发。
> 信息来源：`https://vmark.app/`、`https://github.com/xiaolai/vmark`（ISC License，已 shallow clone 通读 `website/guide/*.md` 全量产品文档 8853 行）与仓库 `src/` 结构
> 对照基线：[`markdown_editor_requirements.md`](./markdown_editor_requirements.md)、[`markdown_editor_task_priorities.md`](./markdown_editor_task_priorities.md)、[`markdown_editor_ai_feature_requirements.md`](./markdown_editor_ai_feature_requirements.md)、[`codemirror_renderer_migration_status.md`](../status/codemirror_renderer_migration_status.md)

---

## 1. 竞品概况

| 维度 | VMark | Inkpoint（本项目） |
|---|---|---|
| 一句话定位 | 纯文本工作台：人与 AI 协作读写同一批工件 | 面向技术写作者的 Typora 替代品 + MDX 组件 + AI 写作辅助 |
| 技术栈 | Tauri v2 + React 19 + **Tiptap(ProseMirror) + CodeMirror 6** | Tauri 2 + React 19 + **CodeMirror 6 单实例投影层** |
| 状态管理 | Zustand v5 | 自建 `core` 文档协议 |
| 许可 | ISC（宽松） | GPL-3.0-or-later |
| 热度 | 526 stars / 87 forks | — |
| 覆盖格式 | Markdown / YAML / JSON / TOML / Mermaid / SVG / HTML + 9 种代码查看格式 | Markdown / MDX |
| 平台 | macOS 主，Windows/Linux best-effort | macOS / Win / Linux / Web / Android / iOS / uTools |
| 开发方式 | **"vibe-coded"，只收 issue 不收 PR** | 常规开源协作 |

**结论先行**：VMark 与我们目标用户高度重合（技术写作者 + 中文/东亚语境 + 本地优先 + AI 辅助），且同为 Tauri + React 技术栈，是一份**高质量的产品设计参考**，但由于它是双编辑器架构且不接受外部 PR（实现由 AI 全量生成），**只应抄产品设计与交互契约，不应抄实现**。

---

## 2. 战略层判断：我们的架构护城河

VMark 的 WYSIWYG 用 Tiptap/ProseMirror、Source 用 CodeMirror 6，是**两个编辑器实例**。这带来一串必须自建的补丁能力，其文档里专章描述：

- **Undo Across Modes**：模式切换要记录 checkpoint，靠遍历跨模式 checkpoint 链来"近似"统一撤销。
- **Reading Position**：Rich Text 与 Source 各自记忆阅读位置，切 tab / 切模式 / 磁盘重载都要手工恢复。
- **Split View 的一致性保证**：右侧预览必须"就是 WYSIWYG 渲染器"以避免漂移。

而我们是**同一 CM6 `EditorView` + 投影层**，Markdown 源文本是唯一事实源，模式切换只切 decoration/交互策略（见 [`codemirror_renderer_migration_status.md`](../status/codemirror_renderer_migration_status.md) 中 history/selection/scroll 自动保持的验证记录）。

> **战略结论**：这三项补丁能力对我们是**零成本天然拥有**的。这是本项目最重要的架构护城河，**在借鉴任何功能时都不得引入第二个编辑器运行时或双向同步层**（与 `markdown_editor_requirements.md` §4.2 的既定决策一致）。同时可以把它写进对外宣传：单引擎同构 = 模式切换零漂移。

---

## 3. 功能差距盘点（我们当前真实状态）

已核查仓库代码，非宣传口径：

| 能力 | 我们现状 | VMark |
|---|---|---|
| 搜索替换 | ✅ 已有 `editor/src/wysiwyg/view/search-panel.ts` | ✅ 含正则/全词/计数 |
| 命令面板 | ✅ 已有（G007，`Cmd/Ctrl+K`） | ✅ `Mod+Shift+P`，含 when 过滤 |
| 最近文件 | ✅ 已有 `file-system/src/recent-files.ts` | ✅ |
| 大纲面板 | ✅ 已有（含当前标题高亮、滚动同步、点击跳转和文档内标题锚点跳转）；与正文内联 `[TOC]` 不是同一功能 | ✅ 另有过滤输入框 |
| GFM 可视化表格 | ✅ 已有（M3，就地编辑 + 增删行列 + 对齐） | ✅ 另有 Fit-to-width 列宽 |
| 图片粘贴 / 拖拽 | ✅ 已有（含 `paste-image` / `drop-image-listener`） | ✅ 另有右键菜单与尺寸显示 |
| 代码块 | ✅ 已有（M2，高亮/行号/复制/Tab 缩进） | ✅ |
| Frontmatter 面板 | ✅ 已有（M1-FM） | ✅ 折叠式 |
| 快捷键自定义 | ✅ 已有 `settings/shortcuts/keys.ts` | ✅ 全量可自定义 |
| **自动配对 + Tab 跳出** | ✅ 已完成：`wysiwyg/input/smart-pairs.ts` 选区包裹 + `tab-arbitration.ts`（支持括号与链接 Tab 跳出，代码块/行内代码保字面，空光标不自动补右括号以维持手感） | ✅ 含 CJK 括号 |
| **行/块操作**（移/复/删/并/排序） | ⚠️ 部分：已完成块移动、复制、删除及快捷键与占位守护；合并和排序已推迟，见 §4 的勘误 | ✅ 8 项行操作 |
| **Focus / Typewriter / 只读模式** | ✅ 已完成：Focus 模式（当前块高亮/余块淡化）与 Typewriter 模式（光标居中缓动）已完成；桌面端已有会话级文档编辑锁（标题栏「更多操作」菜单/解锁按钮或命令面板切换，锁定时通过 `EditorState.readOnly` + `EditorView.editable` 使当前文档全文只读，不持久化为跨会话设置）；移动端已有可切回编辑的阅读态，见 §7.1 | ✅ 三件套 |
| **Hot Exit / 会话恢复** | ✅ 已完成（v0.18.0，草稿自动暂存与启动恢复提示） | ✅ 全量含崩溃恢复 |
| **文档历史快照** | ✅ 已完成（v0.18.0，桌面快照存于应用数据目录 `md-editor/history/`，支持历史抽屉 Diff 与回滚） | ✅ JSONL 按日分组 |
| **CJK 排版规则** | ⚠️ 部分：除 CJK 友好强调和括号 Tab 跳出，已支持对选区补 Han/拉丁字母或数字间距，并按中文上下文全角化常见半角标点。[Inkpoint 已实现范围](#inkpoint-已实现范围)包含语法保护及预览应用契约；智能引号配对和光标处引号切换尚未覆盖。 | ✅ **20+ 规则，产品卖点** |
| **Markdown Lint + 链接检查** | ✅ 已完成（v0.18.0，markdownlint + 本地相对链接与锚点探针，⌥⇧L / ⌥⇧F）；批量修复包括减少多余连续空行 | ✅ 13 条规则 + M001/M002 |
| **导出 HTML / PDF** | ✅ 已完成：编译器提供独立/外链 HTML 两种结果，桌面入口保存独立 HTML；macOS 原生矢量分页 PDF 含标题书签，另支持富文本剪贴板复制。大文档导出截取限制见 §7.1 | ✅ 成熟产品设计 |
| **Source Peek 块级源码编辑** | ⚠️ 部分：HTML 块可通过双击 / 编辑按钮 / `Mod-Enter` 在文档流内展开源码；表格支持可视化单元格就地编辑，不会展开 GFM 源码；通用的“光标所在任意块按 `F5`”未做 | ✅ `F5` |
| **智能粘贴（HTML/Word→MD）** | ✅ 已完成（v0.20.0，`wysiwyg/input/smart-paste.ts`：turndown + GFM，仅在有结构的富文本上转换，IDE 与纯文本保持原样，Shift 粘贴纯文本，选区粘贴链接生成 Markdown 链接） | ✅ |
| **AI Genies（选区 AI 改写）** | ⚠️ 部分：已有多协议 AI、本地模型和内联建议；`ai.fixGrammar` 已支持选区纠错，无选区时处理当前行。通用选区润色/精简/自由提示词改写及 Spotlight、Quick Chips、Scope 循环、Prompt 历史未做 | ✅ 13 个 genie + Spotlight |
| **AI 后台建议** | ✅ 已有输入停止后防抖触发的后台建议和文档提炼；桌面独立开关默认关闭，开启后还需 AI 和 provider 就绪，远程请求可能包含当前文档内容 | — |
| **MCP 集成** | ⏸ 远期规划（第 6 批，需先完成跨平台分发打包尖刺） | ✅ 一键接入 6 个 AI CLI |
| 内联 `[TOC]` | ❌ 无：桌面 Chromium 测试页面输入后仍为文字，静态 HTML 渲染也保留字面量；侧栏大纲和 macOS PDF 书签已实现 | ✅ |
| 文本清理 / 孤儿图片清理 | ⚠️ 部分：`lint.fixAll` 可连同其他启用规则一起修复多余连续空行；尾随空格规则默认关闭。未找到独立的大小写转换、行排序、尾随空格清理命令或 assets 引用扫描 | ✅ |
| 大文件阈值策略 | ⚠️ 桌面打开路径未找到分级阈值；静态编译器默认超过 2 MiB 截取并附内容提示，该路径也用于 HTML/PDF 导出，适用范围待核对 | ✅ 1MB/5MB/50MB 分级 |
| 字体（拉丁/CJK/等宽分离）+ 缩放 | ⚠️ 有字体配置；2026-11-07 核实：快捷键清单中无缩放命令 | ✅ |
| 多光标（`Mod-D` 选下一处 / `Mod-Shift-L` 全选匹配） | ✅ 基础能力已有：`searchKeymap` 已装并开启 `allowMultipleSelections`；代码围栏感知未做。CM6 的纵向加光标默认键与桌面块移动快捷键冲突 | ✅ |
| 主题 | ✅ 5 款 | 6 款 |
| i18n | ✅ zh/en | 10 语言 |

---

## 4. 借鉴建议

优先级定义沿用 [`markdown_editor_task_priorities.md`](./markdown_editor_task_priorities.md) 的 P0/P1/P2 口径（P0 = 不做不能发版或会造成返工；P1 = 明显提升写作体验；P2 = 增强项）。

> 🔴 **【勘误 · 2026-09-22 · 需求确认及方案评审后】**
> 下列 §4.2–§4.4 是调研初稿，其中若干建议**已被属主明确否决或被代码事实证伪**，以本勘误为准：
>
> 1. **§4.2「自动配对 + Tab 跳出」**：属主**明确否决「空光标自动补右半括号」**（含 CJK 括号）——原话「这个千万不要做，编辑起来手感很恶心」。这与仓库既有产品决策一致（`wysiwyg/input/smart-pairs.ts` 注释：「空光标状态下不进行任何自动闭合干扰」）。**最终只保留 Tab 跳出**，且其语义改为「光标位于或紧邻括号对/link 节点时移到右边界之后」（**非空对也跳**、嵌套取最内层、link/图片当整体）。CJK 括号**不做自动闭合**，但**参与跳出配对**。
> 2. **§4.3「行操作」**：裸行语义会破坏 Markdown 结构，已改为**块操作**（复用既有 `block-move.ts`）；且「合并/排序」两项已推迟。
> 3. **§4.4「无干扰三件套」**：~~只读模式推迟到 1.5 批~~（**该结论已被后续实现取代**：PR #419 于 2026-12-29 加入桌面端会话级文档编辑锁，见 §3、§4.4 与 §7.1）；专注/打字机已落地，且实现采用**零 decoration 的 ViewPlugin 变体**（比本文原设想更安全）。
> 4. **本文遗漏的两个真实缺陷**（已修）：`acceptSuggestion` 缺 composing 门控；表格单元格 Tab 在 `flushCellCommit` **之后**才移动焦点（破坏零文本变更契约）。
> 5. **本文夸大的一处复用**：`link-projection.ts` 的 link range **无法**服务表格单元格内 link（`range-index.ts:410-418` 在 table 记录处停止下钻）。
> 6. **G006 视口过滤在生产是休眠的**（`projection-state.ts:185-197` probe 是有意 no-op），本文第 5 节若引用其性能收益需打折扣。

### S 级：立即做（高价值 / 低成本 / 强契合定位）

#### 4.1 CJK 排版规则（P0，杀手级差异化）

> **状态（2026-11-07）**：仅完成友好强调/删除线定界符解析与括号 Tab 跳出；规则引擎（间距、标点归一、引号配对、技术构造保护）未开始，见 §3。

VMark 靠"终于有一个懂中文排版的编辑器"出圈，官网首屏主卖点。我们目标用户**就是中文技术写作者**，这是必争之地。

- 能力：CJK-拉丁间距、全角/半角标点归一、弯直引号智能配对、`「」『』（）【】《》` 配对、技术构造保护（URL / 版本号 / 时间 / 小数不被误改）、光标处引号风格切换。
- **架构归属**：属于**编辑器语义/文档模型**，实现应落在 `packages/editor`（输入事务拦截 + 文本改写）或独立 `packages/cjk-format` 纯函数包（规则表 + 纯文本变换，便于单测与复用到导出链路）。**不属于 AI 层**。
- **复用优先**（AGENTS.md 第 2 条）：优先调研 `pangu.js` / `@lint-md/...` 等成熟开源分词间距方案；规则表本身需要我们自建，因为带"技术构造保护"。
- 规则必须**逐条可配置、默认开启可整体关闭**，且改写必须走可撤销事务（不能绕过 history）。

##### Inkpoint 已实现范围

`planCjkTypography` 只读取选区，且要求完整语法索引。当前规则是插入 Han/ASCII 字母或数字之间的空格，以及在 Han 语境中将常见半角标点改成全角。代码、链接目标、裸 URL、YAML、HTML 和 MDX 标签或属性等受保护，链接正文和可识别的 MDX children 仍可按规则处理。预览应用时验证原文与选区，过期则拒绝；有效计划一次事务提交。用例覆盖语法边界、过期计划与不完整语法索引。[规则测试](../../../packages/editor/tests/typography/cjk-typography.test.ts) · [事务端口测试](../../../packages/editor/tests/renderer/cjk-typography-ports.test.ts)

#### 4.2 自动配对 + Tab 跳出（P0）

- CM6 官方 `@codemirror/autocomplete` 的 `closeBrackets` 直接可用，**几乎零成本**。
- 需自建部分：CJK 括号规则表、"Tab 跳出右括号"、WYSIWYG 下格式标记（`**bold**`）的配对与跳出、**代码块/行内代码内必须禁用**（VMark 已踩过这个坑，代码里的括号必须保字面）。
- **架构归属**：`editor` 的 keymap/input handler 层。

#### 4.3 行操作命令集（P0）

移动行上/下、复制行、删除行、合并行、去空行、升/降序排序。
- 多为 CM6 现成命令（`moveLineUp/Down`、`copyLineDown`、`deleteLine`、`joinLines`）+ 少量自研（排序）。
- **必须接入既有命令注册表**（G007 的 `registry` + `listByPlacement`/`listAvailable`），自动获得命令面板入口 + 可自定义快捷键 + when 过滤。
- **架构归属**：`core` 的 Command 层。

#### 4.4 无干扰写作三件套：Focus / Typewriter / 只读（P1）

> **状态（2026-12-30）**：Focus、Typewriter 已完成；桌面端已有会话级文档编辑锁（PR #419）：可通过标题栏「更多操作」菜单/解锁按钮或命令面板（`file.lockEditing` / `file.unlockEditing`）锁定/解锁当前文档，锁定时通过 `EditorState.readOnly` + `EditorView.editable` 使全文只读，不持久化为跨会话设置；移动端有阅读态。

- **Focus Mode**：只保留当前块全透明、其余块降透明度。**我们是块级投影层，这个能力天然契合**（已有 block range model / `range-index.ts`，M3 表格已是块级 Widget），成本显著低于 VMark 在 ProseMirror 上的做法。
- **Typewriter Mode**：当前行垂直居中。CM6 `EditorView` scroll 控制即可，注意阈值防抖（VMark 明确提到"小阈值避免抖动"，这个坑要避开）。
- **Read-Only**（已实现为会话级文档编辑锁，见 §7.1）：`EditorState.readOnly` + `EditorView.editable` compartment，注意与我们既有的 `protectedRanges` 语义区分（只读是全文级，protected 是范围级）。
- **架构归属**：`editor` 视图状态；开关命令走 `core` Command 层。

#### 4.5 Hot Exit + 会话恢复（P1，"敢日常用"的信任基石）

> **状态（2026-11-08）**：草稿自动暂存与启动恢复提示已交付；下文是原竞品调研建议，不表示列举的所有会话状态均已实现。

- 保存：打开的 tab 与未保存内容、光标、撤销历史、UI 布局、窗口位置；崩溃后用周期性恢复快照；快照 7 天自动清理。
- **我们已有强基础**：`core` 的 LF 不可变快照 / generation / revision、`file-system` 的有序保存与 checkpoint、Tauri 的 `SaveCommitGate` + 原子写。**恢复链路可以复用同一套快照与确定性语义，不需要另起一套状态系统**。
- 注意与现有"关闭前提示未保存"的关系：Hot Exit 后仍保留 dirty 标记（VMark 的做法正确）。
- **架构归属**：`file-system`（持久化）+ `core`（快照语义）+ desktop 平台适配层（窗口/生命周期）。**不得把会话状态塞进 React 组件**（AGENTS.md 架构边界）。

#### 4.6 文档历史快照（P1）

> **状态（2026-11-08）**：历史快照、对比与回滚已交付，见 §7；下文保留原调研建议。

- 自动快照、按日分组、恢复（恢复前先存一份当前快照）、单条删除、只对已保存文档生效。
- 我们已有 JSONL/快照与原子写基础，边际成本低。
- **架构归属**：`file-system` 拥有历史存储与清理策略；`core` 提供"恢复为一次受控外部编辑"的入口（复用 external-edit port，天然可撤销）。

### A 级：纳入规划（中成本 / 明显差异化）

#### 4.7 AI Genies（P1，与我们 AI 路线完美同构）

> **状态（2026-11-08）**：suggestion 展示/接受/取消基础设施与选区语法纠错已实现；通用选区润色、精简、自由提示词改写及 Spotlight 等交互未做，见 §3。

VMark 的“选中文本 → `Mod+Y` Spotlight 选择器 → AI 改写 → 内联建议 → 接受/拒绝”，与我们已有的显式续写和选区语法纠错共用 suggestion 展示/接受/取消/失效能力。后续通用改写可在既有选区处理和 suggestion 交互上扩展，不应把现有纠错当作通用润色。

产品细节可直接吸收：
- Spotlight 单输入框，输入即过滤 name/description/category，无匹配时**降级为自由 prompt**；
- **Quick Chips**：选区场景下空输入时给出常用项（润色/精简/纠错/改写）；
- **两步提交**：自由 prompt 需 Enter 两次，防误触；
- **Scope 循环**：`Tab` 在 选区 → 块 → 文档 → 全部 之间循环；
- **Prompt 历史**：↑↓ 翻历史，`Ctrl+R` 打开可搜索历史，ghost text 预填最近匹配项；
- 处理态：思考指示 + 计时、`Esc` 取消、流式预览、Accept/Reject、错误 + Retry；
- 状态栏 AI 进度（转圈 + 计时 → Done 闪现 / 错误 + Retry）。

**架构归属（严格遵守 AGENTS.md 边界）**：
- `packages/ai` **只负责**：构造请求、调用模型、解析结果为结构化 suggestion，以及 provider 配置/失败分类。
- `packages/core` + `editor` **负责**：suggestion 的展示、接受、取消、失效、选区映射与换行语义。
- genie 模板（prompt 定义）应作为**编译期内置数据**放独立模块，不进 AI 请求层。

#### 4.8 Markdown Lint + 本地链接检查（P1）

对"开源文档维护者 / 博客作者"用户群价值极高，且**规则可直接复用成熟开源**（AGENTS.md 第 2 条）：调研 `markdownlint` 作为规则引擎，我们只做 CM6 诊断投影与导航。

VMark 的链接检查设计可直接抄（`link-check.md`）：
- 只查本地相对路径（外部 URL、fragment-only 跳过）；fragment 由单独规则比对本文档标题；
- 相对源文件目录解析，百分号解码后再查；
- **异步并行 + 按解析后路径去重**；**绝不在每次按键触发**（明确的显式触发）；
- **容错降级**：`fs.exists` 抛权限错时判 `error`（跳过）而非 `missing`——"宁可漏报不可误报"，与我们 fail-closed/fail-open 的既有取舍一致；
- WYSIWYG 下诊断**按块左边缘标记**（不做行内下划线），Source 下用 CM6 诊断下划线 + gutter；`F2`/`Shift+F2` 跳转。

**架构归属**：规则引擎在独立包；**本地文件存在性检查必须通过 `packages/file-system` 的能力边界**，不允许 lint 模块自己碰 fs。

#### 4.9 导出 HTML / PDF（P1，PRD v0.3 既有项）

> **状态（2026-11-08）**：桌面入口导出单个独立 HTML；编译器同时提供外链 HTML 结果。macOS 已通过 WebKit/PDFKit 原生导出 PDF 并生成书签；其他平台直接导出未内置原生引擎，可回退系统打印。下文是原调研建议，不表示每项均已实现。

吸收 VMark 的产品设计，减少我们试错：
- HTML 导出**同时产出两个文件**：`index.html`（外链 `assets/`）+ `standalone.html`（全内联），不做模式选择——直接消灭一个设置项；
- PDF 导出用**自己的导出对话框**（纸张 A4/Letter/A3/Legal、方向、页边距预设 + 可拖拽自定义、字号、行高、**拉丁与 CJK 字体分开**、样式预设、页码），并产出带可点击标题大纲的 PDF；系统打印（`Cmd+P`）是**另一条独立路径**；
- **Copy as HTML** 与 **Copy Format**（把 Markdown 语法写进 `text/plain`）两个小命令，成本极低但很实用。

**架构归属**：导出模块必须与编辑器核心解耦（PRD §5.7 的 `Exporter` 接口），主题样式复用 `app-ui` 的主题 token。PDF 建议复用 Tauri 的 print-to-PDF 或成熟开源排版引擎，不自研排版。

#### 4.10 Source Peek 块级源码编辑（P1，架构契合度最高）

> **状态（2026-11-08）**：HTML 块已支持原位展开源码，表格支持网格单元格编辑但不展开 GFM 源码；暂不做通用 `F5`。下文是通用化方案；其他块类型是否补做待产品判断，若补做应沿用各块已有的编辑事务与保护契约。

`F5` 在 WYSIWYG 下针对**光标所在块**打开源码编辑浮层，`Cmd+Enter` 保存、`Esc` 取消、可开实时预览。用于"修表格语法 / 调列表缩进"这类真实痛点。

对我们而言这块成本异常低：**我们已有精确 block range model（`range-index.ts` 持有 fenced/indented 精确 ranges + block status），M3 表格已实现"块级 Widget + 就地编辑 + 受保护 transaction 回写 GFM 源码"**，Source Peek 是同一套能力的通用化。

**架构归属**：`editor`（块定位 + 受保护回写）；浮层 UI 在 `app-ui`。可借鉴的边界：VMark 明确排除了已有专属编辑机制的块（代码块/图片/前端元数据/HTML 块/分割线）不走 Source Peek——这个排除表直接抄，避免重复交互。

#### 4.11 智能粘贴：HTML / Word → 干净 Markdown（P1）

真实场景：从网页、飞书、语雀、Word 搬内容。
- **复用开源**（AGENTS.md 第 2 条）：HTML→Markdown 用 `turndown`，不自研。
- 与我们已有的图片粘贴链路（`paste-image-listener.ts`）统一到同一个粘贴决策入口，注意**代码块内粘贴必须原样**（与 4.2 的禁用规则同源）。
- **架构归属**：粘贴策略属于编辑器交互语义（`editor` / `core` 命令），转换器为独立纯函数依赖。

#### 4.12 MCP 集成（P2，但战略价值高）

让 Claude Code / Codex CLI / Gemini CLI 直接读写**正在编辑的文档**，"人与 AI 读写同一批工件、无翻译层"是 VMark 的核心叙事，也是我们「AI 时代编辑器」定位的真正护城河。

- 做法参考：作为 **Tauri sidecar** 打包 MCP server（VMark 的 `server/mcp` 构建为 `cli.js` 作为 external binary），设置页 **一键安装**到各 AI CLI；
- **隐私边界**：只绑定 `127.0.0.1`，不落任何云端凭据，与我们「本地优先、无私有云端绑定」承诺一致；
- **风险提示**：VMark 的知识库功能因 sidecar 分发问题**至今没有任何发布版包含该 runtime**（文档明确写出这个坑）。MCP sidecar 的**跨平台打包与分发必须先做技术尖刺**，否则会重蹈覆辙。

**架构归属**：MCP 是**接入层**，只做协议适配与命令转发；文档语义、保存确定性、冲突处理仍由 `core` / `file-system` 拥有，MCP 写入必须走既有的受控外部编辑 port + 有序保存链路，**不得绕过 `SaveCommitGate`**。

### B 级：选择性吸收（小成本）

| 项 | 说明 | 归属 |
|---|---|---|
| 内联 `[TOC]` | 自生成目录、点击跳转、实时更新、导出保留 | renderer 投影 |
| 表格 Fit-to-width | 表格固定到编辑器宽度、列按内容比例分配；支持每表右键覆盖 | renderer 表格投影（M3 已有基础） |
| 文本清理 | 多余连续空行可通过 `lint.fixAll` 连同其他启用的规则一起修复；独立的尾随空格清理、大小写转换和行排序仍待评估 | core 命令 |
| 孤儿图片清理 | 扫描 assets 中未被引用的图片 | file-system |
| 大文件阈值 | >1MB 自动进源码模式、>5MB 二次确认、>50MB 拒绝 | file-system + 平台层 |
| 大纲过滤框 | 按标题文本过滤、保留祖先链 | app-ui |
| 字体缩放快捷键 | `Mod+=/-/0`，与设置项同一数值源，2px 步进 + 上下限 | app-ui 设置 |
| 阅读位置保持 | 切 tab / 切模式 / 磁盘重载后回到原位（光标优先） | core |
| 多光标增强 | `Mod+D` / `Mod+Shift+L` 已由 CM6 自带；仍需评估**代码围栏感知**，以及纵向加光标与桌面块移动的默认快捷键冲突 | renderer |
| Smart Select All | `Mod+A` 按容器逐级扩大（单元格→行→表→文档） | renderer |

---

## 5. 明确不借鉴（守住产品边界）

VMark 的定位已从「Markdown 编辑器」漂移成「通用纯文本工作台」。以下项**与我们「Typora-like 单文档写作 + MDX」定位冲突，建议明确拒绝**：

| 项 | 拒绝理由 |
|---|---|
| **Split View（源码 + 预览双栏）** | 我们 PRD §5.1/§5.6 **明确决策单视图、不采用双栏**。VMark 提供它是双编辑器架构的补救，我们单引擎同构无此需求 |
| **Schema-aware 预览**（GitHub Actions 工作流图、Cargo.toml/`package.json` 依赖树、JSON/YAML/TOML 树） | 超出 Markdown 编辑器定位，等于重做半个 IDE |
| **集成终端** | 超出定位，且是巨大的安全/维护面 |
| **知识库 / 双链 / 反链 / 关系图谱 / Slidev** | 进入 Obsidian 领地，与「单文档写作」定位冲突。VMark 该功能至今未在任何发布版可用 |
| **Coherence 溯源层**（记录每份 AI 生成读过哪些文档，上游变更时标记下游过期） | 概念很有价值，但极重：需要 revision ledger + 依赖边 + stale/diverged 判定 + waiver 语义。与我们文档模型边界冲突。**建议仅作远期观察，不进路线图** |
| **云图床原生上传** | **学 VMark 的拒绝理由**（`cloud-images.md` 是极佳的决策范文）：会引入凭据保管库、多 S3 兼容厂商差异长尾、与 PicGo/PicList 重复造轮子。我们已有 `ImageStorageProvider` 接口（PRD §5.5）**留扩展点即可**，默认本地 provider，云端交给成熟开源 |
| **多格式打开**（YAML/JSON/TOML/SVG/代码查看） | 同上，定位漂移。保留 `.md`/`.mdx`/`.txt` 即可 |

---

## 6. 反向借鉴：VMark 的坑

1. **双编辑器架构的隐性成本**：Tiptap + CM6 双运行时，导致必须自建「跨模式撤销」「阅读位置恢复」「预览不漂移」三套补丁。我们单 CM6 投影层天然无此问题——**借鉴功能时严禁引入第二个编辑器**。
2. **"vibe-coded / 只收 issue 不收 PR"**：实现由 AI 全量生成且不接受外部贡献，代码质量与可维护性存在未知风险。**只抄产品设计与交互契约，不抄代码**。
3. **Sidecar 分发陷阱**：知识库依赖的 content server 因打包/分发问题，至今所有发布版都没有，功能被迫藏在 Developer Mode 后面。我们要做 MCP sidecar 时，**必须先做跨平台打包分发尖刺再动手写功能**。
4. **产品定位漂移**：从 Markdown 编辑器一路扩到通用纯文本工作台，功能面急剧膨胀（165 个快捷键、13 个 genie、6 个面板）。提醒我们**克制**：每加一个功能先回答"是否仍服务于技术写作"。

---

## 7. 建议的落地顺序与推进现状

| 批次 | 内容 | 状态 | 说明 / 理由 |
|---|---|---|---|
| 第 1 批（手感） | 4.2 选区包裹/Tab 跳出 + 4.3 基础块操作 + 4.4 专注/打字机模式 | ✅ **首批已完成** | `smart-pairs`、`tab-arbitration`、块移动/复制/删除快捷键、Focus/Typewriter 已落地；空光标自动闭合已明确不做，合并/排序推迟 |
| 第 2 批（差异化） | 4.1 CJK 排版 + 4.10 块级就地源码编辑 | ⚠️ **部分完成** | CJK 已完成友好强调、括号 Tab 跳出和选区内的两类机械排版规则；HTML 块可原位编辑源码，表格支持可视化单元格编辑，暂无通用 `F5` |
| 第 3 批（信任） | 4.5 Hot Exit + 4.6 文档历史 | ✅ **已完成 (v0.18.0)** | 实现了异常退出草稿自动暂存、启动恢复提示 Banner，以及应用数据目录中的快照记录与 HistoryDrawer 抽屉对比、回滚 |
| 第 4 批（AI） | 4.7 AI 交互 / 改写建议系统 | ⚠️ **部分完成** | 已有续写、选区语法纠错、默认关闭的后台建议，以及**用户风格学习（写作偏好，v0.22.0）**；通用选区润色/精简/自由提示词改写及 Spotlight 未做。见 §7.1 |
| 第 5 批（专业） | 4.8 Lint/链接检查 + 4.9 导出 HTML/PDF | ✅ **基础能力已完成 (v0.18.0)** | 已有 markdownlint 和本地链接检查、独立 HTML、macOS 原生分页 PDF 及富文本剪贴板复制；编译器另提供外链 HTML 结果，桌面入口未同时导出两个文件 |
| 第 6 批（战略） | 4.12 MCP 集成 | ⏸ **远期规划** | 战略价值高但存在平台打包与分发风险，等待技术尖刺完成后推进 |
| 随手 | B 级小项 | 🔄 **持续穿插** | 穿插在各批次迭代中 |

---

### 7.1 剩余缺口与实现状态（2026-11-18 核对；2026-12-30 补记桌面端编辑锁）

本清单只记录**事实与证据**，不排优先级；优先级以 [`markdown_editor_task_priorities.md`](./markdown_editor_task_priorities.md) 为准，由属主决定。每一项的“证据”是核实时在源码中的搜索结果，不是推测。

**一、B 级小项（竞品分析 §4 已列，列出未覆盖的部分）**

| 项 | 证据与现状 | 备注 |
| --- | --- | --- |
| 字体缩放快捷键 `Mod-=` / `Mod-−` / `Mod-0` | `settings/shortcuts/defaults.ts` 的命令清单里没有缩放命令；字体大小只有设置项 | 需与设置项共用同一数值源 |
| 大纲过滤框 | `app-ui/src/components/OutlinePanel.tsx` 没有输入框 | 竞品要求保留祖先链 |
| 内联 `[TOC]` | 桌面 Chromium 测试页面与静态 HTML 渲染均保留字面量；侧栏大纲、手写标题锚点跳转和 macOS PDF 书签已存在 | 仍缺正文自动目录及导出行为；未验证第三方插件和原生 Tauri 窗口 |
| 大文件阈值（1MB 进源码模式 / 5MB 二次确认 / 50MB 拒绝） | 桌面打开路径未见分级阈值；[静态编译器](../../../packages/compiler/src/parser/tokenizer.ts)默认超过 2 MiB 截取并在内容中附提示，桌面 HTML/PDF 导出使用该编译路径 | 打开阈值及导出截取的适用范围需确认 |
| 文本清理（尾随空格 / 大小写 / 行排序） | [批量 lint 修复](../../../packages/editor/tests/lint/commands.test.ts)已覆盖多余连续空行，也会修复其他启用的规则；尾随空格规则默认关闭 | 独立清理命令仍待评估 |
| 孤儿图片清理 | 无 assets 引用扫描 | 必须走 `file-system` 能力边界 |
| 表格 Fit-to-width | `table` 相关代码无此概念（搜到的 `computeFitWidthScale` 属图片查看器） | M3 已有基础 |
| 多光标的**代码围栏感知** | `Mod-D` / `Mod-Shift-L` 已由 `searchKeymap` 提供，但围栏内外不区分 | CM6 已提供纵向加光标；默认键与桌面块移动冲突，需评估快捷键 |

> **已关闭缺口（不再列入缺口清单）**：桌面全文只读模式已由 PR #419 的会话级文档编辑锁覆盖（2026-12-29）：[document-lock-commands.ts](../../../apps/desktop/src/app/runtime/document-lock-commands.ts) 注册 `file.lockEditing` / `file.unlockEditing` 命令（命令面板可调，keywords 含 `read-only` / `锁定` / `只读`）；[EditorTitleBarControls.tsx](../../../apps/desktop/src/components/EditorTitleBarControls.tsx) 提供标题栏解锁按钮与「更多操作」菜单入口；锁定时经 [document-protocol.ts](../../../packages/editor/src/renderer/controller/document-protocol.ts) 的 `documentReadOnly` compartment 启用 `EditorState.readOnly` 与 `EditorView.editable`，并由 [document-state.ts](../../../packages/core/src/document-state.ts) 阻止本地/外部编辑；[移动端](../../../apps/mobile/core/src/App.tsx)已有可切换的阅读态。会话级、不持久化为跨会话设置，不是持久化的全文只读模式设置；旧勘误“推迟到 1.5 批”已被后续实现取代。

**二、路线图上的大项**

| 项 | 证据 | 备注 |
| --- | --- | --- |
| 更多官方 MDX 组件（LinkCard / Video / FileTree / Steps） | `packages/mdx-plugins/src/` 只有 `callout/` | 目前仅 `Callout` |
| MCP 集成 | 未开始 | 文档要求先做 sidecar 跨平台打包尖刺，再决定是否进路线图 |
| AI 静默检查 | 桌面已有后台建议与文档提炼，独立开关默认关闭；关闭后手动功能仍可用 | 用户主动开启后，远程 provider 可能收到当前文档内容，见 [AI 隐私要求](./markdown_editor_ai_feature_requirements.md) |
| 用户风格学习 / 历史文章索引 | ✅ **已实现（v0.22.0）**：`packages/ai/src/style/`（轻量画像领域）+ `@md-editor/ai/style-engine`（学习引擎）+ `apps/desktop/src-tauri/src/style_learning/`（Rust 扫描与存储）+ `apps/desktop/src/app/ai/style-learning/`（桌面协调器）；设置页 `StyleLearningSettings.tsx` + 文件树右键排除 | 仍**未**使用 `.aiignore`（有意为之：排除列表存应用数据目录、不写工作区）；历史文章只做风格样本扫描，不提供通用检索/索引。详见 [AI 需求 §8](./markdown_editor_ai_feature_requirements.md#8-用户风格学习写作偏好) |
| 云端图片上传 | 只有 `ImageStorageProvider` 扩展点 | 竞品分析建议交给 PicGo 等现成方案，不原生做 |
| 表格 M3-C：多单元格拖选 / 列宽调整 | `task_priorities` §6 记为“有成熟引擎后恢复” | 评估过无成熟引擎 |

**三、工程债**

| 项 | 证据 | 备注 |
| --- | --- | --- |
| S6 性能基线 | [首轮 CM6 实测](../status/codemirror_renderer_migration_status.md)已记录，仍缺跨环境重复及旧引擎同环境对照 | M6 收口进行中 |
| ~~能力清单漂移~~ | **已修复（2026-11-18）**：`s1-capability-inventory.ts` 曾把 `mdx.openComponentMenu` / `ai.continueWriting` / `ai.fixGrammar` 标 `typed-unsupported`，以及 4 个已迁移 surface 标 `removed-disabled`；现均改为 `retained` | 已新增两条语义断言防复发，详见 [迁移状态](../status/codemirror_renderer_migration_status.md) |
| 段落结尾无换行不渲染虚拟行 | 与“末尾没有空行就渲染”的期望不一致 | 详见状态文档“v0.20.0 交付与遗留” |
| IME / 原生菜单手测 | Chromium e2e 不能代表 Tauri 窗口 | v0.20.0 的虚拟空行未手测系统输入法 |

**四、已明确不做**（见 §5）：双栏 Split View、Schema 预览、集成终端、知识库 / 双链 / 图谱、Coherence 溯源层、云图床原生上传、多格式打开。

## 8. 待确认事项

1. **CJK 排版默认策略**：规则默认全开还是逐条默认开？改写是否需要"首次提示"？涉及写作习惯，建议按规则分组提供默认预设。
2. **文档历史的扩展策略**：桌面端当前存于应用数据目录下的 `md-editor/history/`，默认每个文档最多保留 100 条快照；是否需要额外的容量上限或调整清理策略仍待确认。
3. **MCP sidecar 的分发可行性**：需先出技术尖刺结论（各平台打包体积、签名、更新链路）再决定是否进路线图。
4. **其他平台的 PDF 导出**：macOS 已使用 WebKit/PDFKit 原生导出；其他平台目前可回退系统打印，是否需要原生直接导出仍待评估。
