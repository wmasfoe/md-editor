# 架构文档目录

用途：记录技术方案、模块边界、能力边界、编辑器核心模型和插件架构。改动核心编辑链路、MDX、Raw 保真、插件系统、AI 接入或跨包接口时先读本目录。

## 文档

- GitHub 外部插件协议、SDK/host 边界、开发模板、桌面安装更新与网页隔离试用： [github_external_plugins.md](./github_external_plugins.md)

- VMark 剩余核心能力落地技术方案（Hot Exit、文档历史、Markdown Lint/链接检查与 HTML/PDF 导出）： [vmark_remaining_features_technical_plan.md](./vmark_remaining_features_technical_plan.md)
- 技术方案（文件、状态等通用边界继续有效；编辑器内核以 CM6 专项方案为准）： [markdown_editor_technical_plan.md](./markdown_editor_technical_plan.md)
- 能力边界设计原则： [capability_boundary_design_principles.md](./capability_boundary_design_principles.md)
- 仓库优化与加固方案（体积/首屏、配置单源、巨型文件拆分、工程门禁、依赖卫生五项方案与验收标准）： [repo_optimization_plan.md](./repo_optimization_plan.md)
  记录 KaTeX 运行时收敛（双版本 + 启动预加载）、Vite 工作区别名单源化、distribution-worker router 拆分、CI 门禁与包体预算护栏、依赖卫生（幽灵依赖与 catalog）的现状证据、分步实施与风险。
- 公开 API 自定义能力矩阵（三条通道、`/internals` 白名单与晋级规则、错误契约临时约定、跨表面变量差异）： [public_api_extensibility_matrix.md](./public_api_extensibility_matrix.md)
  机器约束在 `scripts/packages/public-surface.test.mjs`（导出面快照 + 身份棘轮 + 白名单双向交叉）。
- 仓库结构与命名规范（目录职责/命名后缀/测试位置/导入规则/体量阈值与豁免/规则分批上线）： [repo_structure_and_naming_conventions.md](./repo_structure_and_naming_conventions.md)
  唯一事实来源的机器可读部分在 `scripts/structure/check.mjs`；改动结构、移动文件、调整阈值或登记豁免前必读。
- 本地 MCP 桥（Inkpoint MCP Server：Codex → 运行中的桌面端，只读授权选区 + 评审式替换）：[local_mcp_bridge.md](./local_mcp_bridge.md)
  记录传输/协议/宿主三层边界、授权范围与过期、竞争矩阵、最小连接步骤与验证记录（含真实 Codex 客户端联调与未验证项）。
- Desktop Store 与 Controller 边界规范： [desktop_store_controller_boundary.md](./desktop_store_controller_boundary.md)
- 桌面工作区正文搜索的范围、增量结果与跳转复核契约见 [desktop_workspace_text_search.md](./desktop_workspace_text_search.md)。
- Hooks 迁移到 React-facing 层与 core 平台依赖清理手册： [hooks-migration-to-core.md](./hooks-migration-to-core.md)
- macOS 窗口 Chrome 规范： [macos_window_chrome_guidelines.md](./macos_window_chrome_guidelines.md)
- 设置窗口信息结构与字号契约（标题归属、分区/分组顺序、字号跨模式生效与数值步进控件）： [settings_window_information_architecture.md](./settings_window_information_architecture.md)
  记录「设置」标题只由宿主标题栏绘制、骨架仅保留 sr-only 标题；编辑器分区按「排版 → 显示与检查 → 图片资源」排序（macOS 桌面端末尾追加宿主注入的「语音输入」分组）；字号复用 `editor.wysiwygFontSize`（13–22，默认 17）并在两种编辑模式、即时预览与持久化链路上保持一致。
- MDX 官方组件分层方案： [mdx_component_plugin_architecture.md](./mdx_component_plugin_architecture.md)
- 本地小模型接入方案（含多档位模型、按需运行时组件、GBNF 与微调路线）： [local_ai_model_integration_plan.md](./local_ai_model_integration_plan.md)
- 本地推理运行时按需组件（清单验签、HTTPS 白名单、纯 Rust 安全解压、目录布局、结构化错误码、前后端交互与测试入口）： [local_ai_runtime_on_demand.md](./local_ai_runtime_on_demand.md)
- 端侧专属小模型 (SLM) 紧凑协议与客户端对接规范： [slm_compact_protocol_and_client_integration.md](./slm_compact_protocol_and_client_integration.md)
- Desktop Editor Actions Context（Provider 依赖型动作的组织规范）： [desktop_editor_actions_context.md](./desktop_editor_actions_context.md)
- WYSIWYG 内联可删除语法标记（Milkdown 路线 D 历史实现）+ 编辑器视觉优化记录： [inline_syntax_markers_and_visual_refresh.md](./inline_syntax_markers_and_visual_refresh.md)
- CodeMirror 6 Markdown 可视化编辑器架构方案（权威目标；S1/M0 beta 可用，M1/S2、M1-FM/S5-FM-only、M2/S3、M3 表格、M4 HTML/MDX 与 M5 均已验证，M6 收口进行中）： [custom_markdown_renderer_architecture.md](./custom_markdown_renderer_architecture.md)
- Linux 与 Windows 平台支持、ARM 架构与终端一键安装方案： [cross_platform_support_plan.md](./cross_platform_support_plan.md)
- Web 端（Playground 体验版）架构方案： [web_app_architecture_plan.md](./web_app_architecture_plan.md)
- Markdown 语法插件架构（文本高亮、容器指令、LaTeX 数学公式与 Mermaid 图表方案）： [markdown_syntax_plugin_architecture.md](./markdown_syntax_plugin_architecture.md)
  记录 Markdown 扩展语法插件规范（MarkdownSyntaxPlugin）、@md-editor/syntax-plugins 架构、highlightPlugin（==高亮==）、containerDirectivePlugin、mathPlugin（KaTeX）与 mermaidPlugin 的按需/异步加载、Lezer 语法拦截、所见即所得就地编辑契约与降级隔离设计。
