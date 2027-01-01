<!-- docs-archive: historical -->

# 编辑器迁移的里程碑与放行条件

[早期技术方案](../../architecture/markdown_editor_technical_plan.md)第 15 节中的 Milestone 0 先用无界面尖刺验证源码权威、Raw Fragment 和文件生命周期。随后安排桌面写作闭环、源码模式、保真与官方 MDX 最小接入。保留该队列有助于理解为什么保存与保真先有测试接缝，后有宿主证据。

| 迁移编号 | 当时验证的边界 | 公开证据 |
| --- | --- | --- |
| S1 / M0 | 单编辑器、文档同步与基础 beta 门禁。早期无界面 M0 的结论另有记录。 | [迁移状态](../../status/codemirror_renderer_migration_status.md)、[无界面尖刺](../acceptance/markdown_editor_m0_spike_findings.md) |
| M1 至 M4 | 显隐与选择、代码块、编辑表格、HTML 与官方 MDX 分阶段接入。 | [S2 至 S5 验收项](../../architecture/custom_markdown_renderer_architecture.md)、[M4 阶段验收](../../specs/html_mdx_m4_acceptance.md) |
| M5 / M6、S6 | 迁移既有交互与检查稳定发布条件。历史状态记录了单一 Chromium 环境的 S6 样本及仍待重复采样的缺口。 | [里程碑状态](../../status/codemirror_renderer_migration_status.md#里程碑状态) |

M4 的 D、C 编号按 [M4 验收记录](../../specs/html_mdx_m4_acceptance.md)查对。原生验收按 [CM6 里程碑状态](../../status/codemirror_renderer_migration_status.md#里程碑状态)分别举证。后续 Widget、表格和 MDX 由相应阶段重新验证。
