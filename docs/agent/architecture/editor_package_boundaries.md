# 编辑器包边界与分发约定

用途：说明编辑器三个包及 React 子入口的职责、调用入口和依赖方向，供嵌入、重构与后续 npm 发布参考。

| 包 | 职责 | 主要入口 |
| --- | --- | --- |
| `@md-editor/core` | 无 DOM、无 React、无 CodeMirror 的文档状态、保存和外部编辑协议、命令/快捷键、无头运行时 | `createDocumentState`、命令与运行时 API |
| `@md-editor/editor` | 基于 CodeMirror 6 的浏览器编辑器，拥有 transaction、selection、history、IME、投影、lint 与 suggestion 交互；主入口无 React 运行时或类型依赖 | `createCodeMirrorEditorBridge`、editor ports、suggestion 类型；可选 React 子入口见下文 |
| `@md-editor/app-ui` | 应用接线、大纲、菜单、设置、主题、controller；`AppEditor` 接回大纲、端口注册和应用语言传递 | `AppEditor`、`EditorUiProvider`、面板和 hooks |

```mermaid
flowchart LR
  Apps[应用与平台适配] --> AppUI[app-ui]
  AppUI --> Editor[editor]
  Editor --> Core[core]
  AppUI --> Core
```

图中展示三个包之间的主链与直接契约依赖，各包还声明实际使用的 SDK、解析、保真及工具包依赖。`core` 不依赖浏览器引擎；`editor` 不依赖 `app-ui`、应用 i18n、Tauri 或应用 store。

`@md-editor/editor/react` 是 `editor` 包的可选子入口，源码位于 `packages/editor/src/react/`。它导出 `CodeMirrorEditor` 和 `CodeMirrorEditorProps`，只负责 React 挂载、bridge 生命周期、snapshot 订阅及 props/callback 转发。它与主入口共享包版本，不是独立 workspace 或 npm 包。主入口不能反向导出 React 组件或类型；React 测试辅助 API 位于 `@md-editor/editor/react/testing`。

非 React 宿主从 `core` 创建文档，通过 `editor` 的 bridge 挂载。React 社区使用者从 `editor/react` 挂载组件；无需引入应用 Provider、主题编译器或设置页面。仓库内应用使用 `app-ui` 的 `AppEditor`，延续应用大纲和命令接线。应用通过 `useTranslation` 将当前语言传给 React 子入口，由组件单次刷新 lint，不再额外监听全局语言事件。

每个调用方直接从契约归属包导入。迁移后不保留旧包、旧子路径和无意义的兼容 re-export。`CodeMirrorEditor` 保留组件名称，因为它明确表示当前具体编辑器实现；包名 `editor` 表示其职责覆盖编辑交互，而不限于视觉渲染。

## 命令清单归属

`core` 提供 `CommandRegistry`、`KeymapRegistry`、`FeatureDescriptor`、领域内的
`EditorActionHandlers` 和**域内**通用命令：格式化、块操作、查找替换、lint、源码/所见即所得与
专注/打字机两条视图轴。

依赖操作系统、应用外壳或产品特定插入 UI 的命令（新建/打开/打开文件夹/保存/另存为、文档历史、
设置、关于、侧栏、AI 写作、表格/MDX/Mermaid 插入、中文排版预览、链接检查、导出与复制 HTML）由应用层注册：

- `@md-editor/app-ui` 的 `commands/host-commands.ts` 持有本仓库三端共用的宿主命令表
  （id、默认 chord、命令面板文案与检索关键词，以及 `table.insert`/`mdx.openComponentMenu`/
  `insert.mermaid.*` 等产品插入 UI 声明）；
- 命令描述符只注册一次，`run` 在分发时读取当时的处理器对象，避免闭包住启动时的旧快照；
  缺失/非法 handler、受限 `when` 与显式返回 `false` 都按未处理返回 `false`，`true` 仅表示
  已受理（handled），不代表文档事务已提交；
- 默认键位表 = `createBuiltInKeymaps()`（域内通用）+ `HOST_COMMAND_KEYMAPS`（宿主），
  快捷键设置页、web 派发与速查表都用这一份合并结果，否则会出现「设置页显示一个并不生效的键位」。

Inkpoint 的命令 id 和默认 chord 沿用现有值。快捷键覆盖表和 Rust 原生菜单都按 id 查找，
显式清空保持无绑定。正文有焦点时，查找替换由编辑器键位触发。外部焦点和原生菜单仍经宿主发起。

