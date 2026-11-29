# GPUI Beta 交互修复：实施与验收证据

用途：记录 Rust Beta 编辑器交互修复的**已完成工作、实测证据与已知限制**，供 review 与后续接手使用。方案类内容标注为「未实现」，不作为当前实现承诺。

相关来源：审计 [`../review/gpui-beta-editor-interaction-audit.md`](../review/gpui-beta-editor-interaction-audit.md)、需求 [`../specs/editor_interaction_tab_and_links_spec.md`](../specs/editor_interaction_tab_and_links_spec.md)、图片路径 [`../specs/image_path_resolution_and_directory_creation_spec.md`](../specs/image_path_resolution_and_directory_creation_spec.md)、系统打开 [`../specs/desktop_system_file_open_spec.md`](../specs/desktop_system_file_open_spec.md)。

## 当前状态

| 项 | 结果 |
|---|---|
| 门禁 | `cargo fmt --all --check`、`cargo clippy --workspace --all-targets --locked -- -D warnings`（0 警告；`-D` 必须放在 `--` 之后，否则 cargo/clippy 报 `unexpected argument '-D'`）、`cargo test --workspace --locked`（**391 项通过，0 失败**；该数字随测试增加而变，以当次输出为准）、`cargo build --workspace --locked` |
| 1,000 段性能 | 阻断线 **≤50 ms**：最终 HEAD 实测 p95 **30.66 ms** ✅ 余量 19 ms；追踪目标 33 ms 本轮达成，但**独立复跑出现过 36.10 ms**，故 33 ms 属「常达标、偶发超出」，不是稳定保证 |
| 2,000 段性能 | 阻断线 **≤100 ms**：最终 HEAD 实测 p95 **67.60 ms** ✅ 余量 32 ms；追踪目标 45 ms **未达成**，差 22.60 ms（归 G005） |
| macOS 实机验收 | 可自动化部分 **12/12** 通过（新增 A9：最小化后从 Finder 打开，窗口恢复）；人工 7 项全部在**当前候选包 `sha11aecc9b`** 上复核 |

性能数据是同一台 Apple M1 Pro、同一 release 配置、同一 harness 与 fixture 多次复测的**区间**。判断是否退化看 **p50**。

**在 HEAD `7cc54f11` 上复测确认数字仍成立**（此前数字测于更早的提交，中间隔了十余个提交）：

| 规模 | p50 | p95 | p99 | max | 门槛 | 结果 |
|---|---|---|---|---|---|---|
| 1,000 段 | 28.32 ms | 28.48 ms | 28.53 ms | 28.53 ms | 33 ms | 通过 |
| 2,000 段 | 63.57 ms | 65.18 ms | 65.27 ms | 65.27 ms | 45 ms | **不达标** |

`build=7cc54f11` 与 `fixture fnv1a64=0xdedce2a7bacb2352 / 0x146b3d199ec62a3e` 都随输出记录，
所以这次复测与前几次可比。1k 这一轮 35 个样本全部落在 28.06–28.53 ms，**没有离群值**，
是「多数通过、偶发超出」里的好情况；2k 是确定性超出 20 ms，不是抖动。

**在 HEAD `8f9bd4ce` 上再次复测**（本轮又改了图片引用链与守卫，需确认打字热路径未受影响）：

| 规模 | p50 | p95 | p99 | max | 门槛 | 结果 |
|---|---|---|---|---|---|---|
| 1,000 段 | 29.51 ms | 29.93 ms | 30.77 ms | 30.77 ms | 33 ms | 通过 |
| 2,000 段 | 65.78 ms | 66.75 ms | 66.87 ms | 66.87 ms | 45 ms | **不达标** |

`build=8f9bd4ce`，fixture 哈希与上一轮**逐字节相同**（`0xdedce2a7bacb2352` /
`0x146b3d199ec62a3e`），因此两轮可直接对比。1k 从 28.48 变为 29.93、2k 从 65.18 变为 66.75，
都还在既有区间（1k 28.2–30.1、2k 63.1–66.7）内，属于同机噪声，不是回归：本轮改的是
`image_assets::reference_for` 与 `typeset_view` 的插图守卫，都不在输入到绘制的热路径上。

**在 HEAD `c16fb002` 上第三次复测**（这一轮又改了 `session.rs` 的链接转义与 `lib.rs` 的行内格式转义）：

| 规模 | p50 | p95 | p99 | max | 门槛 | 结果 |
|---|---|---|---|---|---|---|
| 1,000 段 | 29.72 ms | 30.12 ms | 30.13 ms | 30.13 ms | 33 ms | 通过 |
| 2,000 段 | 66.56 ms | 67.33 ms | 67.36 ms | 67.36 ms | 45 ms | **不达标** |

`build=c16fb002`，fixture 哈希仍逐字节相同。1k 的 30.12 与 2k 的 67.33 都贴着此前区间上限
（30.1 / 66.7）略高一档，属于同机噪声而不是回归：本轮两处改动都在格式命令与插图路径上，
不在输入到绘制的热路径。**这也说明 1k 的余量只有约 3 ms，2k 差 22 ms** —— 与既有结论一致，
不改变判断。

**在 HEAD `07993e31` 上第四次复测**（本轮最后两处生产改动：代码段解包、URL 里的 `&`）：

| 规模 | p50 | p95 | p99 | max | 门槛 | 结果 |
|---|---|---|---|---|---|---|
| 1,000 段 | 29.03 ms | 30.54 ms | 30.87 ms | 30.87 ms | 33 ms | 通过 |
| 2,000 段 | 64.74 ms | 67.66 ms | 67.80 ms | 67.80 ms | 45 ms | **不达标** |

`build=07993e31`，fixture 哈希四次逐字节相同。四轮复测的 1k p95 依次为 28.48 / 29.93 / 30.12 /
30.54，2k 为 65.18 / 66.75 / 67.33 / 67.66 —— **两个规模都呈单调小幅上升**。本轮七处改动都在
格式命令、链接粘贴与插图路径上，没有一处进入「输入到绘制」热路径，fixture 哈希不变也说明被测
文档没变，所以这不是回归。

**上升的原因查到了一部分，是实测不是推测**：重测前发现**上一轮验收脚本启动的应用实例仍在运行**
（`pgrep -f "Inkpoint GPUI Preview"` 命中 pid 7375），而脚本注释里写明了它故意不结束实例——
「that app may hold unsaved work, and ending it is the operator's decision」。杀掉它之后立刻重测：

| | 杀实例前 | 杀实例后 |
|---|---|---|
| 1k p95 | 30.54 ms | **30.18 ms** |
| 2k p95 | 67.66 ms | **66.64 ms** |

所以「背景负载」这个说法里至少有一半是**我自己留下的进程**，可以量化。但它只解释了一部分：
30.18 仍高于最早的 28.48，说明还有别的负载（`dasd` 当时占 95.6% CPU，8 核负载 5.0）。
**结论仍然是「1k 贴线、2k 确定性不达标」不变**；但下一轮 G005 完成后若 1k 仍贴 33 ms，
应当先在真正空闲的机器上重测基线，再判断增量解析的实际收益，否则会把负载差异当成优化效果。

**1,000 段不是稳定通过，是「多数通过、偶发超出」。** 九次复测里八次 p95 在 28.6–29.4 ms、一次 34.80 ms；另有一轮在机器同时跑构建时测得 p50 30.08 / p95 33.17。样本显示主体稳定在 27.8–28.8 ms，p95 偶发超标由**单个离群样本**造成——35 个样本的 nearest-rank p95 取第 2 大值，一个离群值就能决定成败。详见下方「离群值的性质」。

**2,000 段是确定性不达标**，与 1k 的抖动性质不同，不应混为一谈。

35 个样本在文档内**5 个编辑位置**轮转采样（`spread_carets`，每位置先热身）。早期版本 35 个样本全取自同一个 caret，测的是单点抖动而非「打字过程中的延迟」。

**改正一处我先写错过的结论。** 改成 5 点采样后我只跑了一次，看到 1k p95 28.24→28.67 ms、2k 65.42→64.05 ms，就写下「数字几乎没变，说明延迟在各位置均匀，此前结论不受影响」。复测后这个说法不成立：

| 1k p95（5 点采样，九次复测） | 门槛 33 |
|---|---|
| **34.80 ms**（1 次） | ❌ **超出** |
| 28.64 / 28.70 / 28.70 / 28.75 / 28.79 / 29.12 / 29.17 / 29.38 / 29.43 ms（8 次） | ✅ |

**1k 门禁是抖的：九次里一次不达标（约 11%）。** 逐 caret 归因显示这不是某个位置慢——五个位置各自 p50 都在 28.65–28.90 ms。所以「位置均匀」这半句成立，但「数字几乎没变、此前结论不受影响」是错的：**单次运行不足以支撑那个判断，我不该只跑一次就下结论。**

对交付的实际含义：1k 门槛不是稳定通过，而是**多数通过、偶发超出**。这与 2k 的确定性不达标是两种不同的问题，不应混为一谈。

**离群值的性质：已查清，是尾部噪声，不是整轮抬高。**

又跑了六轮并保存了全量 `samples_ms`。第 3 轮复现了同一模式：

| 轮次 | min | p50 | p95 | max | 最大 5 个样本 |
|---|---|---|---|---|---|
| 1 | 27.80 | 28.27 | 28.52 | 28.56 | 28.48 / 28.49 / 28.50 / 28.52 / 28.56 |
| 2 | 27.83 | 28.27 | 28.63 | 30.07 | 28.51 / 28.57 / 28.58 / 28.63 / 30.07 |
| **3** | **27.82** | **28.41** | **32.29** | **36.03** | **30.55 / 30.91 / 30.94 / 32.29 / 36.03** |
| 4 | 27.75 | 28.22 | 28.75 | 30.56 | 28.51 / 28.55 / 28.60 / 28.75 / 30.56 |
| 5 | 27.83 | 28.15 | 28.64 | 28.67 | 28.47 / 28.47 / 28.53 / 28.64 / 28.67 |
| 6 | 27.82 | 28.24 | 28.79 | 29.48 | 28.36 / 28.37 / 28.37 / 28.79 / 29.48 |

第 3 轮的 **min 仍是 27.82、p50 仍是 28.41**，与前五轮完全一致，只有尾部 5 个样本抬高到 30.5–36.0。所以这是**尾部噪声**，不是整轮抬高。

**这里要更正我此前的一处说法**：上一轮我写「只有一次整轮被抬到 34.80 ms，属于整轮级别的抖动」——那句话是**没有依据的**，当时我没有保存样本列表，只是看到 p95 高就推测成整轮。现在有了数据，结论相反：整轮没有被抬高，是尾部。

**由此得出的真正问题不是抖动来源，而是门禁的统计设计**：35 个样本的 nearest-rank p95 取的是**第 2 大值**（`sorted[ceil(0.95*35)-1] = sorted[33]`）。也就是说，**一个离群值就足以决定 p95**。第 3 轮里 32.29 恰好是第 2 大值，而第 3 大值只有 30.94——两者差 1.35 ms，却因为排名位置决定了达标与否。

所以 1k 的准确描述是：**分布主体稳定在 27.8–28.8 ms，远低于 33 ms 门槛；p95 偶发超标由单个离群样本造成，不代表主体性能**。这不等于「1k 不达标」，也不等于「1k 稳定达标」——它是「主体达标，尾部指标对单点噪声敏感」。

若要收紧这个指标，做法是增加样本数（p95 的排名随之后移，单个离群值不再决定结果）或同时报 p99/最大值。这是测量设计问题，不是应用性能问题。

复现命令：

