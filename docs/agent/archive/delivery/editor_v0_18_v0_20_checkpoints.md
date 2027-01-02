<!-- docs-archive: historical -->

# v0.18.0 与 v0.20.0 的交付证据

- **v0.18.0，2026-10-28，PR #202。** 阶段记录列出退出恢复、快照历史、实时 MarkdownLint、链接可达性、导出及跨端设置。证据入口见 [CM6 迁移状态中的历史摘要](../../status/codemirror_renderer_migration_status.md#当前结论)。
- **v0.20.0，2026-11-07。** 智能粘贴（#217）、HTML 块就地编辑（#218、#220）、文末虚拟行（#220、#221）和快捷键（#219）进入此次交付。旧实现对照用于证明虚拟行回归测试能够识别真实行为差异，见[浏览器验证要求](../../specs/editor_interaction_test_discriminating_power_spec.md#四浏览器-e2e-的补充要求)。

v0.20.0 的记录明确保留两类边界。Chromium 端到端结果仅覆盖浏览器路径，真实 Tauri 窗口系统输入法与原生菜单当轮未做。普通段落末尾的虚拟行挂载条件也曾与产品期望分歧，后续产品行为按[文末虚拟行规范](../../specs/wysiwyg_virtual_trailing_line_spec.md)和[块组件尾行规范](../../specs/codemirror_block_widget_trailing_row_spec.md)查证。
