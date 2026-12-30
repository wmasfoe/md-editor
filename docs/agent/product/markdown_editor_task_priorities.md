# AI Markdown 编辑器任务优先级

> 包名变更（历史说明）：文中的 `@md-editor/mdx-component-registry` 已在 PR `feature/github-external-plugins`（提交 `aa781d1`）中删除；公共 MDX 契约现位于 `@md-editor/shared/mdx`（原 `@md-editor/plugin-sdk/mdx`，为让 `core` 保持无头而迁至 shared），注册表实现位于 `@md-editor/plugin-host/mdx`，详见 [GitHub 外部插件](../architecture/github_external_plugins.md)。本文其余内容保留为历史资料，不再随包名变更修改。

## 1. 文档用途

本文用于记录当前确认的任务列表、优先级和阶段边界，作为后续拆分 PRD、技术方案和执行任务时的优先级依据。

CM6 迁移顺序和实时进度分别以 [`custom_markdown_renderer_architecture.md`](../architecture/custom_markdown_renderer_architecture.md) 与 [`codemirror_renderer_migration_status.md`](../status/codemirror_renderer_migration_status.md) 为准。本文件保留已经完成的 v0.1 历史项，但不再把 Milkdown 或第三方插件作为未来目标。

当前结论：

- v0.1 目标是用户真的可以日常写 Markdown 的最小产品，不是纯技术原型。
- 内置能力通过明确的 feature / command / keymap 边界接入，但不建设第三方插件运行时。
- MDX 只支持官方内置组件；未知源码必须保真，官方 `Callout` 用于真实渲染和原子选择验证。
- WYSIWYG 与源码模式统一使用 CM6，不维护 Milkdown / CM6 双运行时。
- 可以发布记录明确缺口的 beta，但文档状态必须与代码和验证证据同步。

## 2. 优先级定义

### P0

没有它就不能发布 v0.1，或者缺失后会导致后续插件 / MDX 架构返工。

### P1

明显影响技术写作体验，建议在 v0.1 后半段或 v0.2 补齐，但不应阻塞最小写作闭环。

### P2

产品增强或远期能力，不阻塞第一版。

## 3. P0：v0.1 必做

| 任务 | 目标 |
|---|---|
| 项目骨架 | Tauri + React + TypeScript + Vite + monorepo 基础结构 |
| EditorRuntime 封装 | App 层不直接依赖具体编辑器引擎，统一编辑器生命周期、内容读写、事件和命令入口 |
| Feature 插件接口 | 提供编译期 `FeatureRegistry`，所有内置功能都通过 feature 注册 |
| Command / Keymap 注册接口 | 为后续插件、MDX 组件和 AI 功能预留统一命令与快捷键入口 |
| Markdown WYSIWYG 基础编辑 | 支持标题、段落、列表、引用、粗体、斜体、链接、分割线等日常写作能力 |
| 文件生命周期 | 新建、打开 `.md`、保存、另存为、dirty 状态、关闭前提示 |
| 原子保存策略 | 避免保存失败破坏原文件 |
| Source Mode | 与 WYSIWYG 复用同一 CM6 EditorView、history、selection 和 scroll |
| 内容同步模型 | CM6 文本是活动编辑事实源，`DocumentState.rawMarkdown` 是持久化和订阅镜像 |
| Markdown 保真测试 | round-trip fixtures 覆盖基础 Markdown、代码块、Frontmatter、HTML/raw block |
| Frontmatter raw 支持 | WYSIWYG 显示可编辑 YAML 元数据面板，Source Mode 显示完整原始 YAML |
| 大纲目录 | 解析 Markdown h1-h6 标题，生成目录并支持点击跳转 |
| 图片粘贴 | 已保存文档粘贴图片时写入同级 `assets`，插入相对路径 |
| MDX 接入接口 | 复用 `mdx-component-registry` metadata 和 `mdx-plugins` 官方组件 map |
| MDX raw 保真 | 未知 MDX / JSX 不丢源码；官方组件真实渲染、原子选择和整块删除 |
| 扩展边界 | 只支持内置编译期 feature 和官方 MDX 组件，不支持 npm 插件、本地插件目录和插件市场 |

## 4. P1：v0.1 后半段 / v0.2 优先