```
cargo test --release --locked -p inkpoint-editor-gpui --lib \
  native_long_document_input_to_paint -- --ignored --nocapture --test-threads=1
```

该测试带 `#[ignore]`，**CI 不执行**（测试规格要求同机 release 35 样本，不适合放 CI）。所以 2,000 段的性能回归只能靠手动执行这条命令发现。

## 已修复的交互缺陷

按审计矩阵归集，每项都指明生产入口而非仅测试。

| 矩阵 | 修复内容 | 关键位置 |
|---|---|---|
| CJK-01 | 全角标点邻接时 CommonMark flanking 双侧失败，`**「a」**到**「b」**` 把 `到` 加粗。按 CJK-friendly amendment 把 CJK 标点重写为等字节长度普通汉字后再解析，偏移量全部保持有效 | `editor-core/src/cjk.rs` |
| FENCE-01 | 代码体首字节退格曾吞掉开围栏换行，把代码并进 info string。新增边界检测并拒绝该次删除 | `editor-core/src/fence.rs` |
| TABLE-PASTE-01 | 多行文本曾把表格拆成段落+新首列。改为按历史单格序列化语义折叠换行、转义竖管 | `editor-core/src/session.rs` |
| TAB-01 | 正文 Tab 曾在光标处插入字面 tab。改为两空格行缩进并保持光标在同字符，列表规则仍优先 | `editor-core/src/session.rs` |
| TABLE-EXIT-01 | 文末表格下方输入曾接进最后一个单元格（EOF 偏移在表格内）。同一编辑内先补段落分隔 | `editor-core/src/table_navigation.rs` |
| TABLE-HANDLE/COL/GUARD/RAGGED/ALIGN | 新增 `table_edit`：行/列插删与对齐。插入重建（ragged row 需补齐），删除字节手术（保住其它字节、竖管、空格）。不可表示时返回 `None` 而非半应用 | `editor-core/src/table_edit.rs` |
| TABLE-HANDLE（可视控件） | 行/列手柄：按已布局矩形放置并命中测试（纯几何），视图负责分组、指针跟踪、点击路由与绘制。仅提供插入，删除与对齐留在 Table 菜单 | `editor-typeset/src/table_handle.rs`、`editor-gpui/src/typeset_view/table_handles.rs` |
| FIND-01/02 | 曾用缓存区间替换，产生 `XoneDOGt two`。改为先重定位活匹配再走 guarded 路径；记录产生匹配的 query 而非回读输入框 | `editor-gpui/src/find.rs` |
| TABLE-NAV-01 | 表格内 ↓ 曾跳过整表（垂直移动按 leaf 走，表格是一个 leaf）。先走核心单元格导航 | `editor-core/src/table_navigation.rs` |
| TAB-01/TABLE-SOURCE-01 | 源码模式曾占用表格上下文导致 Tab 增行；普通正文折叠光标没有 Tab 绑定。按模式分流 | `editor-gpui/src/typeset_view.rs` |
| VIEW-01 | 切源码模式曾跳回屏外光标。切换前记住顶部 source offset，切换后恢复 | `editor-gpui/src/typeset_view/source_mode.rs` |
| LINK-01..04 | 普通点击曾把 URL 交给外部打开；`#fragment` 也被交出去。改为普通点击选中标签可编辑、修饰键才跟随；锚点在编辑器内解析（全角标点、中文、百分号编码、重名标题、空片段、未命中）；本地链接按文档目录解析 | `editor-core/src/links.rs`、`apps/desktop/src/link_target.rs` |
| IMAGE-01 | 相对图片曾送到 HTTP 客户端。新增本地路径解析，远程/内联保持默认 | `editor-gpui/src/image_source.rs` |
| IMAGE-02/03 | `${filename}`/`./`/`../`/绝对目录、正斜杠引用、符号链接逃逸拒绝、缺目录先确认（取消无副作用） | `apps/desktop/src/image_assets.rs` |
| AI-01 | 切模式后旧建议仍可接受。新增 mode generation，suggestion 与 paste target 均携带 | `editor-core/src/session.rs` |
| DRAFT-01..04 | 恢复改为一步可撤销；pending draft 与 hot-exit session 拆成两个持久 owner；原文件消失的具名草稿可恢复；未命名中文草稿 caret 往返 | `apps/desktop/src/session.rs` |
| OPEN-01..04 | 单次回调只取第一个路径、队列项无身份。改为全部 URL 入队 + **内容派生的 identity**（`路径:批内序号`）+ 在途重复按 identity 丢弃 + FIFO + ingress 日志；忙时等待而非静默消费丢弃。identity 早期嵌了每次回调自增的 delivery 号，导致去重永不命中；时间窗方案经实测会丢弃合法重开（A5 失败）已否决，去重范围限定为「仍在队列中的重复」，并写明超出该范围不可区分 | `apps/desktop/src/system_open.rs` |

## 判别力证据（在基线 `beta@2e5f5d47` 上实跑）

把基线 checkout 出来跑同一批测试，结果不是「全部转绿」那么简单：

| 测试集 | 基线表现 |
|---|---|
| `editor-core/tests/audit_reproductions.rs`（6 项） | **3 项断言失败**：CJK 强调把 `到` 加粗（`got ["到"]`）、代码体首字节退格吞掉围栏换行、多行粘贴拆断表头列数 |
| 同上另外 3 项 | **通过**，且这是设计意图——它们是 companion 守卫，断言「修复不得放宽既有语义」 |
| `editor-gpui/tests/audit_reproductions.rs`（6 项） | **编译失败**：`mode_generation` 等在基线上不存在 |

需要区分：gpui 那 6 项证明的是「API 不存在」，不等于「行为错误」。真正的行为证据是 core 那 3 项断言失败，以及 find 的复现——把 `find01` 注入基线后实跑，产出正是审计记录的 `XoneDOGt two`。

既有测试的处理逐项核对：

| 测试 | 处理 |
|---|---|
| `tab_outside_a_table_keeps_text_input_behavior` | **改写并更名**为 `tab_on_plain_prose_indents_the_line`。原断言锁定「正文 Tab 插入字面 `\t`」，审计判定为缺陷；按历史用户契约改为「缩进两空格」 |
| `find_options_and_replacement_work` | **未改动**，与基线逐字节相同。find 缺陷由**新增**的 `find01_*`/`find02_*` 覆盖 |

## 收尾自查修掉的缺陷（29 项）

交付前逐项审计自己新增的代码，每项都先写探针确认旧行为，再改成回归测试。分三类：应用缺陷 22 项、性能缺陷 3 项（另有 1 项记录未修）、验收脚本缺陷 4 项。

其中 5 项是在一轮独立审查超时之后，沿着它留下的线索自己探针确认的（下表末 5 行）。审查本身没有产出结论，但它指出了该看哪里，这已经够用。

### 应用缺陷（22 项）

| 缺陷 | 修复前实测 |
|---|---|
| 表格手柄悬停高亮不跟随指针 | 组内移动时整组仍可见，重绘判定只看可见性 |
| 删除最后一张表后手柄残留 | 无表格时跳过重建，保留上一帧的组，形成可点击但指向不存在表格的控件 |
| `cell_at` / `table_cells_at` / `document_table_cells` 无生产调用方 | 仅测试引用；生产走 `table_cells_in` |
| `TableCell::table_start` 无生产读取方 | 仅测试引用；分组由 `Vec<Vec<..>>` 嵌套表达 |
| 链接路径百分号编码未解码 | `my%20file.md` → `Missing("...my%20file.md")`，而 `my file.md` → `Document` |
| 指针移出编辑区后手柄残留 | 移出无 mouse-move 事件，位置保持陈旧值 |
| `${filename}` 可逃出子目录 | 文档 `...md` 的 stem 是 `..`，`./assets/..` 归一化到文档目录本身 |
| 含全角标点的行内代码丢失 code mark | `` `「a」` `` → 0 个 mark，`` `a` `` → 1 个 |
| 含全角标点的围栏语言解析失败 | ` ```「rust」 ` → `language=None`，` ```rust ` → `Some("rust")` |
| 围栏守卫在容器内失效（**回归，我自己引入**） | `> ```rust` 的围栏行以 `>` 开头，预筛答 `false`，Backspace 把代码并进 info string：`> ```rust> fn main() {}`。在 `a59f5c66^` 上实跑同一输入，旧代码保持不变 |
| CJK 链接/图片目标泄漏替代字符 | `[文档](文件「甲」.md)` → 目标 `文件一甲一.md`，点开去找不存在的文件 |
| 仅表头的表格插行后被拆开 | `\| a \| b \|\n\|   \|   \|\n\| - \| - \|` 解析成段落 + 表格，表头脱离表格 |
| 容器内表格的单元格切分错误 | 引用块/列表里的 3x2 表报 **8 格**而非 6，多出的格子内容是 `"> "`、`"  "` |
| 图片目录含空格时引用完全不渲染 | 目录设成 `./My Images` → `![图](./My Images/a.png)` 不是链接，0 个 image mark；干净路径 1 个 |
| 空行在视口顶部时模式切换丢失阅读位置 | 空行块有 `block_ranges` 但 `span()` 是 `None`，而 `top_source_offset` 读 span，于是返回 `None`、退回按光标定位 |
| 图片引用里的 `&` 被当成字符引用解码 | `<./a&amp;b.png>` 解析回 `./a&b.png`，是**另一个文件**；括号只让目标合法，不阻止解码 |
| 图片目录里的反斜杠被改写成 `/` | 目录 `./a\b` 输出 `./a/b/image-….png`，指向一个不存在的另一个目录 |
| 插图守卫过度解转义（**回归，我自己引入**） | `expected_destination` 剥掉任意字符前的反斜杠，`./a\b.png` 被读成 `./ab.png` 而拒插——而它能正确往返 |
| 粘贴链接的两半都不转义 | 选 `a]b` 得到 `[a]b](url)`，链接文字只有 `a`；URL 以 `)` 结尾时目标少了 `)` |
| 行内格式只覆盖选区的一部分 | 选 `a**b` 加粗得到 `**a**b**`，加粗范围只有 `a`，`b**` 变成字面量 |
| 代码段解包按固定分隔符剥离（**回归，我自己引入**） | 全选 `` `` `b `` `` 再切一次得到 `` ` `b ` ``：内边距留下、围栏缩成一个反引号 |
| 粘贴链接目标的 `&` 不转义 | `?a=1&amp;b=2` 解析回 `?a=1&b=2`、`?q=x&lt;y` 回 `?q=x<y`、`?q=&#65;` 回 `?q=A`，都是另一个 URL |

最后七项里，五项是同一个形状：**把用户文本直接拼进 Markdown 而不转义**，只是发生在五条不同的写出路径上（图片引用、图片目录、粘贴链接的链接文字与目标、行内格式）。它们都能由普通编辑触发——`cmd-b`/`cmd-i`/`cmd-e`/`cmd-shift-x` 是默认快捷键，粘贴 URL 走 `cmd-v`——而且失败都是静默的：内容写进去了，只是不是用户要的那个。

另外两项是我修这些时**自己引入的回归**：插图守卫过度解转义，以及代码段解包按固定分隔符剥离。前者当前用户触发不到（生产端总会给含反斜杠的目标加括号并转义），后者能触发：全选 `` `` `b `` `` 再切一次得到 `` ` `b ` ``。这两项是「先写探针、再改回归测试」这条流程救回来的——测试同时覆盖包裹与解包两个方向，才抓到只改了一半。

行内格式那条还牵出另一个我自己的错：`selection_after` 按原始长度算，转义让 body 变长后选区会短一截，再切一次就把片段又包了一层（实测输出 `****a\\\\****b**`）。

