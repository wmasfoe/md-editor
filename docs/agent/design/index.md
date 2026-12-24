# 设计文档目录

用途：记录产品设计原则、视觉语言、交互约束和当前设计判断。改动桌面端 UI、布局、交互状态或文案时先读本目录。

## 文档

- 设计规范（**位于仓库根目录的唯一权威视觉与交互契约**：macOS 原生纸墨风（无边框静默控件 + 克制磨砂浮层）、宣纸/炭焙默认双主题 Token、单行 `40px` 无边框静默壳体（独立设置/关于窗口沿用 `44px`）、笔直引用/提示块侧线、新增页面与功能一致性施工手册）： [DESIGN.md](../../../DESIGN.md)
  - 注意：旧的液态玻璃控件 / 玻璃圆泡做法（`data-liquid-glass="off"` 属性、外观设置里的玻璃开关）**已下线**；克制磨砂只用于真浮层（命令面板、Popover、菜单、确认弹窗），且只走系统 `prefers-reduced-transparency` 降级，详见 `DESIGN.md` §2.2 与 §3.3。
- 版本历史（Version History）极简设计规范： [version_history_ui_design.md](./version_history_ui_design.md)
- 折镜（FoldingMirror）纸上排版与 12 项动效设计系统： [foldingmirror_theme_and_motion_system.md](./foldingmirror_theme_and_motion_system.md)
- 表格交互整体梳理（不优雅点清单与改进方案）： [table_interaction_review.md](./table_interaction_review.md)
- G003 M4 HTML/MDX 安全评审（sanitize-html、MDX parser、webview 端点与 CSP）： [m4_html_mdx_security_review.md](./m4_html_mdx_security_review.md)
- Apple Liquid Glass 设计规范与接入指南（**仅适用于官网 `apps/site` 展区**的物理光学原理、Token 契约与组件落地；桌面端不再使用这套玻璃控件做法，桌面浮层材质见根 `DESIGN.md` §3.3）： [liquid_glass_design_specifications.md](./liquid_glass_design_specifications.md)
- 官网 Feature 展区视觉与交互设计规范（钉住滚动、基础编辑、端侧 AI、MDX 源码分栏）： [site_feature_sections_design_spec.md](./site_feature_sections_design_spec.md)
- AI 建议视觉与交互规范（宣纸墨韵意境、行内续写与语病标点多步连贯修复系统）： [ai_suggestion_ambient_style_spec.md](./ai_suggestion_ambient_style_spec.md)
- 桌面端界面去 AI 味整理记录（图标、快捷键 keycap、字重、动效、间距与圆角规则）： [unslop_desktop_ui_pass.md](./unslop_desktop_ui_pass.md)
- 设置页分组层级规范（一级分组标题 / 组内小标题 / 字段标签令牌与 24px 组间距离契约）： [settings_section_hierarchy.md](./settings_section_hierarchy.md)
