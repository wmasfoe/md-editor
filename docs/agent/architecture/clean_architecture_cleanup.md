# 整洁架构清理记录（Beta Rust 编辑器）

用途：记录 2025-12 对 Beta 编辑器做的分层与模块边界清理，作为后续新增编辑能力的结构基线。本文只描述已经落地的代码结构调整；“后续”一节是尚未处理的技术债，不是承诺。

## 一、审计结论

清理前的问题都能在代码里直接定位，不是风格偏好：

| 问题 | 证据（清理前） | 影响 |
| --- | --- | --- |
| 视图是巨型文件 | `packages/editor-gpui/src/typeset_view.rs` 3,696 行，`TypesetView` 28 个字段，一个 `impl` 同时承载按键表、命令执行、光标移动、鼠标命中、绘制、平台输入与测试 | 任何交互改动都落在同一文件；模块边界只体现为空行 |
| 编辑会话是巨型文件 | `packages/editor-core/src/session.rs` 2,386 行，选区、历史、IME、编辑、格式化、列表、表格混在一个模块 | 命令组之间没有可依赖的边界，新增命令只能继续堆在同一个 `impl` |
| 文档模型是杂物间 | `packages/editor-core/src/lib.rs` 1,304 行，文档实体 + 解析器 + 行内分隔符 + 查找 + 统计 + 文本工具 | 改查找要跨越整棵解析器代码；crate 根同时扮演模型、算法和工具 |
| 依赖方向被穿透 | `editor-typeset` 直接依赖 `latex-rust`、`mermaid-rs-renderer`、`image`，`TypesetDocument::parse` 接收具体 `DiagramRenderer` | 排版域被绑死在图像栅格化实现上，无法单独测试或替换渲染后端 |
| 同一语义两份实现 | 词边界同时存在于 `editor-core/src/session.rs`（`word_left`/`word_right`/`word_class`）和 `editor-typeset/src/movement.rs`（`move_word_left`/`move_word_right`/`char_class`），`editor-core/src/lib.rs` 还留了一份 `#[allow(dead_code)] word_range_at` | 删除词和 `Option+方向键` 可能落在不同位置；死代码掩盖了真正的实现 |

## 二、目标结构

依赖方向（箭头表示“依赖”）：

```
apps/desktop ──> editor-gpui ──> editor-typeset ──> editor-core
                      │                                  ▲
                      └──────────────────────────────────┘
```

规则：

- `editor-core` 是领域模型：文档、选区、事务、命令语义、词与偏移算术。不依赖 UI 框架，不依赖渲染器。
- `editor-typeset` 是排版投影：源文本 ↔ 显示文本映射、叶几何、垂直移动。依赖 `gpui-kit` 的排版数据结构，但不负责“把图变成像素”。
- `editor-gpui` 是接入层：GPUI 绘制、平台输入、键盘绑定、鼠标语义，以及图表/公式的栅格化适配。
- `apps/desktop` 是组合根：窗口、文件、设置、AI。

## 三、已完成的清理

### 1. 词与偏移语义收敛到 `editor-core`

- 新增 `editor-core::word`：`WordClass`、`word_left`、`word_right`、`word_range_at`，成为双击选词、删除词、按词移动的唯一实现。
- `normalize_offset`（字素边界吸附）与 `line_range_at` 移入 `editor-core::text`。
- 删除 `editor-core` 根模块里的死代码 `word_range_at`。
- `editor-typeset::movement` 只保留需要几何的垂直移动；词/行导航不再由排版 crate 提供。

效果：`Option+←/→`、双击、删除词共用一套边界，并且可以在没有窗口的情况下单测。

### 2. 图表栅格化从 `editor-typeset` 抽出（依赖倒置）

- `editor-typeset` 新增 `BlockDecorator` trait，`parse_with` / `parse_for_editing` / `parse_at` 接收 `Option<&dyn BlockDecorator>`。
- `diagram`、`math`、`mermaid`、`svg` 四个模块连同 `latex-rust`、`mermaid-rs-renderer`、`image` 依赖迁移到 `editor-gpui/src/diagram/`。
- `DiagramRenderer` 实现 `BlockDecorator`，成为真正的渲染适配器。
- 删掉只用于传递“失败原因”的 `Formula` / `Diagram` / `FormulaError` / `DiagramError`：没有任何调用方读过这些字段，失败语义就是“保留源码”。

效果：排版 crate 不再持有栅格化依赖；图表后端可以整体替换而不触碰投影逻辑。

### 3. 编辑视图按职责拆分（行为不变）

`typeset_view.rs` 拆成 `typeset_view/` 目录，全部模块仍作用在同一个 `TypesetView` 实体上，没有引入第二份状态：