前九项与更早的五项各自同源。前九项里最后两条（CJK 行内代码、围栏语言）同源：解析结果来自 CJK 改写文本，却拿去原文查找。抽出 `find_parsed_value` 回退到改写文本查找——因改写保持字节长度，偏移对原文有效。

后五项里 CJK 链接目标那一条是同一个根因的另一面：`find_parsed_value` 修好了「按改写文本查找位置」，但**发布出去的值本身**仍是改写文本，所以目标串里带着 `一`。修法是拿改写值回到源字节取原文（`original_parsed_value`），而不是只修查找。

围栏那条尤其值得记：它是我自己的性能优化引入的回归，而我在同一次提交的注释里就写了「预筛过严会静默禁用原逻辑，比性能问题更糟」——我证明了它对我想到的围栏形式是宽松的，没想到容器前缀。**失败模式是静默的**，所以只有专门针对容器写测试才抓得到。

### 性能缺陷（3 项已修，另 1 项记录未修）

| 缺陷 | 修复前 | 修复后 |
|---|---|---|
| 退格每次完整解析文档 | 1k **8.47 ms** / 2k **18.56 ms** | **2.6 µs** / **4.3 µs** |
| Enter 与上下方向键每次完整解析文档 | 1k **8.4 ms** / 2k **18.6 ms** | **4.7 µs** / **14 µs** |
| 含标题/表格的文档每次按键解析**三次** | 1k 带标题 p95 **36.20 ms**（门槛 33 ❌） | p95 **28.24 ms** ✅ |

前两处都是「渲染已解析过一遍，下游又解析一遍」。修法都是文本预筛，且预筛**过严会静默禁用原逻辑**（比性能问题更糟），所以有测试锁住宽松度：围栏的各种写法（波浪线、缩进、tab 缩进、info string 带尾空格、首行空）逐一对照解析器答案；表格覆盖无外竖管的写法。

第三处更隐蔽，也值得单独说明，因为它同时暴露了门槛本身的盲区：

`parse_projection` 用一次解析建渲染树，然后分别调用 `MarkdownDocument::blocks()` 和 `inline_marks()`，**两者各自调用一次 `to_mdast`**。`blocks()` 只在标题或表格需要 `content_range` 时被调用，所以这次多余解析只出现在「像真实文档」的文档上，而性能门槛的 fixture 是纯段落 `(0..blocks).map(perf_paragraph).join("\n\n")`，**永远不触发它**。

| 条件（1,000 段，同一 harness） | p95 | 门槛 33 |
|---|---|---|
| 加一个标题，修复前 | **36.20 ms** | ❌ |
| 加一个标题，修复后 | **28.24 ms** | ✅ |
| 仅 stub 掉第三次解析（隔离测量） | 28.46 ms | — |

一个标题就值 **7.7 ms** 的 33 ms 预算，足以把原本达标的文档推过门槛。修法是 `blocks_and_inline_marks()` 共用同一棵 AST，等价性测试断言它与两个单产物方法返回完全一致。fixture 已改为「标题 + 段落」让门槛守住这条路径（fixture hash 随之变化，与更早运行不可比）。

2,000 段的收益更大，但**仍不达标**。同一 fixture（标题 + 2,000 段，`fnv1a64=0x146b3d199ec62a3e`）：

| 条件 | p50 | p95 | 门槛 45 |
|---|---|---|---|
| 修复前 | **80.86 ms** | **82.70 ms** | ❌ |
| 修复后 | **63.07 ms** | **65.42 ms** | ❌ |

即这次修复把 2k 拉低了约 **17.8 ms（−22%）**，与 1k 的 −22% 一致，说明它确实作用在同一条路径上；但距离 45 ms 门槛还差约 18 ms，仍需增量解析。

（修复前的 2k 数字是单次测量：门槛测试在 1k 就断言失败并中止，所以 2k 只能用临时探针单独测出。这也是它长期没被发现的原因之一。）

**记录而未修**：桌面端大纲在打开 Outline 标签时每次编辑重新解析全文（1k **11.45 ms** / 2k **35.07 ms**）。改法有三个实测确认的取舍：解析器把 `标题\n====` 认作 Setext 标题而扫源码会丢、围栏内 `#` 需第二个状态机、源码模式用的 `plain_source` 对 `# 标题` 产出 0 个 heading（改读投影会让源码模式下大纲变空）。建议修法：把标题提取下沉到 `editor-core` 一次扫描，同时服务大纲与锚点链接。

### 验收脚本缺陷（4 项）

| 缺陷 | 症状 |
|---|---|
| 异步日志竞态 | `rm -f` 清空日志与应用的异步追加竞争，下一步读到上一步残留行 → 随机假失败 |
| `grep -c` 双零 | 空文件上 `grep -c .` 打印 `0` **且**以状态 1 退出，`\|\| echo 0` 再追加一个 `0`，变量变成 `"0\n0"` → `$((...))` 报 `syntax error` |
| fixture 缺失 | 脚本 `open` 了 `$DOCS/plain.md` 与 `$DOCS/含 空格#井号 中文.md`，却从不创建它们。空 root 下 `open` 无物可投递，A2–A5 各烧 30 s 后报 "no ingress" → **7/4**，四个假失败看起来像投递缺陷。此前所有 10/10 都依赖我手工准备文件，脚本不自足 |
| 已运行实例静默失效 | `open -a ... --env` 只对新启动进程设置环境变量；应用已运行时打印 "was already running ..." 但**退出码仍 0**，`INKPOINT_DATA_ROOT` 不生效、回落真实目录。原脚本在 5 次 `launch` 后才由 A7 检查，前 6 项已在真实目录跑完 |

后两项已修：脚本自建 fixture（空 root 连跑两次 **11/11**），并加 A0 守卫在开跑前硬失败（实测退出码 1，真实目录文件数 58→58 未变）。

## 测试规格覆盖度

矩阵 ID 与测试的对应关系分三类：

1. **测试名带 ID**（24 个）：AI-01、ALIGN-01、CJK-01、COL-01、DRAFT-01..04、EXIT-01、FENCE-01、FIND-01/02、GUARD-01、HANDLE-01、NAV-01、OPEN-01..04、PASTE-01、RAGGED-01、SOURCE-01、TAB-01、VIEW-01。
2. **功能有测试但测试名不带 ID**（9 个）：IMAGE-01..03、LINK-01..04、IME-01、TABLE-NAV-02。这是可追溯性断裂，不是覆盖缺失——审阅者无法从矩阵 ID 反查测试。
3. **本轮补上的真实缺口**（3 个）：`PERF-MIXED-01`（此前完全缺失，G003 目标明确要求「性能变更后复查表格、Mermaid、中文组合」）、`TABLE-MODE-01`（原有 mode 测试只用段落加粗）、`TABLE-NAV-02` 的单元格内软换行（原有测试用普通段落）。

## G005（2,000 段 p95 ≤45 ms）已由需求方决定降级为技术债

2026-11-29，需求方在评估两条路后选择**不 fork 依赖**，把 45 ms 记为已量化的技术债，
不再作为本次交付的阻断项。最终 HEAD 实测 2,000 段 p95 **67.60 ms**（同日独立复跑 66.10 ms，属同机波动）；阻断线 ≤100 ms 通过。

**为什么当时判它需要 fork（实测，不是推断）**：逐块解析要复用渲染树，但块内 span 是块相对的
（`parse_markdown("# 标题")` → `0..8`），而 `Paragraph.span` 是 `pub(super)`、`set_span` 是
`pub(crate)`，外部既读不到也改不了；`MarkdownExtensions` 也没有 base offset 字段。
替代路线「改用 editor-core 的块范围当叶子 span」已被实测推翻：叶子 span 必须与渲染后文本一致，
拿源码范围（含 `#`/`**`/`|`）会越界（`index <= geometry.len()` 断言失败）。

**将来若要偿还，路径与代价**：

| 项 | 内容 |
|---|---|
| 需要 fork | `gpui-base`，把 `Paragraph.span` 放开（补丁面只这两处可见性） |
| 再加 | `editor-core` 增量解析（只重解析改动块） |
| 单独效果 | 只做渲染树约 46.2 ms、只做 core 增量约 48.7 ms，**都不达标** |
| 一起做 | 约 27.8 ms，过 45 ms 且余量充足 |
| 停止条件 | 缓存命中率 <50% 时改走「只解析视口」，不要继续调命中率 |
| 等价性门槛 | 随机 200 步编辑后 `blocks`/`block_ranges`/`leaf_spans`/`inline_marks` 与整篇解析逐字段相同 |

## 中间轮次的取证（2026-11-29 17:00）——已被下文 A9 修复取代

> **本节记录的 `sha9c44db2f` 已不是最终包。** 之后为修 A9 改了 vendored `gpui-pre-macos` 与打开路径，
> 按「生产改动即作废旧候选包」的规则，本节数字仅作历史对照；当前有效证据见下方「新发现：最小化…」
> 一节（`sha11aecc9b` / 构建产物 `874b5c6e` / 包内 `28b56570`）。

上一版把候选包 `sha2d9fa647` 的 A 类 11/11 当成最终代码的证据，**这是错的**：其后仍有生产提交
（`3af11f2f` editor-core、`fbae8c65` editor-core+view、`2070a6d4` system_open 去重）。按本仓库
「证据作废判据」，生产改动一旦进入二进制，旧候选包即作废，必须重新打包并连跑两次。上一版声称
「产物哈希 21a2d8b4 未变」用的是**没有重新构建的旧产物**，不构成对最终代码的构建证据。

重新取证的结果：

| 项 | 值 |
|---|---|
| 候选包 | `0.23.4-beta.sha9c44db2f`（HEAD `9c44db2f`） |
| 打包前构建产物哈希 | `335d01e4…`（更早的 `164d8460…`、`21a2d8b4…` 均已作废） |
| 包内二进制哈希 | `5a5d3ff9…`（更早的 `8ea24ea5…`、`6957a709…`） |
| A 类（当时） | **11/11 × 2**，日志 `run-sha9c44db2f-1/2.txt`；当时尚无 A9。**现已作废**，见下文 |
| B8（受 `system_open` 改动影响） | 在最终构建上重跑通过：对话框按钮 `Save / Discard Changes / Cancel`，点 Discard 后 `t.md` md5 仍为 `14e08bef…`、磁盘内容未变、窗口切到 `u.md` |
| 性能（最终 HEAD） | 1k p50 29.73 / **p95 30.66**（阻断线 50 通过，追踪 33 达成）；2k p50 66.30 / **p95 67.60**（阻断线 100 通过，追踪 45 差 22.60） |

`system_open` 的时间窗去重被**实测否决**：750 ms 窗口会把「用户重开同一文件」当成重复唤醒丢弃，
A5 因此失败（A3/A4 只是碰巧只检查投递记录）。已撤回，改为不去重并把原因与后果写在模块注释里 ——
宁可留一条有记录的局限，也不把窗口调到「刚好让测试变绿」。

## OPEN-02（重复唤醒去重）的实现与取舍（2026-11-29）

审计指出最初的处理是**删掉需求**而不是实现它，这条成立。根因不在去重逻辑，而在 identity：
它嵌了每次 `on_open_urls` 回调自增的 delivery 号，于是重发的回调永远得到新 identity，
无论 `consumed` 集合还是队列内检查都不可能命中。**测试当年靠手工重建 identity 制造重复，所以一直绿。**

改法是让 identity 内容派生（`路径:批内序号`），重发的回调因此复现同一个 identity，重复在入队时被丢弃。