| 任务 | 状态 | 目标 |
|---|---|---|
| 代码块增强 | 部分完成 | WYSIWYG 已有轻量级基础高亮和语言输入；更完整的语言覆盖和主题化仍待增强 |
| 代码块内编辑体验 | 部分完成 | 已支持 Tab 缩进、复制按钮；复杂 selection 保持和更多编辑细节仍可增强 |
| 大纲增强 | 部分完成 | 当前标题高亮、滚动同步已接入；长文档性能优化仍待增强 |
| 图片增强 | 已完成 | 拖拽图片、自定义命名、重复文件处理——拖放入口 `apps/desktop/src/app/events/drop-image-listener.ts`（`getDroppedImage`）；命名与去重 `apps/desktop/src-tauri/src/file_commands/assets.rs`（`next_image_path` 用 `preferred_name` 消毒后加 `-N` 后缀避碰撞） |
| ImageStorageProvider 接口 | 已完成 | 接口 `packages/file-system/src/index.ts:115`，本地实现 `createLocalAssetsImageStorageProvider`（`apps/desktop/src/desktop/file-adapter.ts:111`），后续自定义目录/云端上传可直接新增 provider |
| 最近文件 | 已完成 | `packages/file-system/src/recent-files.ts`（add/remove/move + 上限裁剪）与 `apps/desktop/src/app/controller/recent-files-store.ts`（Tauri 原生菜单后端）；文件移动经 `file-tree-store.ts` 调 `recentFilesStore.move` 同步 |
| 官方 MDX 组件最小切片 | 已完成 | `Callout` 已过 registry、AST range、真实渲染、原子选择、后代交互拦截与错误占位全链路（M4/G005，2026-08-04 验证）；实现见 `packages/mdx-plugins/src/callout/` |
| 错误提示体系 | 部分完成 | 文件操作已有顶部错误提示并接入 Sentry（0.11.0，默认开、可关、过滤文档内容）；解析失败、模式切换失败等仍缺更完整的用户提示 |
| 基础主题 | 已完成 | 主题模式 system/light/dark（`apps/desktop/src/components/settings/AppearanceSettingsPanel.tsx`）+ 每档自定义 CSS 与内置主题选项（`apps/desktop/src/app/settings/theme-css.ts`、`ThemeCssPicker.tsx`） |
| 用户风格学习 | 已完成 | 从当前工作区学习写作习惯，本地 Standard 模型分析、画像只存本机；独立开关默认关闭，排除列表存应用数据目录（不使用 `.aiignore`、不写入工作区）。实现落点 `packages/ai/src/style/` + `apps/desktop/src-tauri/src/style_learning/` + `apps/desktop/src/app/ai/style-learning/`，详见 [AI 需求 §8](./markdown_editor_ai_feature_requirements.md#8-用户风格学习写作偏好) |

## 4.1 已完成的 v0.1 打磨项

记录日期：2026-06-17

- 文件树新建空文件夹后会继续显示在树中；空目录不再被 Markdown/图片过滤规则误隐藏。
- 文件树目录折叠状态按 workspace 持久化，重新打开同一目录时恢复上次展开/折叠状态。
- 大纲支持当前标题高亮，并跟随 Source Mode / WYSIWYG 编辑区滚动同步。
- WYSIWYG fenced code block 接入轻量级 decoration 高亮，不改写文档内容，覆盖常见 JS/TS/JSON/YAML/Shell/CSS/HTML token。
- WYSIWYG code block 支持复制按钮、Tab 缩进，以及右下角语言输入；语言模糊匹配只作为提示，最终以用户输入为准。

## 4.2 P1 状态核对记录

记录日期：2026-10-22（本次核对的证据均为 main 分支代码事实，不是目标描述）

本次核对把上表中 5 条与实际代码对齐：图片增强、ImageStorageProvider、最近文件、官方 MDX 组件最小切片与基础主题均已完成。核对方式与落点：

| 条目 | 核对依据 |
|---|---|
| 图片增强（拖放/命名/去重） | `apps/desktop/src/lib/paste-image.ts` 的 `getDroppedImage`；Rust `next_image_path` |
| ImageStorageProvider | `packages/file-system/src/index.ts` 接口 + `file-adapter.ts` 本地实现 |
| 最近文件 | `packages/file-system/src/recent-files.ts` + `recent-files-store.ts`（含 move/remove/原生菜单） |
| MDX 最小切片 | `packages/mdx-plugins/src/callout/`；验证记录见迁移状态文档 M4/G005 |
| 基础主题 | `AppearanceSettingsPanel.tsx` 模式选项 + `theme-css.ts` 分档 CSS |

同一条**代码与能力清单漂移**已于 2026-11-18 修复：`ai.continueWriting`（连同 `mdx.openComponentMenu`、`ai.fixGrammar`）在能力清单中已改为 `retained`，并新增语义断言防复发。详情见 [`codemirror_renderer_migration_status.md`](../status/codemirror_renderer_migration_status.md) 的「当前 Beta 已知缺口」。

## 5. P2：v0.3+

| 任务 | 目标 |
|---|---|
| HTML 导出 | 已实现：独立 HTML 导出，处理主题与图片资源；现状见[竞品分析](./vmark_competitive_analysis.md) |
| PDF 导出 | 已实现：macOS 原生分页 PDF 导出及标题书签；现状见[竞品分析](./vmark_competitive_analysis.md) |
| 更多官方 MDX 组件 | LinkCard、Video、FileTree、Steps 等 |
| 图片自定义目录 | 用户可配置 assets 目录和命名规则 |
| 云端图片上传 | 用户通过自定义 provider 接入云端存储 |
| AI 显式续写 | 已实现：Ghost text、Tab 接受、Esc 取消 |
| AI 静默检查 | 桌面后台建议与文档提炼共用独立开关，默认关闭；手动纠错和续写不受此开关影响 |

## 6. CM6 迁移里程碑

本节只给出产品级摘要，具体 Go/No-Go、测试和 beta 规则以 CM6 架构文档为准。

### M0：CM6 单编辑器主链路

- 单一 `EditorView`、`DocumentState` 同步和模式 `StateField`
- 打开、编辑、保存、LF、history、selection 和 scroll smoke
- Desktop 切换到 CM6，删除 Milkdown 编辑器路径和产品依赖
- 达到最小门槛后允许发布明确标注缺口的 beta

### M1-M4：可视化编辑能力

- M1：CommonMark / GFM、链接、图片、列表、Frontmatter 和选区语义
- M2：代码块语言、高亮、行号、复制和直接编辑
- M3：标准 GFM 表格结构化编辑
  - **M3-A（已完成，2026-08-01）**：range-index 收集 `MarkdownTableBlockMetadata`（header / delimiter / body / 对齐 / 列数 / 行数 / leading-pipes / per-line fingerprint），`tables` feature 接入 projection-state，delimiter row 进入 protected / atomic，行级 decoration 区分 header / delimiter / body；6 fixture + 12 新增测试全绿。M3-A 仍不暴露 cell 投影、对齐切换、tab 跳格、toolbar 与结构化 cell 编辑。
  - **M3-B（已完成，2026-08-02 升级为可编辑版，取代原只读方案；同日第二阶段按用户三项决策打磨、第三阶段补齐缺口）**：S4 引擎评估无成熟开源方案（`codemirror-markdown-tables` 0 stars/单维护者、live-markdown alpha、Joplin/Zettlr/Nexus 内部实现；CM6 作者 marijn 明确需嵌套编辑器）触发 No-Go 裁剪，不引入嵌套编辑器。按用户验收（表格恒显示网格、单元格就地编辑、一次 Delete 整表删除、可增删行列）落地为**可编辑可视化表格**：整表 `TableGridWidget` 网格恒显示、contenteditable 单元格左键单击即就地编辑（Enter/Tab/Escape/blur）并经 `authorizeWysiwygProtectedChange` 事务整行回写 GFM 源码（`serializeTableRow` 统一转义、不双重转义）、行/列操作采用**Notion 式固定块手柄**（⋮⋮ 贴每行首列左缘/每列表头右缘，悬停表格显隐，点击弹出操作菜单：行=在上方/下方插入+删除本行，列=在左侧/右侧插入+删除本列+**对齐分组**——无对齐/左/中/右、当前项 ✓ 勾选、`setTableColumnAlignment` 重写 delimiter 行对应列标记、投影解析后内联样式呈现；删除项恒提供、列数>1 下限由 `deleteTableColumn` 兜底，菜单随表格外点击/项执行/销毁自动关闭并释放 document 级监听）、**整表选中态操作提示 tooltip**（Delete 删除 · Tab 编辑 · Cmd+C 复制，`aria-selected` 伪元素纯 CSS）、**表格末尾 Enter 退出表格并在下方新增段落续写正文**（已有空行仅移动光标，受保护事务注入）、整表原子选中态打字/粘贴等价替换整表（宽选区放行条件允许恰好相等选区 `from <= from && to >= to`）、ArrowUp/ArrowDown 从表格上下方对称进入整表原子选中（`verticalMoveHitsAtom`）、整表选中态下 Tab/Enter 进入最近编辑单元格、单元格内 Cmd+A 先提交编辑再整表原子选中（再次 Cmd+A 扩展到全文）、点击空白原子选中整表、Backspace/Delete 整表删除、undo 可恢复、整表恒 atomic + protected、不再回显源码；修复 Tailwind preflight 清零 widget 边框（CSS `!important`）与 range-index 删末行丢表（oldDirty→newDirty 映射 + ensureSyntaxTree）；21 个 table-projection 测试 + 10 个 table-editing 测试 + 4 个表格原子测试 + 9 个表格 widget DOM 生命周期测试 + 2 个整表进入单元格测试 + 2 个单元格内全选测试全绿（renderer 20 files / 230 tests）。
  - **M3-C（裁剪留待，有成熟引擎后恢复）**：多单元格拖选、列宽调整、tab 跳格与 CM6 history 一致性
- M4：基础 HTML 和官方 MDX 组件

### M5：现有能力迁移

- AI suggestion、搜索、大纲、图片粘贴、链接打开、主题和可访问性
- 每项能力迁移后更新状态和验证证据

### M6：稳定发布收口

- 完成功能矩阵、性能、可访问性、全仓验证和迁移期清理
- beta 可用不等于 M6 完成

## 7. v0.1 阶段非目标（历史）

以下是原 v0.1 阶段的范围边界，不代表当前实现状态；后续已实现的功能在条目中注明，其他当前状态以对应专项文档为准：

- 完整 MDX runtime。
- 任意 import / export 执行。
- 任意 JS expression props 的结构化编辑。
- 复杂嵌套 JSX 的完整可视化编辑。
- HTML / PDF 导出（已实现）。
- AI 写作辅助（已实现显式续写、选区语法纠错，以及默认关闭的后台建议；详见 [AI 需求](./markdown_editor_ai_feature_requirements.md)）。
- 官方 `Callout` 组件的结构化表单编辑（已部分实现：静态字面量 `title`（`string`）与 `type`（`enum`）属性支持 WYSIWYG 内联编辑；children、动态表达式及其他 props 仍走源码模式）。
- npm 第三方插件加载。
- 本地插件目录。
- 插件市场。
- 用户导入或第三方 MDX 组件。

## 8. 决策边界

后续实现时可以自动决定：

- FeatureRegistry、CommandRegistry、KeymapRegistry 的具体代码组织。
- 内置功能如何拆分 feature 包。
- v0.1 中 MDX raw 保真的内部节点模型。
- Source Mode 切换失败时的保护实现。
- Markdown round-trip fixtures 的初始覆盖集合。

## 9. Callout 编辑层级

### Level 1：Raw 保真

未知或无法渲染的 `Callout` 显示安全占位块，主要通过 Source Mode 编辑。目标是保证源码不丢失、不被错误改写。

这是所有未知 MDX / JSX 的保真底线。

### Level 2：真实渲染 + 原子选择

WYSIWYG 中真实渲染官方 `Callout`；点击任意后代只选中整个组件，显示高亮描边，删除作用于完整源码范围。当前实现中，静态字面量的 `title`（`string`）与 `type`（`enum`）属性可在 WYSIWYG 内联编辑；children、动态表达式及其他 props 的修改切换到全局源码模式。

这是 CM6 迁移的官方 MDX 组件目标，用于验证 registry、AST range、React Widget、插入命令和安全降级策略。

### Level 3：结构化表单编辑

WYSIWYG 中把 `Callout` 的 props 和 children 拆成可视化控件，例如 `type` 下拉选择、`title` 输入框、内容区 Markdown 编辑。

（历史路线说明）该完整能力不在当前路线内，不得作为 beta 或稳定迁移的隐含承诺；当前实现仅支持静态字面量 `title`（`string`）输入框与 `type`（`enum`）选择的内联属性编辑，children 可视化 Markdown 编辑及其他 props 结构化编辑仍未实现。
