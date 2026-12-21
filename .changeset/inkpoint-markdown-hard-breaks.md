---
"@md-editor/editor": patch
"@md-editor/plugin-sdk": minor
"@md-editor/shared": minor
---

- 编辑器：表格以外的硬换行保真，支持行尾反斜杠、两个以上空格与合法 `<br>` 标签的隐藏标记显示和跨行光标；Shift+Enter 与手打换行标记支持待完成换行、容器续行前缀和删空保护；普通复制输出真实换行并保留应用内片段粘贴语义。
- shared（minor）：新增公开子路径导出 `@md-editor/shared/internals`（`isLineBreakHtmlTag` / `matchLineBreakHtmlTagPrefix`，已登记 public-surface snapshot 与预算），并收紧 `<br>` 行内换行标签识别供编译器、表格与编辑器复用。
- plugin-sdk（minor）：删除线解析扩展为支持单波浪 `~文字~` 与双波浪 `~~文字~~`（GFM 491/493），单/双波浪按 run 长度分开配对、不交错；三条及以上连续波浪（如 `~~~abc~~~`）整段保留字面文本。属于对消费方可见的解析语义扩展，按仓库 Changesets 规则使用 minor。
