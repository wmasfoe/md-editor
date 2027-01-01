<!-- docs-archive: historical -->

# AI 建议预览与写作偏好的边界演进

[早期 replacement preview](../specs/ai_edit_replacement_preview_spec.md)记录了旧编辑器里待批准的改写、镜像呈现及接受或取消入口。该实现依赖旧事务和浮层模型。迁移后的阶段记录把续写、纠错等建议接入编辑器生命周期和渲染投影，模型交互与结果净化则进入 [AI Harness](../../architecture/ai_writing_harness_architecture.md)。呈现变化和按键历史可以从[AI 建议交付记录](../../status/codemirror_renderer_migration_status.md#折镜排版与-ai-审批式建议系统2026-08-27)复查，当前视觉和交互规则查[建议呈现规范](../../design/ai_suggestion_ambient_style_spec.md)。

[初期需求](../../product/markdown_editor_requirements.md)把用户风格画像排在 AI 写作辅助阶段，记录 v0.22.0 已实现。公开的[风格学习架构](../../architecture/style_profile_architecture.md)保留了 v3 的验收映射，包括样本排除、清除后的代次边界、离线评测和人工盲评。回溯该阶段应区分需求、实现入口、评测设计与实际盲评结果，各自以原有证据为准。

## 建议分层与连续采纳

统一请求由 AI 层负责调度、动作解析和锚点校验，宿主复核文档与选择快照，编辑器负责队列、按键仲裁及保护范围。桌面接线断言和单次采纳事务已有公开测试入口。原计划的 I-2b 单焦点、连续 Tab 后续编辑链、组合输入及受保护范围需要分别验收，多端端到端结果也单独取证。对应记录见 [AI Harness 的统一自动建议验收](../../architecture/ai_writing_harness_architecture.md)。

## 风格降级与盲评

v3 记录保留了 Lite 档禁用画像注入的降级，以及排除、清除和样本支持消失时撤除规则的边界。AC13 的 EV-1–3 覆盖评测顺序可复现、结构变化与异常改写。人工协议另要求用留出文章比较有无画像的续写，检查盲选结果及采纳后修改量。公开记录只有评测工具和用例，尚无符合协议的盲评结果。依据见 [v3 验收映射](../../architecture/style_profile_architecture.md#v3-验收映射)与 [AC13 协议](../../architecture/style_profile_architecture.md#ac13-离线评测和人工盲评)。
