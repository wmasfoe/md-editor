# 状态记录目录

用途：记录阶段实现状态、尖刺结论和已完成打磨项。需要判断“当前做到哪里、还有哪些缺口、历史验证情况如何”时读本目录。

## 文档

- Mermaid 可视化编辑 P0 的固定依赖、浏览器原型、能力缺口与生产接入门槛：[mermaid-visual-editing-p0.md](./mermaid-visual-editing-p0.md)
- Mermaid 默认布局的新一轮图形操作、渲染修补和编辑器事务进度（PR #261 已合入 `main`，随 v0.23.0 发布）：[mermaid-default-layout-editing.md](./mermaid-default-layout-editing.md)
- CM6 单编辑器迁移实时状态（S1-M5 已验证，M6 收口进行中且被 S6 性能基线阻塞；v0.18.0 已交付 Hot Exit、文档历史、MarkdownLint 与 HTML/PDF 导出；v0.20.0 已交付智能粘贴、HTML 块就地编辑与文末虚拟空行）： [codemirror_renderer_migration_status.md](./codemirror_renderer_migration_status.md)
- 迁移前 M0 技术尖刺结论： [markdown_editor_m0_spike_findings.md](./markdown_editor_m0_spike_findings.md)
- 迁移前 v0.1 侧栏、Runtime 托管和 Raw 编辑状态： [markdown_editor_v0_1_sidebar_runtime_mdx_status.md](./markdown_editor_v0_1_sidebar_runtime_mdx_status.md)
- 迁移前 v0.1 打磨改进记录： [v0_1_polish_improvements.md](./v0_1_polish_improvements.md)
- 本地小模型多档位、硬件检测与生命周期管理状态记录： [local_ai_model_multi_tier_and_lifecycle_status.md](./local_ai_model_multi_tier_and_lifecycle_status.md)
- 移动/改名后的链接修复（二期）实现状态与边界：[link_updates_progress.md](./link_updates_progress.md)
- 文档引用关系一期（主编辑区图谱、工作区总览与局部图）的契约落地进度： [reference_graph_progress.md](./reference_graph_progress.md)
- 桌面工作区正文搜索 A2 的合成基准、平台覆盖和复验命令见 [workspace_text_search_verification.md](./workspace_text_search_verification.md)。
- 可复用的编辑器性能指标采样工具（静态启动 JS、冷启动到可编辑与去重请求、全量资源/字体 CSS、三档文档真实输入 p50/p95 与慢帧、冷/暖/延迟注入、原生安装包/目录大小与上游差值）及实测记录：[editor_performance_metrics.md](./editor_performance_metrics.md)

## 使用规则

- 已完成的状态及时标注已完成，确保代码和文档状态保持一致。
- Beta 可用与完整迁移完成必须分开记录；没有代码和验证证据时不得提前更新状态。