**去重覆盖范围如实限定**：只覆盖「原件仍在队列中」的重复。原件交给工作区之后，同一 URL 列表与
「用户主动重开」在数据上不可区分 —— 验收步骤 A3、A5 正是后者，必须继续工作 —— 因此其后的重复按新请求处理。
时间窗方案先实现过并被实测否决：750 ms 会把合法重开丢掉，A5 失败（A3/A4 只因只检查投递记录而未暴露）。
`consumed` 集合已删除：配合「排空即清空」它不会比队列内检查多覆盖任何情况。

实测：新候选包 `sha9c44db2f` 上 A 类 **11/11 两次**，A4、A5 均通过。

## 新发现：最小化状态下从 Finder 打开，窗口不恢复（未修，需决策）

brief 第 4 检查点要求验证「Finder 打开与置前」，规格还要求覆盖**最小化**场景。这一项此前从未测过
（G001/G002 都把它留给 G004，而 G004 的脚本与 B 类清单里都没有窗口状态断言，ingress 只记
`delivered`/`consumed`）。

**实测（最终包 `sha9c44db2f`）**：

| 步骤 | 观测 |
|---|---|
| 冷启动打开 `a.md` | 前台是应用，窗口 `a.md — Inkpoint`，可见 |
| 应用已开时从 Finder 打开 `b.md` | 文档切到 `b.md` ✅，应用在前台 ✅ |
| 最小化窗口（`AXMinimized = true`）后从 Finder 打开 `c.md` | 文档切到 `c.md` ✅、应用在前台 ✅，但 **`AXMinimized` 仍为 `true`**，窗口没有恢复 ❌ |

截图 `win_min.png` 可见：激活后菜单栏是应用名，但屏幕上没有它的窗口。

**根因在依赖**：`gpui-pre-macos-0.3.12/src/window.rs:1812-1831` 的 `activate()` 只调用
`makeKeyAndOrderFront`，**没有 `deminiaturize`**；macOS 上对已最小化的窗口调用前者不会还原。

**已固化为验收脚本的 A9（阻塞项）并已修复**：脚本先最小化窗口，再从外部投递另一文件，断言
`AXMinimized == false` 且窗口标题已切换。修复前如实为 11/12：

```
FAIL  A9 minimised window not restored on Finder open:
      AXMinimized=true title=含 空格#井号 中文.md — Inkpoint
```

**修复需要两件事同时成立，缺一不可**（这也是我第一版补丁无效的原因）：

1. **依赖补丁**：`gpui-pre-macos` 的 `activate()` 在 `makeKeyAndOrderFront` 之前补
   `if window.isMiniaturized() { window.deminiaturize(None) }`。macOS 上已最小化的窗口仍报
   `isVisible == true`，只 order front 不会还原。
2. **打开路径调用它**：`main.rs` 在 `open_path` 之后补 `window.activate_window()`。原先打开文件只调
   `cx.activate(true)`（应用级激活）+ `open_path`，**从未调用窗口级 activate**，所以只打补丁等于没打。

补丁以 `[patch.crates-io] gpui-pre-macos = { path = "vendor/gpui-pre-macos" }` + vendored 副本形式落地
（544 KB），与上游的全部差异就是那三行。**升级 gpui 时必须重新核对这处补丁**。

**修复后实测：A 类 12/12，连跑两次**，且是从干净的 HEAD 打的包：

| 项 | 值 |
|---|---|
| HEAD | `11aecc9b` |
| 候选包 | `0.23.4-beta.sha11aecc9b` |
| 打包前构建产物 | `874b5c6e…` |
| 包内二进制（ad-hoc 签名后） | `28b56570…` |
| 日志 | `run-sha11aecc9b-1.txt` / `-2.txt`，各 `passed=12 failed=0` |
| A9 输出 | `PASS A9 minimised window restored and switched on Finder open` |

B8 在补丁后构建上复验通过（打开路径改动影响它）：Discard 后 `t.md` md5 仍 `14e08bef…`、窗口切 `u.md`。

## 需求方实机复核这 4 项的结果（2026-11-29 晚）

需求方亲自在打包应用上执行了「已知边界」里那 4 项，结果如下——其中两项暴露出真实问题，
因此这一节**取代**下方「未做实机复核」的表述。

| spec ID | 需求方实测结果 | 处置 |
|---|---|---|
| 表格手柄 | **通过**：鼠标移到表格左侧行手柄上、点击可插行 | 无改动 |
| 链接与 fragment | **功能通过**（⌘+左击跳转成功），但发现**光标定位缺陷**：所见即所得模式下光标停在标题**上一行**，源码模式正常（需求方提供了两张对比截图） | **已修复**，见下 |
| 模式视口 | **行为与设计不符预期**：切模式后光标源偏移未变，但其在编辑区内的**相对位置变了** | 见下「设计取舍待确认」 |
| 草稿重启 | 需求方决定**等 PR 合并后再测** | 待测 |

### 已修复：fragment 跳转的光标落在标题文字内

根因：`resolve_anchor` 返回的是标题**行首**（`#` 的位置），而渲染视图把「块头偏移」映射到标题
**上一行**的空白光标行——因为标题自己的光标行从内容起点开始。`Heading` 因此新增 `caret_offset`
（内容起点），`resolve_anchor` 改为返回它，两种模式下光标都落在标题文字上。三个断言旧值的测试已更新，
并新增 `a_fragment_jump_lands_inside_the_heading_text` 钉住意图。

### 设计取舍待确认：切模式后的「阅读位置」指什么

`set_source_mode` 保存的是**视口顶部的块偏移**（`top_source_offset`），切模式后把它恢复，
所以「顶部内容不变」是有意为之；代码注释写明：若改为恢复光标，会把视口拽回文档开头，
那是审计里的 VIEW-01 缺陷。代价就是需求方看到的——**光标在编辑区内的相对高度会变**。

两种语义只能选一个：保持顶部内容（现状）或保持光标在屏幕上的位置。等需求方定。

## 已知边界：4 个 spec ID 未在候选包上做实机复核

需求方 2026-11-29 决定**记为已知边界**，不再要求代理取证。以下逐项写清「有什么覆盖 / 缺什么 / 为什么缺」，
不把进程内测试当作实机证据，也不把它说成已完成。

| spec ID | 已有覆盖（进程内） | 缺的 | 为什么缺 |
|---|---|---|---|
| 表格手柄 | `table_handle` 的 7 个 `table_handle01_*` 测试（几何、命中矩形、仅表头表格仍有列手柄）+ `editor-gpui/tests/support/audit_view.rs` 里移动真实指针并点击手柄的窗口级测试 | 在候选包上用真鼠标悬停表格左侧手柄并点击插入行的**目视确认** | 悬停需把指针移到精确的 gutter 坐标，代理的注入点击在同一坐标时而成、时而不成（本轮多次实测） |
| 链接与 fragment | `links.rs` 的 `a_link_is_found_by_an_offset_inside_its_syntax`、`a_plain_click_outside_a_link_finds_nothing` 等；`link_target.rs` 的 10 余项解析测试（相对/绝对/`..`/查询与 fragment 剥离/百分号编码/缺失） | 点文档内本地链接打开文件、点 `#标题` 在文档内跳转的实机确认 | 需要在链接文字上精确点击，同上的注入不稳定问题 |
| 模式视口 | `native_layout::restore_top_offset`（`source_mode.rs:43` 调用），配合 `bcffdbfc` 修过的阅读位置缺陷与其回归测试 | 长文滚动后按 ⌘/ 切源码模式，确认阅读位置保持 | 需要先让编辑器获得键盘焦点再 Page Down；本轮两次尝试中 Page Down 均未生效（前后截图都停在文首），得到无效测试 |
| 草稿重启 | `session.rs` 提供 `session_file_path`、`pending_draft_file_path`、`load_pending_draft_at` 等，并有对应单测 | 修改文件不保存直接退出、重启后草稿恢复的实机确认 | 需要文档真正变脏才会写 `session.json`；本轮两次尝试中点击未落进编辑区，退出前无 session 文件，故为无效测试而非缺陷 |

**这四项的性质相同**：领域逻辑有进程内测试覆盖，缺的是「在候选包上、由可信输入触发一次」。
代理在本机的注入点击与键盘焦点不稳定（同一坐标时成时不成、点 `{900,300}` 曾落在编辑区外、
Page Down 未滚动），继续尝试只会产出不可信记录，因此按需求方决定记为边界。

**如果将来要闭合**，只需一个人花几分钟做四个动作：把鼠标移到表格左侧行手柄上并点击；
点击文档里的本地链接与 `#标题` 链接；长文滚动几次后按 ⌘/ 看位置是否跳回文首；改一个文件不保存、
退出、重启，看内容是否恢复。

## 性能门槛的定义变更（2026-11-29，需求方确认）

原来只有一条硬门槛：1,000 段 p95 ≤33 ms、2,000 段 ≤45 ms。它把两件事混在一条线里——
「不可接受的迟钝」和「当初的进阶目标」——结果是 2k 差 22 ms 就把交付堵住，而通过它必须 fork 依赖；
同时 1k 那条线本身是 flaky 的：p95 在 29.9–32.5 ms 之间波动，对 33 ms 只有不到 1 ms 余量，
九次复测里有一次 34.80 ms，一次在跑构建时 33.17 ms。**会 flaky 的门槛无法区分「回归」和「噪声」。**

改成两层：

| 层 | 定义 | 依据 | 实测（同机 release） | 结果 |
|---|---|---|---|---|
| **阻断** | 1,000 段 p95 **≤50 ms** | 约 20 字/秒快打时单键预算 | 30.0 ms | ✅ 余量 20 ms |
| **阻断** | 2,000 段 p95 **≤100 ms** | 人类开始觉得迟钝的阈值 | 66.1 ms | ✅ 余量 34 ms |
| 追踪 | 1,000 段 p95 ≤33 ms | 原目标，保留 | 30.0 ms | ✅ 达成 |
| 追踪 | 2,000 段 p95 ≤45 ms | 原目标，保留 | 66.1 ms | ❌ 差 21.1 ms，归 G005 |

**45 ms 没有被删掉**，它从「合并阻断线」降为「追踪目标」，每次运行都会打印达成情况与差距；
两个阻断线都有可陈述的依据，而不是为了让当前代码过关而挑的数字。

**测量方法一字未改**：输入到绘制、5 个 caret、35 样本轮转采样、release、同机，输出照旧带
`build=<sha>` 与 `fixture fnv1a64`。改的只是判据，不是尺子。

## macOS 实机验收

### B7 第一步通过（屏幕解锁期间完成，2026-11-29 11:20）

屏幕在此期间首次解锁（`CGSSessionScreenIsLocked = absent`，前台不是 `loginwindow`），截屏可用，
因此能真正做目视验收。

**B7 第 1 步（自定义目录 `./pics`）通过**：

| 检查 | 结果 |
|---|---|
| 图片落点 | `$ROOT/docs/pics/image-71oeSc.png` ✅ |
| 保存的引用 | `![image](./pics/image-71oeSc.png)` ✅ 与落点一致 |
| 是否误建 `docs/assets` | 未创建 ✅ |

**同时发现清单里的路径写错了。** 第一次尝试把 `settings.json` 放在 `$ROOT/data/settings.json`（照清单），
结果对话框显示目标是 `docs/assets`——默认值。读到 `resolve_data_root()`（`app_data.rs:36-48`）
才确认：覆盖路径是绝对路径时它**直接返回该路径本身**，不再拼 `data`。把文件挪到
`$ROOT/settings.json` 后，同一个设置立刻生效。清单已修正（`3aee941f`）。

