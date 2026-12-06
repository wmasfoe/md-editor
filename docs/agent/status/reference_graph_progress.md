# 文档引用关系一期进度

用途：记录「文档引用关系」（侧栏第三模式：工作区总览 + 局部图）的实施进度、已完成契约和剩余步骤。方案与门禁见 `.omx/plans/prd-doc-reference-graph.md`，交互契约见 [DESIGN.md](../design/DESIGN.md#文档引用关系)。

## 已完成（步骤 0 / 1）

- 新增 `@md-editor/editor` 主入口导出 `extractMarkdownReferences`（默认 `M1_MARKDOWN_EXTENSIONS`，宿主可注入插件扩展），跳过围栏/缩进代码/行内代码，引用式链接必须匹配有效定义。类型契约在 `packages/editor/src/markdown/reference-types.ts`。
- 目标解析唯一实现在 `@md-editor/file-system` 的 `src/link/target.ts`：`parseReferenceTarget` / `resolveReferencePath` / `resolveReferenceTarget`，逐段百分号解码且保留 `%2F`，query 一律剥离，`/...` 优先按工作区根解析、缺失时回退文件系统绝对路径。
- 桌面端 `apps/desktop/src/lib/link-target.ts` 已删除，调用方改为从 `@md-editor/file-system` 导入（不留 re-export）；点击打开改为先解析再调 Rust 新增的 `inspect_resolved_path`（不再截断 `?/#`、不再二次解码）。
- `validateMarkdownRelativeLinks` 新增可选 `references` 与 `workspaceRoot`：注入时按宿主抽取结果校验，未注入时退回内联扫描，两条路径共用同一套目标解析；`?lang=zh` 差异已修。
- 门禁：`@md-editor/editor` 与 `@md-editor/file-system` 单测、桌面 668 项单测、结构检查、`public-surface` 快照与预算（66/10，已登记 matrix）通过。

## 剩余（步骤 2–7）

1. 工作区引用索引与扫描器（树节点 `mtimeMs`/`size` 令牌、惰性扫描、缓存不持正文）。
2. 侧栏三态模式、`view.showGraph` 桌面 FeatureDescriptor、i18n 四语言。
3. 局部图视图模型与确定性布局、交互。
4. 工作区总览（含孤立节点、方向感定位）。
5. 无障碍与减少动效。
6. `tree.rs` 的 mtime/size 与符号链接跳过（`pnpm test:rust`）。
