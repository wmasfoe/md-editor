# 历史行为规范

两份规范依赖早期 Milkdown / ProseMirror 的事务或 DOM，已随 CM6 单编辑器迁移失效。

| 原路径（相对 docs/agent） | 归档位置 | 状态与现行依据 |
| --- | --- | --- |
| `specs/archive/wysiwyg_chinese_ime_composition_layout_spec.md` | [中文输入法 composition 行高规范](./wysiwyg_chinese_ime_composition_layout_spec.md) | 旧 DOM 的专用规则已失效。现行 IME 事务见 [CM6 编辑器架构](../../architecture/custom_markdown_renderer_architecture.md)。 |
| `specs/archive/ai_edit_replacement_preview_spec.md` | [AI replacement preview 规范](./ai_edit_replacement_preview_spec.md) | 旧事务与浮层镜像模型已失效。现行呈现见 [AI 建议呈现规范](../../design/ai_suggestion_ambient_style_spec.md)，架构见 [CM6 编辑器架构](../../architecture/custom_markdown_renderer_architecture.md)。 |

迁入前的两份条目由 `specs/archive/index.md` 导航。