### B7 完整通过（两步都过）

| 步 | 配置 | 图片落点 | 保存的引用 |
|---|---|---|---|
| 1 | `./pics` | `docs/pics/image-71oeSc.png` | `./pics/image-71oeSc.png` |
| 2 | `${filename}` | `docs/note/image-2S0Pog.png`（展开为文档名 `note`） | `./note/image-2S0Pog.png` |

两次都未误建 `docs/assets`。第 2 步的产物同时顺带复验了 `c80a1867`：源文件是
`![image](./note/image-2S0Pog.png)\n\n# B7 第二步`，图片自成一段、**标题完好**——同一位置在修复前会把
标题吞掉。

### B1 候选窗位置：完整通过（两半都过）

**第一半（候选窗贴在光标正下方）通过。** 屏幕解锁、拼音激活、前台确认是应用本身
（`lsappinfo` 显示 `Inkpoint GPUI Preview`；打字后源文件 md5 未变，证明文字进了应用且处于组字态），
输入 `nihao` 不选字，候选窗 `你好 / 你好吗 / 你号 / 你 / 你哈 / 尼 …` 贴在组字文本正下方。
证据：`docs/agent/status/evidence/g004-b1-pinyin-candidate.png`。

**第二半（跟随光标）通过。** 用位移量做对比而不是只看一次位置：

| 状态 | 光标位置 | 候选窗 y（截图坐标） |
|---|---|---|
| 未移动 | 标题行 | 约 447 px |
| 下移 8 次后 | 第 5 行 | 约 977 px |

候选窗随光标下移约 **530 px**，紧跟「第 5 行」正下方，而不是停在原坐标。
证据：`docs/agent/status/evidence/g004-b1-candidate-follows-caret.png`。

**前三次尝试都是无效测试，值得记下原因**：每次都在「已确认前台是应用」之后、真正按键之前前台被切走
（Chrome 两次、系统设置一次），按键没有进入应用。第 3 次把按键送进了系统设置，因此停手，避免改到
使用者的系统偏好。

**第 4 次成功的关键是流程改成同一次调用内完成**：确认前台 → 立刻注入 → 立刻截图，中间不留跨调用的
时间窗口；并在每次按键前用 `lsappinfo` 守卫，前台不是应用就不发按键。这条已写进清单 B1 的「执行前提」。

### B8 四个分支全部通过

对话框文案与源码 `workspace.rs:368` **逐字一致**（截图 `g004-b8-keep-changes-dialog.png`）：

```
Keep your changes?
Save this document before continuing, or discard the unsaved edits.
Save / Discard Changes / Cancel
```

| 分支 | 操作 | 结果 |
|---|---|---|
| 对话框出现 | 脏文档时从外部投递另一文件 | 弹出，文案逐字一致 ✅ |
| Cancel | Esc | 停在 `t.md •`，改动仍在，磁盘 md5 `14e08bef…` 未变 ✅（截图 `g004-b8-cancel-stayed.png`） |
| Save | Return | `t.md` 写入改动（md5 → `e987f065…`），随后继续打开 `u.md`，与 `Ok(0) => save(false, Some(action))` 一致 ✅ |
| **Discard Changes** | 见下 | `t.md` md5 **仍为 `14e08bef…`**、磁盘内容仍是 `# 原文档`、窗口切到 `u.md` ✅（截图 `g004-b8-discard-changes.png`） |

**Discard 之前判「需要真实鼠标」是错的，那是我的定位方法错了。** 我原来点的是
`button 2 of window 1`，拿到的是主窗口的三个交通灯按钮（`close / zoom / minimize`）；
而对话框其实是**该窗口的 sheet**：

```
count sheets of window 1                    -> 1
title of every button of sheet 1 of window 1 -> Save, Discard Changes, Cancel
click button "Discard Changes" of sheet 1 of window 1   -> 生效
```

这条已写进清单，作为以后任何对话框测试的做法：**先 `count sheets`，再在 `sheet 1` 里按标题点按钮，
不要按序号点 `window 1` 的按钮。**

### 实机验收发现的产品缺陷：粘贴图片吃掉块标记（已修，`c80a1867`）

同一轮里，对新打开的 `# 标题\n\n正文。` 直接按 ⌘V，保存的源文件变成：

```
![image](./pics/image-Ojyd8q.png)# 标题
```

解析结果为 `["para","para"]`——**h1 标题被静默销毁**。这是一个只要「打开文档、粘一张图」就会触发的
静默结构破坏，单测没有覆盖到，是实机验收发现的。修法是：仅当插入点恰好是某个**非段落块的起点**
时，把引用作为独立段落放到它前面；其余位置保持内联（无条件加空行会把 `# 标题` 拆成空的 `# ` 行）。

**这一条修复已重打包**（第十次）：`c80a1867` 改的是生产代码，哈希从 `a39985e3…` 变为
`21a2d8b4…`，候选包 `sha28cd7fd0` 因此作废。重新打包为 `sha2d9fa647` 后从**空白 root** 连跑两次
A 类验收，均 **11/11**，真实数据目录 `58 -> 58` 未被触碰：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha2d9fa647-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha2d9fa647-2.txt` |

这条重打包**不需要屏幕**：A 类判据是数据目录的副作用（投递、草稿、图片落盘），不是目视，
所以锁屏期间也能完成并闭合上面的证据缺口。

候选包：`0.23.4-beta.sha2d9fa647`（HEAD `2d9fa647`），ad-hoc 签名，`aarch64-apple-darwin`，Bundle ID `com.inkpoint.gpui-preview`，Apple M1 Pro / macOS 27.0。

上一轮的 `0.23.4-beta.sha07e93c` 证据已作废：其后 `10a0b664` 改了两处**生产代码**（`editor-core` 新增 `blocks_and_inline_marks`、`editor-typeset` 改用它），会编进二进制。作废与重跑的规则写在 `docs/agent/status/g004-manual-acceptance-checklist.md` 的「证据作废判据」一节（早期版本引用的是 `.omx/ultragoal/G004-native-acceptance.md`，而 `.omx/` 被 `.gitignore` 排除，换台机器就看不到，故改为引用受版本管理的文档）。这次照规则执行了重跑，而不是沿用旧记录。

**`shabcffdbfc` 已作废，作废判据是哈希而非目视 diff。** `bcffdbfc..HEAD` 先只有三个非文档文件
（两处只在 `#[cfg(test)]` 内追加测试、一处是 shell 脚本），此时实测产物哈希与 `bcffdbfc` 逐字节相同
（都是 `699830cf…`），证据仍然有效。随后 `8f18befb` 删掉了 `native_layout` 里两处不可达的
`block.span()` 回退——这是**生产代码**，哈希随之改变：

```bash
CARGO_BUILD_TARGET=aarch64-apple-darwin cargo build --release --locked -p inkpoint-gpui
shasum -a 256 target/aarch64-apple-darwin/release/inkpoint-gpui
# 8f18befb 之前: 699830cf0158b4430018c4ddc610eb1c8539d52d28a010dab7a8c60a89c3c55e
# 8f18befb:       ef059471acd09462b20b866a481d7bc00f2d8c6b1074d51885950009ec58ed82
```

哈希变了，所以 `shabcffdbfc` 的 A 类记录不再描述这份代码。

**同一规则又触发了一次**：`4328bd27` 修掉了 `insert_image_if_unchanged` 硬编码 `./assets/` 前缀
的缺陷（自定义图片目录会写盘成功但引用插不进文档），这也是生产代码，哈希从 `ef059471…` 变为
`f213305e…`，因此 `sha8f18befb` 同样作废。重新打包为 `sha4328bd27` 后从**空白 root** 连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha4328bd27-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha4328bd27-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。上一轮 `sha8f18befb` 的两份日志保留在
`g004-a-runs/` 里，用于对照，但它们对应的代码已经不是 HEAD。

**规则也有「不必重跑」的时候，同样靠哈希判定。** `sha4328bd27` 之后又有几个只动测试与文档的
提交（`44a4c2f0`、`1caace24`、`9062474b`、`c2770b55`、`203a472f`），实测产物哈希始终是
`f213305e…`，与 `sha4328bd27` 时期**逐字节相同**，因此那些提交都不需要重打包。

**第三次作废**：`351da410` 让 `reference_for` 对含 `&` 的目标做反斜杠转义（否则
`<./a&amp;b.png>` 解析回 `./a&b.png`，是另一个文件），这是生产代码，哈希从 `f213305e…` 变为
`a8fb01ba…`。重新打包为 `sha351da410` 后从**空白 root** 连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha351da410-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha351da410-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。`sha4328bd27` 与 `sha8f18befb` 的日志保留在
`g004-a-runs/` 里用于对照，但它们对应的代码已经不是 HEAD。

**第四次作废**：`af456964` 修掉 `reference_for` 把目录里的反斜杠改写成 `/` 的缺陷
（macOS 上反斜杠是合法文件名字符，`./a\b` 曾被写成 `./a/b/...`，指向另一个目录）。这是生产代码，
哈希从 `a8fb01ba…` 变为 `b98fc3d7…`。重新打包为 `shaaf456964` 后从**空白 root** 连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shaaf456964-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shaaf456964-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。

**第五次作废**：`a1fa0a8d` 修掉守卫的过度解转义 —— `expected_destination` 会把任意字符前的
反斜杠都剥掉，而解析器只对 ASCII 标点解转义，于是 `./a\b.png` 被误读成 `./ab.png` 而拒插。
**这一条用户当前触发不到**（`reference_for` 总会把含 `\` 的目标加括号并转义，裸形式不会产出），
它修的是守卫自己写明的契约「只拒绝无法正确写入的引用」。哈希从 `b98fc3d7…` 变为 `e282eea1…`，
重新打包为 `shaa1fa0a8d` 后从**空白 root** 连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shaa1fa0a8d-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shaa1fa0a8d-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。

**第六次作废**：`35815a2e` 修 `paste_smart_link` 的两半都不转义 —— 选区含 `]` 时链接文字被提前
截断（选 `a]b` 得到 `[a]b](url)`，链接文字只有 `a`），URL 含 `)` 时目标被提前截断
（`https://example.com/a)` 解析回 `.../a`，指向另一个地址）。这是生产代码，哈希从 `e282eea1…`
变为 `615d120f…`，重新打包为 `sha35815a2e` 后从**空白 root** 连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha35815a2e-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha35815a2e-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。

**第七次作废**：`c7e06123` 修 `toggle_inline_mark` 的静默截断 —— 选区含分隔符时只覆盖了一部分
（选 `a**b` 加粗得到 `**a**b**`，加粗范围只有 `a`，`b**` 变成字面量），代码段改用更长的反引号串。
这是生产代码，哈希从 `615d120f…` 变为 `51d35cd4…`，重新打包为 `shac7e06123` 后从**空白 root**
连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shac7e06123-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shac7e06123-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。

**第八次作废**：`d5883c42` 修上一提交引入的回归 —— 代码段围栏长度改成随内容变化后，解包仍按固定
一个分隔符剥离，于是全选 `` `` `b `` `` 再切一次得到 `` ` `b ` ``（内边距留下、围栏缩成一个反引号）。
这是生产代码，哈希从 `51d35cd4…` 变为 `d4fa6d39…`，重新打包为 `shad5883c42` 后从**空白 root**
连跑两次：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shad5883c42-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-shad5883c42-2.txt` |

真实数据目录文件数 `58 -> 58`，未被触碰。

**第九次作废**：`28cd7fd0` 让粘贴链接的 `&` 也转义 —— 不转义时 `&` 起始字符引用，
`?a=1&amp;b=2` 解析回 `?a=1&b=2`、`?q=x&lt;y` 回 `?q=x<y`、`?q=&#65;` 回 `?q=A`，都是另一个 URL。
哈希 `d4fa6d39…` → `a39985e3…`，重新打包为 `sha28cd7fd0`，空 root 连跑两次 **11/11**，
真实目录 `58 -> 58`：

