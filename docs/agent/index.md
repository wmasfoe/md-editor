# Agent 文档目录

用途：作为 agent 的第一层导航。只记录当前目录下有哪些文档集合；具体文档请进入对应子目录的 `index.md` 按需查找。

## 目录

- [桌面工作区正文搜索](./architecture/desktop_workspace_text_search.md)包含侧栏调用示例和结果跳转复核。

- 产品需求、路线与竞品分析（含 VMark 能力现状、AI 隐私边界和风格学习实现）： [product/index.md](./product/index.md)
- 设计规范（含 Inkpoint「macOS 原生纸墨风（无边框静默控件 + 克制磨砂浮层）」唯一权威设计体系、宣纸/炭焙令牌、新增页面一致性手册与编辑器提示卡片约束；旧液态玻璃控件做法已下线）： [design/index.md](./design/index.md)
- 技术架构、能力边界与方案（含语法插件图形编辑的键位与 provider 路由、嵌套媒体查看器回焦、原始宿主端口与实例翻译的迁移示例、文档保存与图片插入职责契约及 IME 延迟限制、GitHub 外部插件、插件改绑、旧快捷键迁移与跨窗口保存校验、SDK/host、AI Harness/本地 SLM 接口契约、本地推理运行时按需下载与清单验签、macOS 听写双路径与资源生命周期、PR3 模块拆分与结构护栏）： [architecture/index.md](./architecture/index.md)
- 实现状态、迁移进度、Beta 缺口与阶段验证记录（含 Mermaid 可视化编辑 P0、默认布局验收、探针依赖升级维护、CM6 S6 EditorView 性能实测及编辑器性能指标采样工具）： [status/index.md](./status/index.md)
- 高风险行为规范（Mermaid 查看器、HTML/MDX 安全与删除、Batch 1 交互、macOS 桌面编辑和系统文件打开）： [specs/index.md](./specs/index.md)
- 发布与仓库流程： [release/index.md](./release/index.md)
- 评审、体验与问题审查记录（含 PR #290 公开 API 的修复建议、复现结果与验收条件）： [review/index.md](./review/index.md)
- [KaTeX 本地资源和离线导出验收](./review/local-font-assets/README.md)记录三端生产构建和独立 HTML/PDF 的复现用例。

## 文档分类判据

写新文档前先判断它属于哪一类，避免放错目录导致重复与漂移：

| 目录 | 判据（回答什么问题） | 典型内容 |
| --- | --- | --- |
| `architecture/` | **稳定的设计与契约来源**："系统为什么这样分层、边界在哪" | 能力边界、渲染器架构、结构/命名规范 |
| `specs/` | **高风险交互契约**："改这块代码前必须知道的不可变量" | 选区完整性、表格编辑生命周期、Inclusivity 契约 |
| `status/` | **进度快照**："现在做到哪、还缺什么" | 迁移进度、Beta 缺口、阶段验证记录 |
| `review/` | **审查与体检记录**："某次评审发现了什么" | UX 审查、问题清单 |
| `design/` | **视觉与交互语言**："长什么样、动效如何" | 根目录 [DESIGN.md](../../DESIGN.md)（全局视觉与交互契约）、克制磨砂浮层材质、动效系统 |
| `product/` | **需求与路线**："为什么做、优先做什么" | PRD、竞品分析、任务优先级 |
| `release/` | **发布与仓库流程**："怎么发、怎么回滚" | 发版流程、分发链路 |

若一份文档同时符合多类：**契约放 `specs/`、设计放 `architecture/`、进度放 `status/`**；同一事实只在一处定义，其他文档引用它。

## 使用规则

- 先读本文件判断方向，再读对应子目录的 `index.md`。
- 根目录索引只保留一层导航，不展开具体文档清单。
- 新增子目录时必须同步更新本文件。
- 及时更新对应的文档，文档和代码的状态要保持同步。

- 生产依赖方向、相对路径和别名解析、编辑器属性控件职责与正式 API 快照审查：[仓库结构与命名规范](./architecture/repo_structure_and_naming_conventions.md)
- 编辑器三包职责、0.x 插入/保存/订阅和五项宿主命令迁移、保存端口与检查点结算约定、React 子入口、独立性护栏与保留依赖的 npm 分发约定：[编辑器包边界](./architecture/editor_package_boundaries.md)
- 公开 API 自定义能力矩阵（三条通道、`/internals` 白名单与晋级规则、错误契约临时约定、导出面快照、0.x 根入口与子入口预算变更及身份棘轮）：[公开 API 矩阵](./architecture/public_api_extensibility_matrix.md)

- npm 公开子包基于 Changesets 的自动化版本管理、变更集声明与发版规范：[npm Changesets 自动化发版](./release/npm_automated_release_changesets.md)
- npm 实际发布结果、公开包范围、版本闭包、SDK 补丁兼容、定向 CI、宿主隔离与路径/文末块审查记录：[npm 分发收口](./release/npm_package_readiness.md)
- core/editor 首发与 SDK 0.2.0 的版本、消费变更和运行要求：[中文发布记录](./release/npm-editor-sdk/CHANGELOG.md)、[English changelog](./release/npm-editor-sdk/CHANGELOG_EN.md)
- 新增或扩充公开接口时的举证要求、表格插入示例与签名快照审阅命令：[公开 API 评审要求](../../REVIEW.md)

- 桌面 updater 清单顺序、两域验收与备用边界：[应用内更新 manifest 契约](./release/release_workflow.md#应用内更新-manifest-契约全平台)
- 桌面下载中心 SDK 切换、撤回与 staging 演练：[桌面下载中心 SDK](./release/desktop_downloads_sdk.md)