第三方可以注册自己的命令，令菜单、工具栏和快捷键共用一次精确 `commands.dispatch(id, { document })`。
例如宿主命令可以只打开选表窗口，此时 `dispatch` 返回 `true`，正文尚未变化。确认之后由
`ports.insertBlock` 校验目标并给出写入结果。[非 React 最小宿主示例](../../../packages/editor/USAGE.md#register-a-host-command-without-react)

## 写入、订阅与跨端职责

- 宿主收集表格尺寸、表头、Markdown 模板与本地化文案。桌面打开弹窗或菜单前捕获 `getSelectionSnapshot()`，确认时核对原请求，再将 Markdown 字符串与同一快照交给 `insertBlock`。桌面模板限制 1–100 行列（含表头），保留三空格占位，按连续反斜线的奇偶性转义表头竖线。编辑器校验实例、文档代际、版本与语法位置，并处理块边界、光标和一次撤销。
- 图形命令由宿主将命令 id 映射为 `providerId` 与 `target`。插件声明支持的图种与初始内容；编辑器解析已注册的 provider，管理会话，校验确认时的文档并提交 Markdown。Web 插入菜单和桌面命令面板共用此编辑器端口；桌面现有图形工具栏的编辑按钮交由同一端口定位已有块。
- 听写和 MCP 可以共用 `getSelectionSnapshot` 与 `applySelectionReplacement`。移动端复用 `executeFormatting` 和 `undo`。宿主根据实际写入结果决定是否聚焦、提示或触发触感反馈。
- 建议生产方提供带 `id` 的 `items` 队列、可选 `badge` 与 `labels`。`onSuggestionAccepted` 只随真正改变正文的采纳事务触发一次，宿主自行关联业务反馈。`DocumentState.subscribeSnapshot` 是普通状态订阅，允许看到组合输入的中间文档。
- `applyExternalEdit` 返回 `queued-composition` 时，用同一个 `operationId` 等待 `settled`；也可从 `onQueuedExternalEditResult` 订阅同一终态。宿主选用一个途径发反馈，只有 `applied` 表示提交成功。

## 0.x 迁移

本轮按路径撤下根入口 18 项、子入口 10 项，无兼容别名。具体名称及可编译示例见
[core 使用指南](../../../packages/core/USAGE.md#0x-migration) 和 [editor 使用指南](../../../packages/editor/USAGE.md#0x-migration)。

| 旧用法 | 迁移后 |
| --- | --- |
| `insertBlock({ kind: "table", ... }, target)` 或 `{ kind: "markdown", markdown }` | 宿主生成表格或取模板正文，调用 `insertBlock(markdown, target)`。有效缩进保留，空白或非字符串返回 `invalid-block`。 |
| `executeDocumentSave(document, save, true)` | 传 `{ kind: "prompt" }`，可附 `suggestedPath`。 |
| 保存时省略第三参或传 `false` | 宿主从当前文档同步选定 `{ kind: "current-path", path, expectedVersion }`，无目标时用 `prompt`。端口按同一检查点的目标与正文写入，文件系统定义 `SaveWarning.code` 字符串。 |
| `DocumentState.subscribe` | `subscribeSnapshot` 读快照，`subscribeTransitions` 读事件。命令表保留 `subscribe`。 |
| core Markdown 夹具与块类型 | 用真实文档输入和保存检查点的正文核对往返，保留行尾双空格。 |
| editor 样式、语言、诊断及媒体类型 | 用主题、样式配置、语言查询与真实 lint 结果。媒体请求类型从 `@md-editor/plugin-sdk/syntax` 导入，翻译交给 `createDefaultSyntaxPluginHostPorts(translate)`。 |
| editor/internals 文档和渲染协议、editor/react/testing 的夹具与探针 | 分别直接从 `@md-editor/core` 和 `@md-editor/editor/testing` 导入。 |

宿主保存端口应返回字段稳定的普通 `SaveOutcome`。调用 `executeDocumentSave` 时由它统一结算，勿在代理、属性访问器或保存端口中抢先结算同一检查点。

包装内置 `DocumentState` 时，将 `beginSave` 返回的原检查点对象透传给 `settleSave`。结算返回值无需保持对象身份，包装层可以返回它的副本，也可另存一份用于日志，均不影响结算。即使执行器与内置状态机来自同版本 core 的两个副本，执行器也能返回状态机实际读取的结果快照。

下列 ID 和回调从 core 的内置命令和 `EditorActionHandlers` 迁至 Inkpoint 的私有宿主表。第三方用 `runtime.commands.register` 按能力注册，执行时从本次分发上下文读取文档。

| 命令 ID | 原回调 | 宿主职责 |
| --- | --- | --- |
| `edit.cjkTypography` | `openCjkTypography` | 预览、确认，交 editor 生成与提交排版计划 |
| `file.checkLinks` | `checkLinks` | 提供路径检查并展示诊断，缺少端口、失败或结果过期均不能提示通过 |
| `file.exportHtml` | `exportHtml` | 选择样式、编译并写入目标 |
| `file.exportPdf` | `exportPdf` | 选择纸张、打印及文件目标 |
| `edit.copyAsHtml` | `copyAsHtml` | 组合编译与剪贴板写入 |

此前的表格和 MDX 菜单 handler 同样由宿主注册，
MDX 组件注册表由宿主通过 `@md-editor/plugin-host/mdx` 持有，展示时将组件 lookup 传给编辑器。
把单条或扁平建议改为 `{ items: [...] }`，把 AI 专用标签和回调改为 `suggestionLabels`、
`setSuggestionLabels` 与 `onSuggestionAccepted`。宿主自行将类型映射成 `badge`，滚动进度由编辑器管理。
编辑器的全局消息事件已移除，操作反馈改用具体结果和订阅。

迁移根入口的底层 renderer 调用时，用 `createCodeMirrorEditorBridge` 挂载并向稳定 ports 发出请求。
运行时可调整代码行号、行内标记、lint 配置、语言、宿主可见性、语法插件和建议文案。
React 通过 props 更新 MDX 策略，非 React 宿主在创建 bridge 时提供 MDX 策略。测试入口只返回受控操作或诊断值。

新增或扩充公开 API 时，按 [公开 API 评审要求](../../../REVIEW.md) 提交现有调用的失败证据、职责归属和迁移方案。修改已有类型的成员与回调同样适用。

## npm 分发

core / editor 的工作区入口保持源码导出，`pnpm pack` / `pnpm publish` 通过 `publishConfig.exports` 使用 `dist` 的 JavaScript 与声明文件。app-ui 保持 private，不发布；公开包的配置不代表版本已经上传 npm。

构建与发布保留包依赖：`editor` 通过正常 dependencies 依赖 `core` 等实际使用的包，不把内部包打入同一产物。公开包提供可解析的 JavaScript、类型声明和必要样式/资源，并为实际使用的子路径配置 `exports`。发布顺序和版本范围应覆盖所有尚未发布的传递 workspace 依赖；markdown-fidelity 是 editor 的直接依赖，需包含在该闭包中。

React 声明为 `editor` 的 optional peer（`>=18.3.0 <20`，`peerDependenciesMeta.react.optional = true`），并作为开发依赖支持本仓库测试。只使用主入口的消费者无需安装 React；导入 `/react` 的消费者自行安装符合范围的 React。组件不直接使用 React DOM，所以 React DOM 仅作为开发依赖，由 React 宿主自行选择和安装。

npm 的 peer 元数据属于整个包，无法按子入口声明。宿主已安装 React 时仍可能受到 peer 版本检查；缺少 React 而使用 `/react` 时，错误会在模块解析或构建阶段出现。发布构建分别输出主入口与 React 子入口的 JS / 类型声明，并将 React 和 JSX runtime 保持为外部依赖，避免主入口产物引入 React。

## 验证

移动已有 core、editor 与 React 回归测试，并更新各端调用方、工作区依赖、结构约束、CI 路径、注释和中英文 README。主入口边界测试拒绝 React 模块解析，分别验证真实运行时导入和非 React 消费者的类型检查。React bridge 浏览器用例继续验证 StrictMode、外部编辑、history、selection 与 IME；应用接线单测验证大纲、端口注册，以及语言切换只触发一次 lint 刷新。

分发验证：`pnpm verify:packages` 按依赖顺序构建全部子包，仅对公开包执行真实 prepack/pack，再用独立临时消费者解析 JS、类型和 editor CSS 资源。详见 [npm 分发收口](../release/npm_package_readiness.md)。
