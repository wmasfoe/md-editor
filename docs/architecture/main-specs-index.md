# `main` 分支行为契约规范索引

> **基线 `main` 提交 SHA**：`39c0caa1893aa92b8cac7e26d0fe500c1d695801`（`v0.28.1`）  
> **来源目录**：`main:docs/agent/specs/`  
> **用途**：本实验分支 `feature/mygo-native-ui-poc` 为纯 Go + MyGo Native UI 重构线，已清理原 TS/pnpm/Rust 文件。为防止 M1–M3 开发期间编辑器交互、CJK 强调、文件关联及保存保护等历史契约漂移，特保留基线 `main` 下全部 17 份规范文件及 `archive/` 的索引。需要查阅原文时，可执行 `git show 39c0caa1893aa92b8cac7e26d0fe500c1d695801:docs/agent/specs/<文件名>`。

## 生效规范清单（共 17 份，位于 `docs/agent/specs/`）

1. **`index.md`** — 规范文档目录与使用触发规则总览
2. **`wysiwyg_selection_integrity_spec.md`** — WYSIWYG 选区完整性回归规范（跨块拖选、atomic range、blockquote/列表/图片/分割线/代码块）
3. **`codemirror_selection_draw_and_overflow_spec.md`** — CodeMirror 选区自绘渲染与跨行边界规范（跨行背景裁剪、行高对齐、macOS 全选路由）
4. **`wysiwyg_table_editing_and_lifecycle_spec.md`** — WYSIWYG 表格编辑与生命周期数据同步规范（cell 失焦提交与 `flushPendingEdits`）
5. **`cross_platform_keyboard_shortcut_spec.md`** — 跨平台快捷键与修饰键对齐规范（macOS 变体字符物理键位兜底、IME 隔离、菜单加速器）
6. **`editor_mode_switch_and_ai_lifecycle_spec.md`** — 编辑器模式切换与 AI 流式生命周期治理规范（`noop` 幂等、切模式清理幽灵建议与状态）
7. **`image_path_resolution_and_directory_creation_spec.md`** — 自定义图片相对路径解析与目录拦截规范（`./`、`../`、`${filename}`、缺失目录弹窗拦截）
8. **`thematic_break_and_block_inclusivity_spec.md`** — 整行块级替换 Inclusivity 与符号型块间距规范（Thematic Break / 表格 / HTML / MDX）
9. **`wysiwyg_virtual_trailing_line_spec.md`** — WYSIWYG 文末虚拟空行规范（`doc.length` 光标落点、单一落脚行、物化与撤销、粘贴/IME）
10. **`codemirror_block_widget_trailing_row_spec.md`** — CM6 块级 widget 的文末落脚行规范（何时补空行与落脚点复用）
11. **`html_block_source_reveal_and_preview_spec.md`** — HTML 块源码展开与预览规范（源码折叠/展开、注释块、与文末虚拟行光标归属）
12. **`editor_interaction_test_discriminating_power_spec.md`** — 编辑器交互测试的区分力规范（回归测试变异验证与七个夹具陷阱）
13. **`codemirror_height_map_and_click_fidelity_spec.md`** — CM6 高度图与点击落点保真规范（垂直间距与点击落点一致性）
14. **`editor_mode_switch_viewport_and_cursor_spec.md`** — 编辑器模式切换视口滚动与光标几何定位规范（WYSIWYG ↔ Source 往返无损保持）
15. **`editor_interaction_tab_and_links_spec.md`** — 编辑器交互契约规范（Tab 归属、裸 URL/尖括号/行内/引用式链接编辑与 `Cmd+Click` 打开、本地/云端图片口径）
16. **`cjk_friendly_emphasis_spec.md`** — CJK 友好强调契约规范（`**加粗**` / `~~删除~~` / `==高亮==` 中文标点邻接规则与边界）
17. **`desktop_system_file_open_spec.md`** — 桌面端系统文件打开契约（文件关联扩展名、macOS 冷/热启动 FIFO 队列、未保存保护）

## 历史归档目录（位于 `docs/agent/specs/archive/`，共 3 份）

早期 Milkdown / ProseMirror 架构的已废弃规范，仅作历史背景参考，禁止在 MyGo 架构中沿用：
- `archive/index.md` — 历史规范归档目录
- `archive/wysiwyg_chinese_ime_composition_layout_spec.md` — Milkdown 中文输入法 composition 行高稳定性规范（已废弃）
- `archive/ai_edit_replacement_preview_spec.md` — Milkdown AI 编辑建议 replacement preview 规范（已废弃）
