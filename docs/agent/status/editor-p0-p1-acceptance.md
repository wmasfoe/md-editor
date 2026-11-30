# 编辑器 P0/P1 交付与手工验收清单

用途：记录 2025-12 P0（日用门槛）与 P1（写得顺手）两档功能的落地范围、自动化证据，以及必须人工过一遍的步骤。方案里主动放弃的部分单列在文末，不当作已完成。

## 自动化证据

- `cargo fmt --all --check`、`cargo clippy --workspace --all-targets --locked -- -D warnings`、`cargo test --workspace --locked` 全绿，524 个测试通过。
- 每个功能都带测试，位置见下表“自动化覆盖”一列。

## 手工验收

| # | 功能 | 手工步骤 | 自动化覆盖 |
| --- | --- | --- | --- |
| 1 | 代码块高亮 | 打开含 ` ```rust `、` ```js `、` ```mermaid ` 的文档：正文按语言着色；把语言改成 `nonsense` 后回退等宽纯文本；在代码块里打字，其他字节不变 | `editor-gpui` highlight 单元测试、`typeset_view::tests::a_highlighted_code_block_keeps_its_source` |
| 2 | 文件树操作 | File → New Document Here…/New Folder Here…/Rename… 各试一次；右键路径用 Move to Trash（会先确认）；Reveal in Finder；Refresh Folder；确认 `assets/` 等非 Markdown 条目可见、空目录不被隐藏 | `file_ops`（名称规则/冲突/删除校验）、`folder`（扫描与行类型） |
| 3 | 多标签 | 连开两个文件：标题栏下出现标签条；各自输入后 Cmd+Z 只影响当前标签；关掉有改动的标签会先问 Discard/Cancel；**编辑 A 后打开干净的 B 再关窗**，对话框应点名 A（而不是前台的 B），多个脏文档时写成“A 与其余 N 个”；**另开一个标签后对新标签 Save As**，保存完成后新路径落在**发起保存的那个标签**上（标题随之更新、dirty 转干净），前台标签不受影响；**File → New（Undated）后首次 Cmd+S**，标签由 Untitled 变成所选文件名 | `workspace::tabs`（排序/关闭 10 项）、`two_tabs_keep_their_own_history_and_dirty_state`、`a_saved_document_lands_on_the_tab_that_started_the_save`（按标签身份而不是路径匹配保存结果）、`close_warning` 3 项、`a_document_reports_the_name_a_user_recognises` |
| 4 | 自动保存 | 默认关闭；Settings → Editor 打开 Auto save；改一处后停手约 2 秒，状态栏出现 **Autosaved**；**在 2 秒内切到另一个标签并在那里打字**，先前那个文档仍会被写盘（它的计时器属于它自己）；把文件设为只读后编辑，原文件不被破坏 | `workspace::autosave::is_due` 5 项 + `step` 4 项（写/重排/作废的判决）、`TabSet::update_where` 2 项（保存结果落回拥有该路径的标签）、`tests/document.rs::a_failed_write_leaves_the_original_file_intact` |
| 5 | 拖放 | 从 Finder 拖一个 `.md` 到窗口 → 打开；拖一张图片 → 复制进 assets 并在光标处插入；**未命名文档拖入图片** → 先弹保存对话框，存好后插入照常发生（保存结果不会丢）；拖 `.zip` → 状态栏提示只接受文档或图片 | `workspace::drop_target` 6 项 |
| 6 | 行内公式 | 在正文写 `$x^2$` → 显示为公式；写 `$\\thisIsNotACommand{x}$` → 保留源码；光标落在公式内的任意位置，选区覆盖整段 `$...$`；**在表格单元格内写 `$x^2$`** 同样显示为公式（不可绘制时仍显示源码，单元格文本不变） | `typeset::tests` 三个 inline_formula 测试 + 三个 table_cell 测试（渲染 / 保真 / 源映射）、`diagram` 两个 inline 测试 |
| 7 | Frontmatter | File → Edit Frontmatter… 打开面板：预填当前 YAML，改完 Save 后围栏与正文逐字节不变、且整次修改算一步撤销；Cancel 不改文档；没有 frontmatter 的文档会给出提示。另：正文里的 YAML 块仍可就地编辑，Cmd+/ 源码模式仍是原始 YAML | `frontmatter` 单元测试（定位 `---`/`+++`、拒绝正文分割线与未闭合围栏、rebuild 只替换该块）、`frontmatter_renders_as_one_yaml_block`、`source_mode_shows_the_frontmatter_verbatim`、`editing_the_frontmatter_keeps_its_fences` |
| 8 | HTML 块 | 默认显示为 `html` 源码块（标签逐字保留、可直接编辑）；View → Toggle HTML Preview 后，`<b>/<i>/<code>/<s>/<br>` 变成对应文字样式，未知标签仍原样显示；两种模式来回切换后文档内容逐字节不变；源码模式始终逐行原样 | `html_runs` 5 项、`raw_html_renders_as_its_own_block`、`source_mode_keeps_raw_html_verbatim`、`toggling_the_html_preview_keeps_the_source` |
| 9 | 最近文件 | 打开几个文档后关闭窗口再打开 → 欢迎页列出最近文件（含目录），点击可打开；把其中一个文件移走并重启 → 该条消失 | `recent_files` 6 项 |
| 10 | 缩放 | Cmd+= / Cmd+- 逐档缩放，Cmd+0 回到默认；重启后仍是上次的字号 | `workspace::zoom` 4 项、`a_zoom_step_round_trips_through_save` |
| 11 | 跨文件搜索 | 选中一个词，Cmd+Shift+F → 弹出结果列表（文件:行 + 该行文本）；点一条 → 打开该文件并定位到那一行；面板右上 Close 或点击面板外可关闭结果 | `file_search` 7 项 |
| 12 | 文案统一 | 菜单、设置、状态栏、提示、修订横幅全部英文，无中英混排 | `tests/ui_copy.rs` 扫源码断言 |
| 13 | 表格 | 拖动表格左侧行手柄上下移动整行、拖动顶部列手柄左右移动整列（对齐随列一起移动，一次拖动算一步撤销）；单击手柄仍是插入行/列；Table 菜单也提供 Move Row Up/Down、Move Column Left/Right 与 Break Inside Cell（单元格内插入 `<br>`，行列数不变） | `tests/table_reorder.rs` 10 项（单步/多步移动、两端边界、列带对齐、软换行）、`table_handles` 3 项落点测试 |

## 主动放弃的部分（不是遗漏）

- **表格列宽拖拽**：Markdown 表格没有列宽语法，宽度只能存在文档之外，改表格或换机器就会失配。功能未做，原因记录在此。
- **HTML 完整渲染**（浏览器级）：没有浏览器引擎，`Toggle HTML Preview` 只把白名单内联标签映射到已有文字样式，块级结构与属性仍按源码显示。

## 结构性约束（后续改动前先读）

- `vendor/gpui-base` 有三处补丁：`InlineNode::with_source_replacement`（内联对象声明它替换的源码区间）、`Paragraph::set_children`（原地重写段落的 run）、`Table::rows_mut`（解析后仍能改写单元格里的 run，公式在单元格内也成立）。维护约定写在根 `Cargo.toml` 的 `[patch.crates-io]` 注释里。
- 新增功能的位置约定见[整洁架构清理记录](../architecture/clean_architecture_cleanup.md)。
