---
"@md-editor/editor": patch
"@md-editor/plugin-sdk": patch
"@md-editor/shared": patch
---

- 编辑器：表格以外的硬换行保真，支持行尾反斜杠、两个以上空格与合法 `<br>` 标签的隐藏标记显示和跨行光标；Shift+Enter 与手打换行标记支持待完成换行、容器续行前缀和删空保护；普通复制输出真实换行并保留应用内片段粘贴语义。
- shared：收紧 `<br>` 行内换行标签识别，新增只取前缀合法标签的匹配器供编译器、表格与编辑器复用。
- plugin-sdk：删除线支持单个波浪定界符，并跳过三个及以上连续波浪。
