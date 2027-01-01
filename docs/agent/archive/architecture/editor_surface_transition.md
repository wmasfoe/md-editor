<!-- docs-archive: historical -->

# 从双编辑表面到单文档投影

[v0.1 桌面快照](../delivery/markdown_editor_v0_1_sidebar_runtime_mdx_status.md)记录过可视化与源码两套表面、显式模式切换及以 Raw Fragment 兜底的组件编辑。[路线 D](./inline_syntax_markers_and_visual_refresh.md)曾考虑保留 Milkdown，借解析、schema 和序列化扩展保持内联标点可编辑。方案保留了当时对源码往返、粘贴降级和选择行为的验证要求，后续编辑器切换使这条实现路线退役。

迁移阶段将活动文档和编辑历史收敛到一个 CM6 实例。源码与可视化视图共享 Markdown、选择和撤销状态，通过投影决定源码标记、Widget 及原子选区的表现。持久化仍以 Markdown 为权威，宿主处理文件生命周期与平台提交。[新旧包职责边界](../../architecture/custom_markdown_renderer_architecture.md#6-包与职责边界)记录了替换理由和包职责，[迁移结论](../../status/codemirror_renderer_migration_status.md#当前结论)记录了保存提交、宿主隔离以及旧运行时移除的检查。

旧 IME 规范依赖旧编辑器的节点与布局，可以用于解释当时的复现条件。[中文输入法旧规范](../specs/wysiwyg_chinese_ime_composition_layout_spec.md)保留了原始行盒与组字契约。复现新版本时，组合输入、模式恢复和原生 WebView 应分别查[现行架构](../../architecture/custom_markdown_renderer_architecture.md#6-包与职责边界)和[批次验收](../acceptance/editor_validation_boundaries.md)。

## 保护范围回归

M3 放开整表选中后的等价替换时，相等选区条件也作用于其他受保护原子。Chromium 的 E13、E01-AC14 和 AC14 当轮失败。修正按保护范围来源分流。整表仍允许精确覆盖，其他范围须被严格更宽的选区覆盖，同一事务触及任何不满足条件的范围时整体拒绝。回归保留原子的负例并单列整表的正例。公开证据见[迁移状态中的 P0-A 回归记录](../../status/codemirror_renderer_migration_status.md#p0-a-回归修复provenance-carrying-protected-ranges2026-08-02)。

## 块边界与点击回归

分割线和其他整行 Widget 的起止边界分别负责避免幽灵空行与保留下方换行。修复记录把 Markdown 边界断言和实际点击落点分层。高度图只计入可测量的盒体大小，视口外误差会随行数累积。曾排查过的替代解释，以及改用可测量行间距和显式重测的决定，见[块替换核心不变量](../../specs/thematic_break_and_block_inclusivity_spec.md)和[高度图回归规范](../../specs/codemirror_height_map_and_click_fidelity_spec.md)。

## 包边界与钩子迁移

拆分阶段将文档与命令契约留在无界面 core，CM6 实例、选择和投影放在 editor，可选 React 入口只负责桥接。菜单和应用状态由应用 UI 层组织，Tauri 通过桌面适配注入。曾讨论的做法包括把 React hooks 或平台状态直接迁入核心层，该路径在迁移手册中被排除。最近文件处理也因此拆出无平台接口及宿主后端。依据见[钩子迁移的目标与边界](../../architecture/hooks-migration-to-core.md#1-目标与边界)和[编辑器包边界](../../architecture/editor_package_boundaries.md)。

语法插件收口时选择声明节点策略和投影入口。将 Mermaid、Math 或其他插件专用节点硬编码进编辑器核心的做法被排除。插件禁用时保留普通 Markdown 的安全降级，选择和历史仍由 editor 管理。见[语法插件架构](../../architecture/markdown_syntax_plugin_architecture.md)。

## HTML 就地源码的替代

v0.20 曾规划给 HTML 块加嵌套微型编辑器，失焦时提交。最终使用同一 CM6 文档内展开源码的方案，折叠仍使用已有事务。旧 TC-PEEK-2/6/7/11 中依赖嵌套容器或失焦提交的断言因此退役。进入方式、方向键原子选择及替代后的检查见[HTML 源码展开契约](../../specs/html_block_source_reveal_and_preview_spec.md#a-进入与退出源码)。