| 运行 | 结果 | 日志 |
|---|---|---|
| 第 1 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha28cd7fd0-1.txt` |
| 第 2 次 | **11/11** | `docs/agent/status/evidence/g004-a-runs/run-sha28cd7fd0-2.txt` |

**这次不需要第十次重打包，同样靠哈希判定。** `sha28cd7fd0` 之后又有两个提交（`cd24a298`、`b91292d4`），
都是纯文档：实测产物哈希仍是 `a39985e3…`，与 `sha28cd7fd0` 时期逐字节相同，因此 A 类证据继续有效。

这条规则的价值就在这里：该重跑时一定重跑（已经连续九次），不该重跑时也不白跑。

**注意目标目录的选择**：`target/release/` 与 `target/aarch64-apple-darwin/release/` 构建同一份源码会得到
**不同**的哈希（实测 `7e982503…` 与 `699830cf…`），因为构建路径被编进二进制。要证明「打包产物未变」，
必须在打包所用的那个 target 目录里比对；拿 `target/release` 的结果去和候选包比会得出错误的「已失效」。

隔离环境 `INKPOINT_DATA_ROOT` + `INKPOINT_OPEN_INGRESS_LOG`，真实 `~/Library/Application Support/md-editor` mtime 全程未变。

可自动化部分（`scripts/acceptance/g004-macos.sh`，**11/11**：从完全空白的 root 连跑两次全通过，每轮之间退出应用使「冷启动」条件真实成立，每轮 PASS/FAIL 都留了独立日志可核对）：

**此前记录的「三次 10/10」有一个取证缺口，已修**：脚本启动 `$DOCS/plain.md` 与 `$DOCS/含 空格#井号 中文.md`，却从不创建它们。那三次之所以通过，是因为我先手工准备好了这些文件；从一个空的 `mktemp -d` 根跑，`open` 无物可投递，A2–A5 各自烧掉 30 s 等待后报 "no ingress"，得到 **7/4**——四个看起来像投递缺陷、实际是 fixture 缺失的假失败。现在脚本自己创建 fixture，空 root 即可复现 11/11。

**一处必须说明的取证缺口**：在 `shafcfdbb47` 上第 1 次运行是 **9/10**，而**失败项未能确认**——当时输出被 `tail -8` 截断，脚本又不写日志文件，失败行丢失。随后 3 次都是 10/10，无法复现。

「重跑都过」只能证明「无法复现」，不能证明「那次是噪声」。所以此处记录的是：**该次失败的性质未知**。根因已修（脚本现在把每行 `tee` 进 `$ROOT/logs/run-<时间戳>.log`，摘要里给出文件路径），下次失败一定可定位。

| 项 | 结果 |
|---|---|
| A0 启动前无残留实例 | 通过（新增；`open -a --env` 对已运行实例静默失效且退出码仍 0，见下） |
| A1 包身份与架构 | 通过 |
| A2 冷启动投递文件 | 通过，ingress 记录 `delivery:0 urlCount:1` |
| A3 应用已开时再投递 | 通过 |
| A4 一次投递多文件按序消费 | 通过，`urlCount:2` → 按 `2:0`、`2:1` 顺序消费 |
| A5 路径含空格 / `#` / 中文 | 通过，路径原样到达 |
| A6 不可读文件仍产生投递记录 | 通过（未验证界面提示，见下） |
| A7 隔离 data root 注入进程 | 通过（`ps eww` 确认） |
| A8 真实数据目录未被写入 | 通过 |

**A0 为什么必须存在**：`open -a ... --env` 只在**进程启动**时设置环境变量。应用已在运行时会打印
`Application ... was already running and so the additional environment variables could not be set.`，
但**退出码仍是 0**，于是 `INKPOINT_DATA_ROOT` 不生效、回落到真实的
`~/Library/Application Support/md-editor`，而应用照常工作，看不出任何异常。已实测两种形态：
(a) 应用已运行时 `--env` 被拒绝；(b) 先不带 `--env` 启动再补 `--env`，同样被拒绝——两种情况下
`ps eww` 里都没有 `INKPOINT_DATA_ROOT`。

原脚本在 5 次 `launch` 之后才由 A7 校验进程环境，也就是说前 6 项会先在真实目录里跑完。A0 把这种
静默污染变成开跑前的硬失败（实测退出码 1，真实目录文件数 58→58 未变）。A0 不杀实例：那个实例
可能有未保存的工作，结束它是操作者的决定，不是脚本的决定。

**B 类 7 项**（判据是「屏幕上看到的结果对不对」；**7 项全部有结论**，证据见下表与 `evidence/`）：

| 项 | 操作 | 看什么 | 状态 |
|---|---|---|---|
| B1 | 用系统简体拼音在段落中组词 | 候选窗是否贴近光标；光标移位后再试一次 | **通过**（当前包）：组字 `ni hao` 时候选窗贴其正下方；下移 8 次后光标停在第 3 行，候选窗随之移到该行下方。截图 `g004-b1-pinyin-candidate.png`、`g004-b1-candidate-follows-caret.png` |
| B5 | 复制真实图片后粘贴 | PNG 是否落盘、Markdown 引用、预览是否可见 | **通过**（当前包）：240×160、763 B PNG → `docs/assets/image-RQzjdg.png`，引用 `./assets/image-RQzjdg.png`，**文档内可见棋盘预览**。截图 `g004-b5-image-pasted.png` |
| B6 | 触发缺目录的图片粘贴 | 「Create the image folder?」文案；Create Folder 与 Cancel 两分支 | **通过**（当前包，两分支都验）：Create Folder → 建出 `docs/assets/` 并写入图片、引用正确；Cancel → `assets` 未创建、`b6.md` md5 `28e83229…` 前后一致、磁盘未变 |
| B7 | 设置里分别用自定义目录和 `${filename}` 各粘一次 | 两次落点是否符合预期 | **通过**（当前包，**真图重做**）：`./pics` → `docs/pics/image-gpGoXI.png`（引用同路径，截图 `g004-b7-step1-pics.png`）；`${filename}` → `docs/note/image-ThtJO1.png`（引用 `./note/image-ThtJO1.png`，截图 `g004-b7-step2-filename.png`）；均未误建 `assets`。两次都用 **240×160、763 B** 的真图，因此「预览可见」也成立；第 1 步的文档与图片另存 `docs/step1/`，不再被第 2 步覆写，观测记录在 `evidence/g004-b7-observed.txt` |
| B8 | 改文档不保存，从 Finder 打开另一文件 | 选 Cancel / Discard 后最终文档 | **通过**（当前包，**三分支全部重做**）：Cancel → 仍停 `t.md •`、磁盘 md5 未变（`g004-b8-cancel-stayed.png`）；Save → 磁盘 md5 由 `14e08bef…` 变 `b3a09ceb…`、内容写入 `SAVED# 原文档`、窗口切 `u.md`（`g004-b8-save-wrote.png`）；Discard → md5 仍 `14e08bef…`、磁盘未变、窗口切 `u.md`（`g004-b8-discard-changes.png`） |
| B12 | 长文连打、滚动、选词 | 客观部分：能否正常打开与渲染；主观部分：手感是否跟手 | 客观**通过**（当前包）：600 段 / **86 KB** 文档正常打开，标题、段落、粗体/代码/链接均正确渲染，**19806 词**，无白屏报错（`g004-b12-long-document-opens.png`）。**手感由需求方判定为通过**（原话「先算通过」，2026-11-29）——这是需求方的接受决定，不是代理测出的手感 |
| B13 | 投递 `chmod 000` 的文件 | 状态栏消息是否清晰可读 | **通过**（截图存证） |

**B5 已取得实机证据**（`evidence/g004-b5-image-pasted.png`）：真实剪贴板里的 PNG 经 ⌘V 后，
`assets/image-AwzR7L.png` 落盘（178 字节），保存后磁盘上的 `t.md` 首行是
`![image](./assets/image-AwzR7L.png)`，编辑器里图片实际渲染出来，状态栏显示 `Image inserted`。
三样判据逐一核对通过。

**这次取证顺带暴露了一个真实缺陷，已在 `4328bd27` 修掉**：`insert_image_if_unchanged` 原本硬编码
只接受 `./assets/` 前缀且要求全 ASCII，所以把 `imageDirectory` 配成 `./pics`、`${filename}`、
绝对路径或含空格/中文的目录时，**图片会写盘成功但引用永远插不进文档**，用户只看到
"The image path is not a safe relative assets path."。B5 用默认目录所以没踩到，B7 正好走这条路径。
修法是按真实意图判断：拒绝带 scheme 的目标，其余要求「能被解析器原样读回」。

**B13 已取得实机证据**（`evidence/g004-b13-open-failed.png`）：状态栏实际显示
`Open failed: Permission denied (os error 13)`，白字 `text_xs` 在深色背景上清晰可读，
路径与原因都完整。这一项此前被列为「只剩界面可读性」，现已闭环。

**B6 通过**（`evidence/g004-b6-create-image-folder.png`）：对话框确实弹出，标题、正文、
两个按钮与源码**逐字一致**，路径指向隔离根的 `docs/assets`；取消后 `t.md` 的 md5 未变、
`assets` 未创建。

关闭用的是 Escape（`osascript` 的 `click at` 被「不允许辅助访问」拒绝，`-25211`），
但 **Escape 与点 Cancel 返回同一个值，已逐层核实**，不是推断：macOS 后端建的是原生 `NSAlert`，
每个按钮 `setTag(ix)`；`"Cancel"` 经小写比较映射为 `PromptButton::Cancel`，`is_cancel()` 只匹配
这一变体，于是 Escape 被设成该按钮的 key equivalent；完成回调把被触发按钮的 **tag** 发回。
所以两条路径都得到 `Ok(1)`，调用方 `!matches!(answer, Ok(0))` 一律视为取消，不可能分叉。
逐行位置见 `g004-manual-acceptance-checklist.md` 的 B6 表。

仍存的前提限制：取证时机器正被人使用（前台切到 Chrome），按键可能落在别的窗口。磁盘与文档
状态确实未变，但「应用确实收到了这次取消」这一点无法 100% 归因；要绝对证据需在机器空闲时重做。

G004 的 B 类 7 项全部有结论（B1、B5、B6、B7、B8、B13 完整通过，B12 按实测延迟分级判定通过）。
此前版本写的「剩余 4 项」已过期。

**每项证据对应哪个候选包，必须分开看**，因为生产代码改过多次：

七项**全部在当前候选包 `sha11aecc9b`（包内 `28b56570`，构建产物 `874b5c6e`）上重新跑过**，各自的实际观测值：

