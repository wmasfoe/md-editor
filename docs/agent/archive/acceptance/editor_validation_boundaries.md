<!-- docs-archive: historical -->

# Batch 1 与 M4 的历史证据边界

## 编辑器交互 Batch 1

[批次记录](../../specs/editor_feel_batch1_acceptance.md)分开保留字符边界单测、真实编辑器事务和浏览器交互。早期 W1/W2 的滚动阈值后来由 S6 常驻居中取代。E37/E38 改用位移和收敛断言，避免把 CI 的帧采样频率当成行为证据。

### Batch 1 键盘与视口

当时决定让 Tab 保留编辑内容区焦点。M2C-A01/A05 的口径由逐一 Tab 聚焦文档内控件改为验证焦点留在内容区，以及控件获得焦点后的语义和可操作性。列表、表格和代码块的结构操作仍先于普通段落缩进。依据见 [Tab 与链接契约](../../specs/editor_interaction_tab_and_links_spec.md)。

当时保留三处未验或降级范围。F3 缺真实搜索结果的视觉对比，W5 缺大纲同步回路证据，G006/F6/OB2 只验证可注入可见范围的机制，生产视口过滤另需证明。W4/W5 的漂移预算试验因浏览器回归撤回。相关负例和重跑入口仍在该批次记录。

专注和打字机模式采用两个独立菜单勾选，允许叠加。打字机最初考虑 `Mod-Alt-t`，因与表格插入的原生菜单加速键冲突而改为 `Mod-Alt-y`。历史依赖和回归入口见[视图模式记录](../../product/editor_view_modes.md)。

## HTML 与官方 MDX M4

[M4 验收记录](../../specs/html_mdx_m4_acceptance.md)保留原始 D、C 编号及浏览器证据。基础 HTML 投影和官方组件主链路有阶段通过记录。D6 的 Tauri CSP 双环境回归缺独立证据，C2 的浏览器用例只覆盖复合子集，完整向量双跑仍有缺口。

基线 `daee4203` 的 Ubuntu Chromium 观测中，C6 从未选中 Callout 的块后紧邻位置连续按两次 Backspace，既未整块选中也未删除，实测未达到两步删除要求。同起点的 HTML 展开源码后逐字删除，C4 的已选中路径另行验收。已整块选中的对照中，两类块均能一次删除，再一次撤销精确恢复。证据见 [D11、C4、C6 删除验收](../../specs/html_mdx_m4_acceptance.md#删除验收-d11-c4-c6)。这些观测只发生在 Ubuntu Chromium，WKWebView 及 Mac 本机复测仍缺证据。

涉及用户可见行为时，分别查[HTML 就地源码与预览](../../specs/html_block_source_reveal_and_preview_spec.md)、[编辑器 Tab 与链接](../../specs/editor_interaction_tab_and_links_spec.md)和[区分力测试规范](../../specs/editor_interaction_test_discriminating_power_spec.md)。

## Quick Look 原生验收边界

[公开 Quick Look 架构](../../architecture/macos_quicklook_preview_architecture.md)记录系统扩展、共享渲染与降级策略。历史原生验收仍需要同一构建的宿主、扩展注册和实际 Finder 预览证据。当前公开架构可用于追溯验收目标，历史安装版的验收结果仍缺可核实的公开记录。
