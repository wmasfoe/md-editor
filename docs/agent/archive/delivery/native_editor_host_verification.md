<!-- docs-archive: historical -->

# 原生编辑实验与宿主验收

本文记录 GPUI Beta 候选及其桌面宿主证据。当前 CM6 阶段查阅[编辑器迁移里程碑](../plans/editor_migration_milestones.md)。

## 实验路线和职责

[历史 ADR](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/architecture/adr_gpui_native_editor.md#L9-L35)记录候选比较和原生可编辑排版的选择。[GPUI Beta 架构](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/architecture/gpui_beta_architecture.md#L16-L36)将 Markdown、编辑事务和选择留在编辑会话，把文本叶几何、软换行和光标定位交给排版及视图接线。早期试排版阶段的单独真机结果仍待核实。

同阶段获评审认可的查找替换方案由界面重定位匹配，核心在写入前校验预期文本或文档版本。查询、文档或任务代次变化后，迟到结果必须失效。这里记录的是方案。

## 打开请求、保存与数据隔离

[Rust Beta 修复矩阵](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L145-L150)记录在途重复请求去重、独立请求按序处理、草稿恢复和图片落盘的范围。[Finder 连续打开记录](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L476-L484)验证了候选包顺序消费两次投递。[当前桌面打开文件契约](../../specs/desktop_system_file_open_spec.md#回归验证)另列空格、井号和中文路径，以及取消、保存失败和读取失败的回归条件。

[隔离数据根与人工验收](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L754-L785)记录该候选核对了数据根，实机观察包含拼音候选窗、真实剪贴板图片、目录确认及未保存时从 Finder 打开。每项结果的范围以原记录所列候选包和操作为准。

## 结构编辑与性能记录

[围栏回归用例](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/packages/editor-core/tests/audit_reproductions.rs#L69-L115)区分围栏边界与代码正文的扩展字素删除。[结构修复矩阵](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L132-L148)记录多行表格粘贴、行列插删、模式相关的 Tab、链接及图片路径归属。删唯一列的拒绝行为有[专项测试](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/packages/editor-core/tests/table_edit.rs#L154-L158)。独立混合夹具的键位、撤销和组合输入整套覆盖仍待核实。

原生链接回归记录覆盖相对路径、同目录资源、无基目录和目标缺失。锚点覆盖重名标题、百分号编码、空片段和未命中。文件路径中的百分号解码另有修复，平台范围限于原记录。 [文件路径解析](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/apps/desktop/src/link_target.rs#L33-L69)、[路径及解码用例](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/apps/desktop/src/link_target.rs#L124-L224)、[片段解析](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/packages/editor-core/src/links.rs#L298-L350)、[锚点用例](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/packages/editor-core/src/links.rs#L393-L485)和[空片段分派用例](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/packages/editor-core/src/links.rs#L497-L510)

## 原生编辑修补的交付线

[候选验收总表](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L7-L16)分别列出 Rust 门禁、同机 release 的长文样本和 macOS 候选包实机观察。2,000 段样本达到当时的阻断线，45 ms 追踪目标仍未达到。表格、Finder、草稿和模式视口的交付状态以[原生条目表](https://github.com/wmasone/md-editor/blob/6b57dd81719a7016a3ae0297656e6981611b8106/docs/agent/status/gpui-beta-interaction-fixes-evidence.md#L476-L484)为准。

另经评审认可的计划要求性能改动后用同一份混合文档回归表格、Mermaid、中文组字和图块附近的编辑，并核对渲染与保存的一致性。隔离候选另验拼音候选窗、剪贴板和 Finder 打开后置前。此计划未作为一组实跑结果登记。