- macOS 听写原生后端（旧 SFSpeech 路径 / macOS 26+ SpeechAnalyzer Swift dylib、元数据状态与单次 prepare、按请求 ID 取消的资源下载与预留归属、并发/构建 SDK 兼容与 Swift 可执行测试）：[macos_dictation_native_backend.md](./macos_dictation_native_backend.md)
- macOS Quick Look 快速预览扩展架构方案： [macos_quicklook_preview_architecture.md](./macos_quicklook_preview_architecture.md)
  记录系统接入边界、JavaScriptCore 离线渲染沙箱、基于独立子包 @md-editor/compiler 的纯静态渲染能力复用设计以及构建流水线规范。
- 独立无头编译器架构方案： [compiler_architecture.md](./compiler_architecture.md)
  记录纯 Headless 编译器子包 @md-editor/compiler 架构、结构化 Token 流抽取 (compileToTokens)、语义 HTML 发射、KaTeX 离线公式与容器指令渲染，以及开放 StaticCustomRenderer 接口设计。

- 用户风格学习（写作偏好）架构： [style_profile_architecture.md](./style_profile_architecture.md)
  记录 Rust 文件系统层、`@md-editor/ai/style` 与 `style-engine` 分层、学习时机与独占调度、草稿机制、目录身份、画像闸门、续写与纠错的注入契约及验收评测。
- 本地 AI 任务、模型档位与 Adapter 架构方案： [local_ai_task_adapter_architecture.md](./local_ai_task_adapter_architecture.md)
  记录单一启用 Model Tier、任务枚举、Capability Resolver、隐藏 Adapter、请求调度、缓存边界与两仓库实现契约。
- AI 写作服务整洁架构与 App Harness 编排规范： [ai_writing_harness_architecture.md](./ai_writing_harness_architecture.md)
  记录 `@md-editor/ai` 整洁分层设计、ModelClient 依赖倒置、多协议与 Harness 管道，以及 RFC-004 桌面 IPC 任务契约、LoRA 切换、发布清单差异与跨语言验证方式。
- 国际化 (i18n) 架构与多语言扩展方案： [i18n_architecture.md](./i18n_architecture.md)
  记录 `@md-editor/i18n` 独立包设计、Type-Safe 字典、全应用多语言接入方案及后续新增语言指南。
- 代码库模块化拆分、并发保序保存调度与多端发版架构方案： [codebase_modularization_and_concurrency_architecture.md](./codebase_modularization_and_concurrency_architecture.md)
  记录巨型单体文件拆解与全量注释规范、串行异步保存调度器（防抖/手动并发保护）以及桌面端与 Web 端发版解耦架构。
- uTools 平台插件接入架构方案： [utools_integration_architecture.md](./utools_integration_architecture.md)
  记录 uTools 平台接入定位（临时导流跳板）、apps/utools 完全隔离设计、文件与数据持久化机制、保存与图片插入防跳顶机制（beginSave/settleSave/applyExternalEdit）及 AI 免责规范。
- 移动端 (iOS & Android) 原生外壳与离线内核架构方案： [mobile_support_architecture.md](./mobile_support_architecture.md)
  记录移动端“即览 (Jilan)”产品哲学、CodeMirror 6 离线容器复用方案、双向类型安全 JSBridge 契约、iOS SwiftUI/inputAccessoryView 联动、Android Jetpack Compose/SAF 接入，以及本机构建与测试命令（移动端无 CI、不再发版）。
- 多平台分发与边缘加速架构方案： [multi_platform_distribution_architecture.md](./multi_platform_distribution_architecture.md)
  记录基于 Cloudflare R2（免流量费、移动端独立存储）与 Cloudflare Worker（桌面端大文件流式代理加速、统一多 App 版本元数据契约）的全球无污染分发基建设计；移动端已停止发版，仅保留已发布版本。



- 编辑器三包职责、React 子入口、独立性护栏与保留依赖的 npm 分发约定：[编辑器包边界](./editor_package_boundaries.md)