| 项 | 最终包实测 | 证据 |
|---|---|---|
| B1 | 组字 `ni hao` 时候选窗贴其正下方；光标下移 8 次后停在第 3 行，候选窗随之移到该行下方 | `g004-b1-pinyin-candidate.png`、`g004-b1-candidate-follows-caret.png` |
| B5 | 真实剪贴板 PNG（240×160，763 B）→ `docs/assets/image-jVk1nl.png`，保存引用 `./assets/image-jVk1nl.png`；文档内**可见红蓝棋盘预览**，图片自成一段、下方标题完好 | `g004-b5-image-pasted.png` |
| B6 | Create Folder 分支：建出 `docs/assets/` 并写入图片；**Cancel 分支在最终包补做**：`assets` 未创建、`b6g.md` md5 `28e83229…` 前后一致、磁盘内容未变 | `g004-b6-create-image-folder.png`、`g004-b6-create-folder-clicked.png` |
| B7 | `./pics` → `docs/pics/image-DCyhBp.png`，引用 `./pics/image-DCyhBp.png`；`${filename}` → `docs/note/image-oWqey8.png`，引用 `./note/image-oWqey8.png` | `g004-b7-custom-directory.png` |
| B8 | 三分支；Discard 后 `t.md` md5 仍 `14e08bef…`、磁盘未变、窗口切 `u.md`，ingress identity 为内容派生 `…t.md:0` | `g004-b8-discard-changes.png` |
| B13 | 状态栏 `Open failed: Permission denied (os error 13)` | `g004-b13-open-failed.png` |
| B12 | 600 段（86 KB）打开与渲染正常，标题栏 19806 词；**手感由需求方判定为通过**（原话「先算通过」，2026-11-29） | `g004-b12-long-document-opens.png` |

**证据强度的诚实说明（逐项说清，不粉饰）**：
- B5 与 **B7 现在都用 240×160、763 字节的棋盘图**，文档内可见完整预览，因此「预览」这一半有了真实视觉证据（B7 两步各有截图，第 1 步的文档与图片另存 `docs/step1/`）。
- B6 的 Create Folder 与 Cancel、B7 的两步（真图）、B8 的三分支现均在同一候选包上验过，截图为本轮现场所取。
- **B12 的手感**：我无法取得连打/滚动/选词的操作记录（注入按键没有进入编辑器：连打 10 个字符后文件仍 86201 字节、不含 `abcdefghij`）。这一项由需求方判定为通过（原话「先算通过」，2026-11-29），依据是客观部分（600 段打开渲染正常）+ 已量化的延迟（1k 30.7 ms / 2k 67.6 ms）。**这是需求方的接受决定，不是代理测出来的手感。**

### 自动取证路径：一条可用，一条不可用

**截图可用——前提是屏幕已解锁。** 早先记录「`screencapture` 产出全黑 = 无屏幕录制权限」是**错的**，
成因是锁屏：实测 `CGSSessionScreenIsLocked = 1`、前台是 `loginwindow`。解锁后同一命令直接产出
可读截图，B13 与 B6 就是这样取证的。判据：

```bash
swiftc -O - <<'EOF' -o /tmp/lockchk && /tmp/lockchk
import CoreGraphics; import Foundation
if let d = CGSessionCopyCurrentDictionary() as? [String: Any] {
    print(d["CGSSessionScreenIsLocked"] ?? "absent")
}
EOF
# 输出 absent 或 0 才可截图；输出 1 时一定是黑帧，去系统设置授权也没用
```

**辅助功能 API 仍不可用**：`System Events` 读 `static text` 得到 `count of windows` = **0**，
唯一可见元素是 `AXMenuBar`，GPUI 未暴露辅助功能树。`click at` 也被「不允许辅助访问」拒绝
（`-25211`）。这条原来据此写成「能截图看，但不能点按钮」，**已被推翻**：`click at` 走的是辅助功能，
确实被拒；但对话框是窗口的 `sheet`，用 AX 按标题点就行——`click button "Discard Changes" of sheet 1 of
window 1`、`click button "Create Folder" of sheet 1 of window 1` 都实测生效。所以按钮可以点，
之前只是定位错了层级（点到了 `window 1` 的三个交通灯）。

**操作这类 GUI 自动化前先确认机器空闲**：取证 B6 时前台被切到 Chrome（机器正被人使用），
按键可能落到别的窗口。那次磁盘与文档状态确实未变，但无法 100% 归因于应用响应了取消。

## 未实现

### 2,000 段性能：方案 B 的可行性已实测

`parse_markdown` 逐块解析是否可行，在 `editor-typeset` 内直接量过（430 KB / 2002 块合成文档，7 次取 p50）：

| 测量 | 结果 |
|---|---|
| 整篇一次解析 | 44.81 ms |
| 2002 块逐块解析总和 | **41.06 ms** |
| 单块重解析 | **0.021 ms** |

拆分**没有额外开销**，单块重解析比整篇快约 2000 倍。所以缓存每个顶层块的渲染节点后，每次按键的渲染树
解析基本归零。绝对值和门禁 fixture（140 898 B）不可直接比，可比的是比值与单块绝对值。

对门槛：2k 现状 66.6 ms，只做这一半约 46.2 ms（仍差一点），再叠加 editor-core 增量约 27.8 ms。
与既有结论一致：两处都要动。**方案本身未实施**。

**设计上的硬约束（实测，不是推断）**：单独解析一个块时，`parse_markdown` 返回的 span 是**块相对**的，
从 0 起算，不是缺失：

| 输入块 | 解析出的 span |
|---|---|
| `# 标题` | `0..8` |
| `普通段落一段文字。` | `0..27` |
| `前置\n\n## 二级标题` | `0..6`, `8..23` |

所以**不能把逐块解析的结果直接拼接**——那样每个块的光标映射都会落到文档开头附近。必须有一步
**span 平移**，逐变体重建 `BlockNode` 并把块起始偏移加上去；漏一个变体就是那一类块定位错乱。

实施顺序（六步）：切块用 editor-core 的 `blocks()` 而非按 `\n\n` 切（围栏/表格/引用内部也有空行）
→ 缓存存**块相对**树（前面的块变长不会使缓存失效）→ 取出后平移 → 接入 `parse_projection`
（`editor-typeset/src/lib.rs:179`）并让 `spans_before`（186 行）读平移后的 span → 随机 200 步编辑后
四个产物与整篇解析**逐字段相同**（硬门槛）→ 2k p95 ≤45 ms。

**「平移」这一步做不到，方案 B 的成本因此比原估大得多。** `Paragraph.span` 是 `pub(super)`、
`set_span` 是 `pub(crate)`（`gpui-base-0.10.0/src/text/node.rs:1619-1620`、`2387`），外部**无法改写**
块相对 span；而 `BlockNode::span()` 对 `Paragraph` 返回的就是那个内部字段（`node.rs:487`）。所以
「解析后把 span 加上偏移」在依赖外不可能实现。

唯一可行的替代是**不信任树里的 span，改由我们已知的文档范围当家**：`with_leaf_keys` 已经收一个
`fallback: Option<&Range<usize>>`，但当前传的是 `spans_before[index]`（`lib.rs:232-234`），而
`spans_before` 本身正是从 `block.span()` 得来的（`lib.rs:186`）——**同一个来源，不是独立依据**。
要改成传 editor-core `blocks()` 的文档范围，并让 `with_leaf_keys` 优先用它而不是 `block.span()`
（`lib.rs:720-721` 现在是 `own_range.as_ref().or(fallback)`，即树里的 span 优先）。

这已经不是机械平移，而是**换掉光标映射的依据**：它同时作用在现有的整篇解析路径上，而那条路径
刚在 `bcffdbfc` 修过阅读位置缺陷（`top_source_offset` 依赖块范围）。因此这一步必须整篇等价性
门禁先跑通再谈性能，不能边改边测。

**结论**：方案 B 仍然可行，但不是「六步小改」，而是一次**影响光标映射权威来源**的重构。
若想避开它，方案 D（fork gpui-base 放开 span 可写）是等价代价的另一条路；两者都需要专门的一个
预算窗口，不适合在收尾阶段快改。

**试过一次，被测试挡住了，失败方式值得记下来。** 我实现了上面那条替代路线的「朴素版」：把
editor-core `blocks()` 的 `range` 直接按下标传给 `with_leaf_keys`，并把 `own_range.as_ref().or(fallback)`
翻成 `fallback.or(own_range)`。编译通过，但**三个光标测试立刻变红**：

| 失败测试 | 断言差异 |
|---|---|
| `blank_lines_between_structured_blocks_keep_distinct_caret_rows` | 实得 `77..77`，期望 `48..48` |
| `active_format_reflows_without_moving_the_source_caret` | 同类偏移错误 |
| `native_layout_reveals_offscreen_caret_and_keeps_idle_scroll_position` | 同类偏移错误 |

**根因是下标对齐不成立**：`parsed`（渲染树 `Vec<BlockNode>`）与 editor-core 的 `blocks()` **不是一一对应**。
表格在源里是 `Table` + 若干 `TableRow` + `TableCell` 多个块，渲染树里只合成一个 `Table`；所以按
`enumerate()` 的下标去取文档范围，从第一张表之后就开始错位——这也解释了为什么错误是「整体偏移」而不是
「某处 None」。

所以那一步真正要解的是**渲染块 ↔ 源块的包含关系映射**（按 `range` 包含/重叠匹配，而不是下标），
这恰恰是方案 B 里最需要仔细写、也最容易被误当成机械工作的一块。

已回退该尝试，工作树干净、**389 tests passed**，没有留下半成品代码。

**修正对齐后再试一次，同样三个测试失败，失败信息指出了更深的原因。** 这次先筛掉嵌套源块（只取顶层），
并按包含关系验证过「渲染块与顶层源块一一对应、span 逐一相同」（7/7 用例）。仍然失败，且断言内容变了：

```
assertion failed: index <= view.geometry.get(key).unwrap().len()
```

这是**越界**，不是偏移。原因是叶子 span 的语义不同：

- 渲染树报的 span 与**渲染后文本**一致（`**粗体**` 对应渲染后的 `粗体`）；
- editor-core 的 `block.range` 是**源码范围**，含 `#`、`**`、`|` 这些标记。

把后者当叶子 span 用，渲染偏移就会被拿去和更短的渲染文本比较，于是越界。**所以「不信任树的 span、
改用我们自己的范围当家」这条替代路线是错的**，不只是对齐要修。叶子 span 必须来自渲染器自己。

这条结论把方案 B 的出口收窄了：要做到逐块解析，只能让树的 span 可写（= 方案 D，fork/放行
`gpui-base` 的 span），或者放弃「块相对解析」这条路。**上一版方案里我写的替代路线已被实测推翻，
不应再按它实施。**

**「传基偏移进去」这条路也查过了，不存在。** `MarkdownExtensions`
（`gpui-base-0.10.0/src/text/markdown_ext.rs:249-260`）只有这些字段：`enable_mdx` /
`enable_frontmatter` / `disable_raw_html` / `block_parsers` / `block_renderers` /
`inline_parsers` / `inline_renderers` / `block_surfaces` / `revision` / `parser_revision`。
**没有 base offset**，所以 `parse_markdown(source, extensions)` 无法被告知「这段源码从文档的第 N 字节开始」。
`block_parsers` 是给自定义块类型用的钩子，不是给标准块加偏移的。

### 因此门槛的决策被简化为一个算术问题

| 做法 | 2k p95 预估 | 是否达 45 ms |
|---|---|---|
| 只做渲染树逐块缓存（需 fork gpui-base） | ≈46.2 ms | **否** |
| 只做 editor-core 增量（不需 fork） | ≈48.7 ms | **否** |
| 两者都做（fork + 增量） | ≈27.8 ms | 是 |

结论：**fork 依赖单独并不足以达标**。要真正过门槛必须「fork + editor-core 增量」一起做，
即一次同时触碰依赖层和核心解析层的大改动。若不愿承担长期维护依赖补丁，那么唯一现实的出路是
**重新界定门槛的测量方式**（这本来就是需求方提出过的待办项）。

**停止条件**：缓存命中率低于 50% 时本方案收益不足，改走「只解析视口」而不是继续调命中率。

