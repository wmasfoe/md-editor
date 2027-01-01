<!-- docs-archive: historical -->

# 早期写作闭环与版本规划

最早的版本规划以日常 Markdown 写作为交付单位。v0.1 的闭环包括打开、编辑、保存、退出提示、源码查看和基础导航。Frontmatter、未知 MDX 的源码保留以及 Markdown 往返测试也进入最小范围。官方 Callout 按最小组件切片验证，完整 MDX 产品能力另排阶段。图片先支持粘贴到本地附件目录，拖拽、命名及去重增强随后跟进。依据见 [需求文档的版本规划](../../product/markdown_editor_requirements.md)与[任务优先级中的 P0、P1 和非目标](../../product/markdown_editor_task_priorities.md)。

## 延后范围与后续核对

- v0.2 规划把代码块高亮、最近文件和基础错误提示放入技术写作增强。优先级文档在 2026-10-22 重新核对了图片增强、存储接口、最近文件、官方 MDX 最小切片和基础主题，列出了当时的代码依据。
- v0.3 至 v0.5 当时分别规划导出、MDX 组件增强和 AI 辅助。后来的风格画像记录标注 v0.22.0 已实现。早期版本号在这里用于追溯排序，实际版本交付查[迁移交付记录](../delivery/index.md)，写作能力查 [AI 功能需求](../../product/markdown_editor_ai_feature_requirements.md)。
- M0 最早能证明的范围是无界面模型、文件生命周期和保真测试接缝。真实界面集成与完整组件编辑的证据另见 [M0 尖刺](../acceptance/markdown_editor_m0_spike_findings.md)和 [v0.1 桌面快照](../delivery/markdown_editor_v0_1_sidebar_runtime_mdx_status.md)。

## 竞品调研时间范围

[VMark 对照](../../product/vmark_competitive_analysis.md)的竞品观测采自 2026-09-22。本项目的实现核对于 2026-11-18 更新，之后另补 PR #419 的桌面编辑锁。两组日期对应不同证据。原调研中的可借鉴项和拒绝理由保留为范围取舍，其后续实现按对照表及本项目自己的验收项核实。