| 模块 | 职责 |
| --- | --- |
| `mod.rs` | 视图状态、公开 API、解析生命周期、`apply`/`reparse` |
| `keymap.rs` | `actions!` 词表、平台按键解析、key context、绑定 |
| `editing.rs` | 插入、删除、剪贴板、撤销/重做、格式化与表格命令 |
| `cursor.rs` | 垂直与行首尾光标移动、目标列保持 |
| `pointer.rs` | 点击落点、拖拽选区、表格手柄、链接点击 |
| `render.rs` | 绘制帧与装饰 |
| `input.rs` | 窗口文本输入目标注册 |
| `ime.rs` / `source_mode.rs` / `find.rs` / `table_handles.rs` | 原有的内聚子模块 |
| `typography.rs` / `image_paste.rs` / `links.rs` | 字体、图片粘贴事务、链接动作 |
| `tests.rs` | 仍然通过真实窗口上下文驱动的交互测试 |

### 4. 双击选词改用 Unicode 词边界

- `word_range_at` 改用 UAX #29 词边界（`unicode-segmentation` 的 `split_word_bound_indices`），不再复用键盘移动的字符类运行。
- 中文/日文按单个表意文字切分，双击 中 只选中这一个字；`a.b`、`hello_world` 这类读者视为一个词的连接保持整体选中。
- 键盘按词移动与删除词仍使用字符类运行（它们要在换行、标点处停下），两套语义的分工写在 `editor-core::word` 的模块文档里。

### 5. `editor-core` 按关注点拆分

- `document.rs`：`MarkdownDocument`、块与行内标记、范围校验的编辑、`block_insert_markdown`。
- `parse.rs`：Markdown → 流块与行内标记（mdast 是依赖边，不是 API）。
- `inline.rs`：强调分隔符的包裹、拆解与排序。
- `find.rs`、`metrics.rs`：查找替换与字数统计。
- `session/`：`command`（命令与错误词表）、`selection`、`history`、`composition`（IME 投影）、`editing`、`format`、`list`、`table`、`tests`。
- 历史的“是否可并入上一步”记账从直接写字段改为 `History::end_join()`，让光标移动成为一个具名边界。

### 6. 排版投影、桌面组合根和测试脚手架拆分

- `editor-typeset/src/lib.rs`（1,371 行）拆成 `document/{mod,parse,reveal,mapping,render}` 与 `tests`：投影构建、局部揭示、偏移查询、元素生成四类职责分开。
- `apps/desktop/src/workspace.rs`（1,061 行）拆成 `workspace/{documents,files,images,ai,hot_exit}`；`workspace/chrome.rs`（961 行）拆成 `chrome/{title_bar,sidebar,drafts,render,host_command}`。
- `editor-gpui/tests/support/native_writing.rs`（788 行）拆成 `native_harness`（两个共享助手）、`native_writing`（行为测试）与 `native_perf`（夹具与延迟测量）。

## 四、后续技术债

当前没有已知的结构性债务阻塞功能开发。新增代码时按下面的归属放，就不会重新长回巨型文件：

| 要加的东西 | 放哪里 |
| --- | --- |
| 新的编辑命令语义（Markdown 规则、事务） | `editor-core/src/session/` 对应命令组 + `editor-core/src/document.rs` |
| 新的排版投影规则、源/显示偏移 | `editor-typeset/src/document/` |
| 新的视图交互、鼠标语义、键位 | `editor-gpui/src/typeset_view/` 对应模块（`pointer`/`cursor`/`editing`/`keymap`） |
| 新的渲染后端（图表、公式、图片格式） | `editor-gpui/src/diagram/`，通过 `BlockDecorator` 注入 |
| 新的桌面能力（文件、设置、AI、会话） | `apps/desktop/src/workspace/` 对应文件 |
| 新的窗口表面（面板、弹窗） | `apps/desktop/src/workspace/chrome/` |

仍然值得留意的点：

- `editor-core/src/table_edit.rs`（772 行）是单一职责模块，但表格结构命令继续增长时应再拆。
- `editor-typeset/src/projection.rs`（648 行）与 `document/mapping.rs` 的边界是“投影构建 vs 查询”，新增映射规则时先判断属于哪一侧。

## 五、验证

每次提交前在仓库根目录执行：

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

清理后的结果：三条命令全部通过，`cargo test --workspace --locked` 共 396 个测试通过（含 1 个 ignored）。拆分过程只移动代码，没有改写逻辑；对比拆分前后原文件的函数名集合，未发现丢失。

对应提交：

- `refactor(editor-core): move word and line boundaries into the core crate`
- `refactor(editor-typeset): invert the diagram decoration dependency`
- `refactor(editor-gpui): split the editor view by responsibility`
- `refactor(editor-core): split the document model and the session by concern`
- `refactor(desktop): split the workspace and its window chrome by surface`
- `test(editor-gpui): split the native writing harness by purpose`
- `refactor(editor-core): use Unicode word boundaries for double-click selection`