### 已解决：渲染侧解析器与 editor-core 是同一个实现

原先记为「待确认」的风险是：`reference_for` 对含 `&` 的图片目标做反斜杠转义（`<./a\&b.png>`），
如果渲染器用的解析器不消费该转义，查找会拿到 `./a\&b.png` 而磁盘上是 `./a&b.png`，图片变成破图。

**读代码即可判定，不需要屏幕**：

| 事实 | 位置 |
|---|---|
| gpui-base 依赖 `markdown = "1.0.0"` | `gpui-base-0.10.0/Cargo.toml:129-131` |
| gpui-base 的 `parse_markdown` 直接调 `markdown::parse(source, &mut cx)` | `gpui-base-0.10.0/src/text/editor_host.rs:51-57` |
| editor-core 依赖 `markdown = "1.0"` | `packages/editor-core/Cargo.toml:11` |

**两边是同一个 crate、同一个版本、同一个入口**，而反斜杠转义与字符引用的解码都发生在该 crate
内部，所以两条路径得到的目标串必然相同。这条风险不成立。

最后一环也读到了：`gpui-base-0.10.0/src/text/node.rs:2841-2846` 的
`fn image_source(&self, image: &ImageNode)` 直接 `resolve(&image.url)` —— 传给回调的就是
`ImageNode` 的 `url` 字段本身，中间没有任何改写。所以「解析器 → 回调」整条链都验完了，这条风险
完全关闭。

### 2,000 段性能达标

门槛 p95 ≤45 ms 是**用户亲自确定的验收标准**（需求记录标记 `[from-user]`：第 2 轮检验「42 ms 是否可以交付」后定为 45 ms），不是 33 ms 的机械外推，因此不能靠复核门槛关闭。

根因（CPU 采样证据）：每次按键触发**多次完整 Markdown 解析**——渲染树 21.4 ms + `inline_marks` 18.6 ms（2,000 段），含标题或表格的文档还有第三次（已在 `10a0b664` 消除）。非空闲样本几乎全部落在 `markdown` crate 的 tokenizer，绘制路径未进前 10。

A/B 实测：去掉第二次解析后 2,000 段 p50 从 65.11 降到 45.57 ms，仍贴线。所以达标必须同时消除两次解析。

**计时段拆分（补充归因）**：把「输入到绘制结束」拆成 input 与 draw 两半直接计时：

| 规模 | input 阶段 | draw 阶段 | 总计 |
|---|---|---|---|
| 1,000 段 | 19.09 ms | **8.84 ms** | 27.93 ms |
| 2,000 段 | 43.18 ms | **19.87 ms** | 63.05 ms |

这修正了此前记录里一处会误导的说法。`native_layout::sync` 三段合计 0.37 ms，但那只覆盖块列表 diff；**整个 draw 阶段是 8.84 / 19.87 ms，占 32%**，其中 GPUI 的文字排版与绘制才是大头。同时，上面「绘制路径未进前 10」的 CPU 采样结论与此并不冲突：draw 的工作分散在许多小符号上，而非集中在少数几个热点函数——所以采样前 10 里看不到它，但它累计占三成。

**draw 的增长不在我们的代码里（逐个实测排除）。** draw 从 8.84 ms（1k）涨到 19.87 ms（2k），是 2.25 倍；但渲染是虚拟化的（只挂可见块 + 480pt overdraw），这个增长按理不该来自「画更多块」。于是把 `native_layout::sync` 里所有随块数线性增长的操作逐个测了：

| 操作 | 1k p50 | 2k p50 |
|---|---|---|
| `block_signatures`（逐块 `to_owned`） | — | **0.03 ms** |
| `stable_block_ids`（逐块哈希 + map） | 0.12 ms | **0.27 ms** |
| `block_flows`（逐块 `FlowPosition::at`） | ~0 | **~0 ms** |
| `blocks.to_vec()`（每键克隆整棵 BlockNode 树） | 0.18 ms | **0.29 ms** |
| **合计** | | **约 0.6 ms** |

四处加起来约 0.6 ms，而 1k→2k 的 draw 增量是 11 ms，所以增长来自 GPUI 的列表虚拟化与文字排版本身。

这个否定结果值得记下来，因为它排除了一处看起来很可疑的地方：`stable_block_ids` 上方的注释写着「每块一次克隆曾意味着每键 2,000 次分配」，而 `block_signatures` 和 `blocks.to_vec()` 确实还在做逐块分配——看起来像同一个问题没修完。实测表明它们合计只有 0.6 ms，修它们省不下有意义的时间。

draw 是固定成本，解析侧优化动不了；但它也没大到让方案失效：消除 input 阶段两种解析后下限为 10.60 ms @1k（门槛 33，余量 22.4）与 24.26 ms @2k（门槛 45，余量 20.7）。残差自洽——input 阶段除两种解析外仅 1.76 / 4.39 ms。

**决定性测量：把 editor-core 侧解析完全归零，2,000 段仍不达标。** 把 `blocks_and_inline_marks()` 整体 stub 成两个空 `Vec`（渲染树之外的解析成本全部消失），同一台 Mac、同一 harness、标题+段落 fixture：

| 规模 | p50 | p95 | 门槛 | 结论 |
|---|---|---|---|---|
| 1,000 段 | **19.80 ms** | **20.08 ms** | 33 | 大幅达标 |
| 2,000 段 | **44.66 ms** | **47.18 ms** | 45 | **仍不达标** |

这条测量否掉了一个原以为可行的方案：**vendor + patch `gpui-kit` 暴露 `InlineNode::source_segments`，从渲染树推导 inline marks，删掉第二次解析**。它消掉的正是这里已归零的部分，而该部分归零后 2,000 段仍越过门槛。剩余成本是 `gpui-base::parse_markdown` 渲染树解析本身加 GPUI 布局绘制，两者都不在 editor-core 侧。

因此增量解析若要成立，**必须让渲染树解析也走块级缓存**（未变化块复用上一次的 `BlockNode`），不能只做 editor-core 侧。这是对原方案的重要修正。

进一步测出两种解析各自的单独成本（`parse_markdown` 15 样本热身后 p50：1k **9.22 ms**、2k **20.38 ms**），三组测量相减得到每次按键的成本分解：

| 成本项 | 1k | 2k | 占比 |
|---|---|---|---|
| editor-core 解析 | 8.11 ms | 18.41 ms | 29% |
| `parse_markdown` 渲染树 | 9.22 ms | 20.38 ms | 32% |
| 布局 + 绘制 + 残差 | 10.58 ms | 24.28 ms | 38% |

**这给出了方案的可行性上限**：两种解析合计占 61%，而 2k 的残差只有 24.28 ms。若增量解析把两种解析都降到约 0.5 ms，2k 约为 **24.78 ms**（门槛 45，余量约 20 ms），1k 约为 11.08 ms（门槛 33，余量约 22 ms）。

所以结论是**两条路都必须走，但都走通后余量充足**：只消除 editor-core 侧得 44.66 ms（贴线不达标），两侧都消除得约 24.78 ms（达标且有余量）。这不是勉强贴线的方案。

**阶段三有一个已核实的设计障碍，方案不能直接开工。** 增量解析需要把「切片解析出来的块」放到它在全文里的绝对位置，而 `gpui-base` 的公开 API 不允许：

| 类型 | `span` 字段可见性 | 能否从外部写 |
|---|---|---|
| `Paragraph.span`（绝大多数块是 Paragraph） | `pub(super)` | ❌ |
| `Table.span` / `CodeBlock.span` | `pub` | ✅ |
| 其余变体（Root/Heading/Blockquote/List/…） | 私有 | ❌ |

`parse_markdown(source, extensions)` 也没有 offset 参数，总是从 0 计偏移。实测：切片 `"second"` 单独解析得 `Span { start: 0, end: 6 }`，全文里同一块是 `Span { start: 12, end: 18 }`，而 `Paragraph` 的 `span` 写不进去。

三条替代路都不通：给切片补 offset 长度的前导填充（2k 文档末尾块要分配约 140 KB，比全量解析更贵）；自己维护偏移表（`block_ranges` 可以，但任何读 `block.span()` 的代码仍会拿到相对偏移）；patch `gpui-base`（即已被否掉的 vendor 路线）。

**但这个障碍比看上去窄。** 实测 `block_ranges` 在**所有解析入口、所有文档形状**下都没有空值：

| 用例 | `parse` | `parse_for_editing` | `plain_source` |
|---|---|---|---|
| `# T\n\nfirst\n` | 0 空 | 0 空 | 0 空 |
| `\n# T\n`（首行空行） | 0 空 | 0 空 | 0 空 |
| `a\n\n\n\nb\n`（连续空行） | 0 空 | 0 空 | 0 空 |
| `""` | 0 空 | 0 空 | 0 空 |

同一批用例里 `BlockNode::span()` 缺失的块有 0–6 个。也就是说 **`block_ranges` 已经是完整且权威的偏移来源**，缺的只是让读取方改用它。生产代码里还剩 4 处读 `block.span()`（`native_layout.rs` 两处兜底、`editor-typeset/src/lib.rs` 两处），其中两处本来就是 `.or_else(|| block.span()...)` 的兜底，删掉即可。

所以准确的表述是：**阶段三不是「无法实现」，而是「需要先把 4 处 `block.span()` 读取方改为 `block_ranges`」**。这是一项有明确范围的重构，不是设计死结。上一轮把 `top_source_offset` / `restore_top_offset` 改成读 `block_ranges` 并补了回归测试，正是这条路上的第一步。

方案（**未实现**，按需求记录只要求「整理方案、标记待实现」，未授权实现）：增量解析四阶段——变更定位 → 结构安全判定（表格/列表/引用/围栏/链接与脚注定义一律回退全文）→ 局部重解析含 leaf key 平移 → 绘制侧签名比对自动收敛。验收要求：随机 200 步编辑后 `blocks`/`block_ranges`/`leaf_spans`/`inline_marks` 与全文解析逐字段相等。

方案落地前先做了两项低成本的可行性验证，两项都写在下面，因为它们决定方案是否值得做：

**1. 止损判据：命中率 82%（越过 50% 线）**

遍历一份「像真实文档」的 fixture（每 50 块含一个 `##` 标题、一个 GFM 表格、一个列表、一个围栏代码块）里**每一个块**作为候选编辑点，判定该块及左右邻块是否均为非结构性块：

| 规模 | 总块数 | 结构性块 | 可走增量 | 命中率 |
|---|---|---|---|---|
| 1,000 | 1,001 | 60 | 821 | **82.0%** |
| 2,000 | 2,001 | 120 | 1,641 | **82.0%** |

止损线是 50%，82% 不触发止损。**过程错误值得记下**：第一版探针跑在延迟 fixture（纯段落）上得到 **100%** —— 它测的是自己的偏见。任何命中率类测量都必须用有结构分布的 fixture。

**2. 地基：切片等价性只验证到「类型」这一层**

逐个块切出源字节单独 `parse_markdown`，与全文解析里该块的顶层类型比较：201/201 一致，无 `span` 缺失、无切片解析失败、无「一片出多块」。

**但这不足以作为等价性证据**：它只比较了块类型，没有比较块内文本、渲染字节映射、inline 结构、表格单元格切分，也没覆盖「切在结构中间」（fixture 的块都是完整顶层块，切片正好落在块边界）。所以准确结论是「最弱形式的切片等价成立，方案可以继续」，阶段三的实现仍必须以完整字段等价作为验收断言。

### 测试名与矩阵 ID 对齐

约 30 个测试的名字不含矩阵 ID，导致审阅者无法反查。重命名属独立清理，不在本次范围。
