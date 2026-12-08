# Inkpoint MyGo Native UI — Gate 0 实测验证报告

> **任务**：Orca Item 32（Gate 0 前置验证：分支初始化 + 4 项高风险 Spike）  
> **分支**：`feature/mygo-native-ui-poc`（基线 `main` SHA：`39c0caa1893aa92b8cac7e26d0fe500c1d695801` / `v0.28.1`）  
> **提交链**：Commit 1 `55e8d389`（清理旧 TS/pnpm/Rust 文件） → Commit 2 `650ec888`（纯 Go 骨架与隔离 CI） → Commit 3（本报告与 Gate 0 Spike）  
> **环境**：`go version go1.27.4 darwin/arm64`｜`macOS 27.0 (BuildVersion: 26A428)`｜`github.com/egoist/mygo@v1.0.0-beta.6`｜`CGO_ENABLED=0`

---

## 一、Gate 0 总结论与总体门禁状态

| Spike | 验证主题 | 实测结论 | 状态 |
| --- | --- | --- | --- |
| **Spike 1** | `CachedLayout` 闭包封装与零冗余 shaping | 明暗主题切换与多次重绘 **0 次多余 shaping**（`CacheShapes=1, CacheHits=3`），闭包 geometry 与 LRU 均通过 | **通过** |
| **Spike 2** | `parser.Document.Edit()` 混合结构头/中/尾延迟 | 1k/2k 块全矩阵 `p95 ≤ 0.359 ms`（远低于 2 ms）；~1 MB（33,698 块）**头部/中部 `p95 = 2.318 ms / 1.720 ms`（头部超 2 ms）**，单次分配 **10.52 MB/op**；已定位源码根因并给出 Wave 1 分片建议 | **通过（附 ~1 MB 优化预案）** |
| **Spike 3** | macOS `ui.TextInputClient`（Display UTF-16）IME + `glass.Glass{Native: true}` | 自动化契约单测全绿 + macOS 真机（未锁屏）AppKit/Metal 烟测与 `plugins/automation` 截图/输入/玻璃开关通过；**系统拼音候选窗真机键入需属主 5 步手测确认** | **自动化与烟测通过（待真机拼音手测）** |
| **Spike 4** | `ui/editor` 源码模式共享撤销与菜单可用态对比 | 实测对比候选 1 vs 候选 2：推荐**候选 1（`internal/doc` 自持 `Session` + `EditRemote` + `st.Version()` 响应式对账 + 自定义 `MenuItem`）**，保持 `[零 UI]` 纯净（避免 `+7.15 MB` 体积与 `+5.85 s` 冷编译税） | **完成量化对比（待属主拍板冻结）** |

---

## 二、4 项 Spike 逐项实测数据与发现

### Spike 1：`CachedLayout` 闭包封装与 shaping 零冗余

- **实现位置**：[spike1_layout.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike1_layout.go)、[spike1_layout_test.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike1_layout_test.go)
- **实测数据**（`TestSpike1CachedLayoutZeroRedundantShapingOnThemeToggleAndRepaint`、`TestSpike1LayoutCacheLRUEviction`）：
  - `LayoutKey` 不含 `Dark bool`，包含 `Kind / Level / Alert / QuoteDepth / ListIndent / ContentRev / WidthPx / FontSizeQ / HasComp`。
  - 流程：Light 首帧绘制 → `dark.Set(true)` + `tt.Frame()` → `dark.Set(false)` + `tt.Frame()` → `box.Repaint()` + `tt.Frame()`。
  - **显式 shaping 计数**：`CacheShapes = 1`、`CacheHits = 3`（深浅色切换与重绘期间 **0 次多余 shaping**）。
  - **`ui.Tester.Stats()` 指标**：`Frames = 4`、`Painted = 8`、`Shaped(ui.Text) = 0`、`Bindings = 4`。
  - **闭包几何与 UTF-16 验证**：`"你好 世界🎉！"` `DispRunes = 7`、`DispUTF16Len = 8`（emoji `🎉` 占 2 个 UTF-16 code unit）；`CaretAt` / `PositionAt` / `MoveCaret` / `SelectionRanges` / `Selection` 全部通过。
  - **LRU 淘汰验证**：容量 2 插入 3 项后正确淘汰最久未用项（`Evictions = 1`）。

---

### Spike 2：`parser.Document.Edit()` 混合结构头/中/尾延迟基准

- **实现位置**：[spike2_parser.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike2_parser.go)、[spike2_parser_test.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike2_parser_test.go)
- **混合结构 Fixture 标识**（`commit=650ec888`，每 50 块混排 Frontmatter、ATX/Setext 标题、段落、CJK 强调 `**“简单”**`/`**「a」**到**「b」**`、行内链接、转义与实体、无序/有序/任务列表、嵌套引用、围栏代码块、分割线、显式空行、HTML 块、Math 块）：

| Fixture | Total Blocks (`d.Len()-1`) | Top-level Blocks | Bytes | `fnv1a64` Hash |
| --- | ---: | ---: | ---: | --- |
| `1k_blocks` | 1,004 | 479 | 31,470 | `0xa4a2c030fb5dd953` |
| `2k_blocks` | 2,022 | 957 | 62,864 | `0x9642de02bd86c655` |
| `1mb_mixed` | 33,698 | 15,975 | 1,048,618 | `0x61ab5e2d7bba5aa6` |

- **3 × 3 × 3 延迟与分配实测矩阵**（每格预热 5 次 + 实测 60 次正向 `d.Edit`，`runtime.ReadMemStats` 精确统计正向 `Edit()` 分配）：

| Scale | Region (Byte Offset) | Operation | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | B/op | allocs/op | vs 2 ms 门槛 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `1k_blocks` | Head (`@214`) | `insert_char` | 0.038 | 0.198 | 0.208 | 0.240 | 320,870 | 5 | 通过 |
| `1k_blocks` | Head (`@214`) | `backspace` | 0.036 | 0.225 | 0.238 | 0.285 | 320,970 | 5 | 通过 |
| `1k_blocks` | Head (`@214`) | `insert_newline` | 0.038 | 0.210 | 0.243 | 0.287 | 320,865 | 5 | 通过 |
| `1k_blocks` | Middle (`@15720`) | `insert_char` | 0.021 | 0.111 | 0.123 | 0.173 | 176,993 | 5 | 通过 |
| `1k_blocks` | Middle (`@15720`) | `backspace` | 0.022 | 0.143 | 0.164 | 0.215 | 176,992 | 5 | 通过 |
| `1k_blocks` | Middle (`@15720`) | `insert_newline` | 0.023 | 0.120 | 0.168 | 0.168 | 176,993 | 5 | 通过 |
| `1k_blocks` | Tail (`@31365`) | `insert_char` | 0.007 | 0.020 | 0.043 | 0.064 | 33,464 | 5 | 通过 |
| `1k_blocks` | Tail (`@31365`) | `backspace` | 0.008 | 0.020 | 0.035 | 0.059 | 33,465 | 5 | 通过 |
| `1k_blocks` | Tail (`@31365`) | `insert_newline` | 0.008 | 0.027 | 0.042 | 0.062 | 33,467 | 5 | 通过 |
| `2k_blocks` | Head (`@214`) | `insert_char` | 0.062 | 0.346 | 0.367 | 0.382 | 641,121 | 5 | 通过 |
| `2k_blocks` | Head (`@214`) | `backspace` | 0.066 | 0.359 | 0.424 | 0.489 | 641,121 | 5 | 通过 |
| `2k_blocks` | Head (`@214`) | `insert_newline` | 0.066 | 0.346 | 0.370 | 0.395 | 641,123 | 5 | 通过 |
| `2k_blocks` | Middle (`@31668`) | `insert_char` | 0.038 | 0.181 | 0.250 | 0.250 | 353,633 | 5 | 通过 |
| `2k_blocks` | Middle (`@31668`) | `backspace` | 0.038 | 0.212 | 0.274 | 0.283 | 353,633 | 5 | 通过 |
| `2k_blocks` | Middle (`@31668`) | `insert_newline` | 0.041 | 0.240 | 0.281 | 0.348 | 353,632 | 5 | 通过 |
| `2k_blocks` | Tail (`@62796`) | `insert_char` | 0.013 | 0.046 | 0.054 | 0.098 | 68,800 | 5 | 通过 |
| `2k_blocks` | Tail (`@62796`) | `backspace` | 0.013 | 0.038 | 0.051 | 0.053 | 68,803 | 5 | 通过 |
| `2k_blocks` | Tail (`@62796`) | `insert_newline` | 0.014 | 0.049 | 0.065 | 0.071 | 68,803 | 5 | 通过 |
| `1mb_mixed` | Head (`@214`) | `insert_char` | 1.079 | **2.318** | 2.456 | 2.982 | 10,518,629 | 5 | **超 2 ms** |
| `1mb_mixed` | Head (`@214`) | `backspace` | 1.046 | **2.264** | 2.321 | 2.381 | 10,518,629 | 5 | **超 2 ms** |
| `1mb_mixed` | Head (`@214`) | `insert_newline` | 1.110 | **2.276** | 2.371 | 2.562 | 10,518,724 | 5 | **超 2 ms** |
| `1mb_mixed` | Middle (`@524202`) | `insert_char` | 0.913 | 1.720 | 1.834 | 2.055 | 5,791,840 | 5 | max 超 2 ms |
| `1mb_mixed` | Middle (`@524202`) | `backspace` | 0.893 | 1.704 | 1.764 | 1.790 | 5,791,840 | 5 | 通过 |
| `1mb_mixed` | Middle (`@524202`) | `insert_newline` | 0.893 | 1.713 | 1.739 | 1.834 | 5,791,840 | 5 | 通过 |
| `1mb_mixed` | Tail (`@1048385`) | `insert_char` | 0.242 | 0.517 | 0.686 | 0.730 | 1,060,400 | 5 | 通过 |
| `1mb_mixed` | Tail (`@1048385`) | `backspace` | 0.239 | 0.516 | 0.536 | 0.678 | 1,060,400 | 5 | 通过 |
| `1mb_mixed` | Tail (`@1048385`) | `insert_newline` | 0.252 | 0.736 | 0.773 | 0.780 | 1,060,401 | 5 | 通过 |

- **2 ms 超门原因（结合 `ui/markdown/parser/block.go` 源码）**：
  1. `block.go:176`：`d.src = old[:from] + text + old[to:]` 每次在文档前部/中部编辑都会全量分配新字符串（~1.05 MB）；
  2. `block.go:188-189`：`tail := append([]Block(nil), d.blocks[at:]...)` 与 `oldSegs := append([]seg(nil), d.segs[segBase:]...)` 会把编辑点之后的全部块与行片段克隆一份（实测 `unsafe.Sizeof(parser.Block{}) = 272 bytes`，1 MB 文档头部克隆 33,696 块即耗费 `~9.17 MB` + `~0.30 MB segs` = `10.52 MB/op`）；
  3. `block.go:214-243`：即便 `resync` 在下一顶层块立即命中，仍需循环平移所有后续 `tail` 块与已缓存 `b.inl` 的全局偏移。
- **Wave 1 分片重解析窗口建议**：
  - **≤ 2,000 块（M1a Gate 1 主力规模）**：`Edit()` `p95 ≤ 0.359 ms`，距 2 ms 仍有 >5.5 倍余量，**无需为了 2k 块强上分片解析**，保持 `internal/syntax` 直接调用 `parser.Document.Edit()` 即可确保 CommonMark/GFM 100% 增量等价；
  - **> ~5,000 块或 > 256 KB 大文档（含 1 MB 场景）**：虽然 `1mb_mixed` 头部 `p95 = 2.32 ms` 仍在 16 ms 整帧预算内，但 **10.5 MB/keystroke** 分配会带来连续打字 GC 压力。建议 `internal/syntax` 在设计增量包装层时**保留按文档规模阈值的局部重解析窗口（sharded window）扩展点**，M1a 先走直连 `Document.Edit()`，若 M1b 1 MB 实机功耗/GC 压力超标再开启窗口化局部解析。
- **Parser 两项行为实测结论**（`TestSpike2ParserRevisionBehaviorAndSetextLevelChange`、`TestSpike2JoinTextsMismatchAndLineAPI`）：
  1. **`Revision()` 行为**：`Paragraph` 与 `Heading` 在 `d.Inlines(i)` 后获得非零 `Revision()`；`Frontmatter`、`CodeBlock`、`HTMLBlock`、`MathBlock`、`ThematicBreak` 恒返回 `0`；Setext 标题将 `---` 改为 `===` 时 `Level` 从 `2 -> 1`，**`Revision()` 维持 `2` 不变**，改为普通文本后 `Kind` 变为 `Paragraph` 且 `Revision()` 递增为 `3`。因此 `LayoutKey` 必须同时包含 `Kind`/`Level` 并由 `internal/syntax` 为非 inline 块自算 `fnv1a64`。
  2. **`joinTexts` 偏移失配与 `d.Line(i, k)`**：
     - `hello \*world\* end` → `Inline{Kind: Text}`：`len(inl.Text)=17 != inl.End-inl.Start=19`（`inl.Text="hello *world* end"`）；
     - `A &amp; B &lt; C` → `Inline{Kind: Text}`：`len(inl.Text)=9 != inl.End-inl.Start=16`（`inl.Text="A & B < C"`）；
     - 多行引用 `> first line\n> second line\n> \`code\n> cont\``：换行处的 `Inline{Kind: SoftBreak}` 跨度为 `"\n> "`（`len(inl.Text)=0 != End-Start=3`），跨行行内代码 `Inline{Kind: Code}` 的 `len(inl.Text)=9 != End-Start=13`（`"code cont"` vs ``"`code\n> cont`"``）；`d.LineCount(i)` 与 `d.Line(i, k)` 可直接用于任何叶块逐行重扫（实测返回 `line[0]@2="first line"`、`line[1]@15="second line"` 等精确剥离前缀后的切片与源偏移）。

---

### Spike 3：macOS `ui.TextInputClient`（Display UTF-16）IME + 原生液态玻璃烟测

- **实现位置**：[spike3_ime.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike3_ime.go)、[spike3_ime_test.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike3_ime_test.go)、[main.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/cmd/spike-ime/main.go)、[automation_e2e.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/cmd/spike-ime/automation_e2e.go)
- **已自动化验证项**：
  1. `TestSpike3TextInputClientDisplayUTF16Contract`（Display UTF-16 契约全绿）：
     - 粗体边界 `你好 **世界**|`：`Selection` 为 `{5 5}`，`TextForRange(4..5)` 返回 `"界"`（成功屏蔽 `**`）；
     - 连续多次 `SetMarkedText`（`"ni"` → `"nih"` → `"测试"`）：不吞预编辑文本、`Dirty == false`、`len(History) == 0`、`Source` 保持原样；
     - 失焦 `UnmarkText()` 将预编辑提交为单步 `OriginIMECommit` 并可一步 `Undo()` 还原；
     - 空引用行 `> ` 光标落在 `{0 0}`，连续 3 次 `SetMarkedText` 后 `ReplaceText` 提交为 `> 拼`；
     - Emoji 代理对 `hi🎉end`：`🎉` 计为 2 个 UTF-16 code unit，`ScrollY = 24` 后 `BoundsForRange` 精确平移 24 DIPs 且 `IndexForPoint` 往返无漂移。
  2. `TestSpike3TesterNativeGlassSidebarAndIME`：`ui.NewTester` 挂载 `glass.Glass{Native: true}` 侧栏与 `"Toggle Glass"` 开关，验证 `Tester.Compose` / `Tester.Type` 驱动 `TextInputClient` 且关闭玻璃后 `Untracked()` 为空。
  3. **macOS 真机无头/实窗烟测**（`CGSSessionScreenIsLocked == 0` 确认未锁屏后启动 `CGO_ENABLED=0 go build -tags e2e ./cmd/spike-ime`）：
     - `MYGO_AUTOMATION=/tmp/spike-ime.sock` 下成功建窗（`"Inkpoint Gate 0 — IME & Native Glass Spike"`，`920×560`）；
     - `idle` 返回 `{}`，`tree` 枚举到 8 个侧栏按钮 + `textField` 画布；
     - `input` 注入 `{"type": "text", "text": "中文"}` 成功，`act` 点击 `"关闭液态玻璃材质"` 按钮切换成功；
     - `capture` 成功抓取 `1840×1120` Retina PNG（`png_b64_len = 267244`）；
     - 测试结束已立即终止进程（`returncode: 0`）并清理临时 socket 与可执行文件。
- **需属主真机手动按键验证项（系统拼音候选窗）**：
  - 由于 macOS `NSTextInputContext` 系统拼音候选窗由 OS 输入法服务器与物理按键事件流驱动，`plugins/automation` 的 `input(type:"text")` 仅模拟提交文本，无法替代真实中文输入法按键下的候选窗贴光标定位与翻页。
  - **一键启动命令**：
    ```sh
    CGO_ENABLED=0 go run ./cmd/spike-ime
    ```
  - **5 步真机手测脚本**：
    1. 启动后观察左侧栏是否呈系统原生液态玻璃透视桌面，点击「关闭液态玻璃材质」确认可即时切换为纯色表面并再点恢复；
    2. 切至 macOS 简体拼音，点击「3. 粗体边界 (`**世界**|`)」，键入 `pinyin` 后连续选词，确认底部 `Prev="界"`、`Marked=true` 且候选窗紧贴 `界` 后方；
    3. 点击「2. 空引用行 (`> `)」，键入 `ceshi` 观察候选词与预编辑下划线，确认 `Source` 在提交前不被污染、选词后提交为 `> 测试`；
    4. 点击「4. Emoji 旁 (`🎉|`)」与「5. 切换滚动 (`0 ↔ 40px`)」，键入拼音确认候选窗跟随滚动后光标无漂移；
    5. 输入拼音未按空格选词时直接点击侧栏按钮触发失焦，确认预编辑字母自动通过 `UnmarkText()` 提交且点击「撤销 (Undo)」可一步撤回。

---

### Spike 4：`ui/editor` 源码模式共享撤销与菜单可用态对比

- **实现位置**：[spike4_editor_undo_test.go](file:///Users/ikun/orca/workspaces/md-editor/mygo-native-ui-poc/internal/gate0/spike4_editor_undo_test.go)
- **量化实测对比表**：

| 评估维度 | 候选 1：外包同步（`internal/doc` 自持 `Session` + `EditRemote` + 宿主自定义菜单） | 候选 2：底层直用 `ui/editor.Buffer` |
| --- | --- | --- |
| **无窗口单测可行性（`CGO_ENABLED=0 go test`）** | `internal/doc` 完全零 UI；`editorview` 集成测试可直接 import `ui/editor` 并运行（无 AppKit 初始化阻塞） | 可直接 import 并运行 `ui/editor`，不触发 AppKit 初始化 |
| **零 UI 工具/单测二进制体积** | `3,306,450 bytes`（`3.15 MB`，仅 `parser`+`syntax`） | `10,807,538 bytes`（`10.31 MB`，**`+7,501,088 bytes` / `+7.15 MB`**） |
| **宿主 GUI 含 `ui/editor` 体积增量** | 仅最终 GUI 链接 `ui/editor`（`13,071,522 bytes`，相对 `ui` 壳 `+1,615,344 bytes` / `+1.54 MB`） | 相同（`13,071,522 bytes`），但污染所有 `[零 UI]` 包与 MCP/CLI 二进制 |
| **冷编译耗时（独立 `GOCACHE`）** | 零 UI 包：`2.860 s` | 零 UI 包引入 `ui/editor`：`8.707 s`（**`+5.847 s` / +204%**） |
| **`Cmd+Z` / `Cmd+Shift+Z` 与菜单可用态** | 实测确认若使用 `mygo.RoleUndo`，`editor.Command("undo", false)` 直接读 `ed.buf().CanUndo()`（为 `false`）而与 `Session.CanUndo()`（`true`）**产生分歧**；改用**宿主自定义 `mygo.MenuItem`（不设 `RoleUndo/RoleRedo`，用 `Session.CanUndo()` 驱动 `Disabled`）** + `OnInput` 拦截可实现 100% 一致 | `Command("undo", false)` 与 `Buffer.CanUndo()` 天然一致，但源码/WYSIWYG 共享 `Selection` 需外挂 |
| **`OriginIMECommit` 独立撤销 & 非选区 IME 替换** | `Session` 显式持有 `EditOrigin` 与 `Selection{Anchor, Head, Upstream, Bias}`；实测非选区 `ReplaceText` 会绕过 `OnInput`，但通过 **`ui.Effect` 监听 `st.Version()`** 可自动触发对账回滚 `Buffer` 局部撤销并入 `Session` 撤销栈 | `b.Edit()` 固定使用 `editOther`（无法控制 WYSIWYG 打字合并），且 `b.undo` 不保存 WYSIWYG `Selection`/`TypingBias` |
| **对 `[零 UI]` 边界规则影响** | **零破坏**，完整保留 `internal/doc` / `mcp` / `ai` 的 `[零 UI]` 约束 | **破坏 `[零 UI]` 边界**，需允许 `internal/doc` 及其下游直接依赖 `ui/editor`（间接拉入 `ui` 与图形栈） |

- **Gate 0 冻结结论（属主已拍板）**：
  - **已锁定采用候选 1**，并同步冻结两项配套规则：
    1. 宿主菜单栏的 `Edit → Undo / Redo` **禁止使用 `mygo.RoleUndo` / `mygo.RoleRedo`**，改用绑定 `activeSession.CanUndo()` / `CanRedo()` 的自定义 `mygo.MenuItem`（带 `CmdOrCtrl+Z` / `Shift+CmdOrCtrl+Z` 加速器）；
    2. 源码视图适配器必须用 `ui.Effect` 订阅 `editor.State.Version()`，自动捕获绕过 `OnInput` 的非选区 IME 替换（如 macOS 长按字母重音替换）并归一进 `Session` 单一撤销栈。

---

## 三、`mygo@v1.0.0-beta.6` 真实 API 与 v2 设计文档的差异清单

1. **`ui.Rect` 与 `internal/text.Rect` 非同义类型**：`l.Selection(from, to)` 返回 `[]internal/text.Rect`（非 `[]ui.Rect`），`CachedLayout.Selection` 闭包内需显式逐项转换 `ui.Rect(r)`（已验证字段完全一致可直接类型转换）。
2. **`ui.Tester.Stats().Shaped` 不统计 `ShapeRichTextWith`**：`Tester.Stats().Shaped` 仅由 `ui.Text` / `ui.TextEdit` 元素递增；自绘画布（`ui.Box().Draw` + `ShapeRichTextWith`）的零冗余 shaping 必须由 `LayoutCache` 自带计数器验证。
3. **`Context.ShapeRichText` 与 `ui.ShapeRichTextWith` 分工**：`Context` 仅提供 `ShapeRichText(spans, attrs, width)`（走窗口 `text.System`），带 `TextShape` 的 `ShapeRichTextWith` 仅是包级函数（走 `text.Shared()`）。
4. **`ui/markdown/parser` 的 `d.Line(i, k)` 与 `SoftBreak`**：`d.Line(i, k)` 的注释写着 code/HTML/math，但实现上对**所有有 `segs` 的叶块（含 `Paragraph`/`Heading`）均有效**；在多行引用 `> ` 中，`SoftBreak` 本身跨越 `\n> `（`End-Start = 3`），而行内代码跨行时 `len(inl.Text) != End-Start`（因剥离了续行 `> ` 前缀）。
5. **`ui/editor` 响应式版本与菜单路由**：`editor.State.Version()`（非 `Buffer.Version()`）内嵌 `st.ed.track()`，可在 `ui.Effect` 中响应式感知非选区 IME 替换；`ui/menu_edit.go` 在 macOS 上 `EditItems()` 不包含 `"undo"`，顶部菜单 `RoleUndo` 直接走 `SurfaceCommandEnabled` → `ed.Command("undo", false)` 而不经过 `OnInput`。
6. **macOS `mygo.json` 字段**：`icon` 接收 PNG（默认 `resources/icon.png`）；`macos.icon` 仅接收 `.car` / `.icon` / `.icns`（放 PNG 会校验报错），`main` 字段支持配置为 `"./cmd/inkpoint"`。

---

## 四、全量构建、测试与交叉编译实测记录

| 检查命令 | 平台 / 模式 | 结果 | 说明 |
| --- | --- | --- | --- |
| `CGO_ENABLED=0 go build ./...` | `darwin/arm64` | **通过** | 含 `cmd/inkpoint`、`cmd/spike-ime`、`internal/gate0` |
| `CGO_ENABLED=0 go build -tags e2e ./cmd/spike-ime` | `darwin/arm64` | **通过** | 含 `plugins/automation` E2E 插件 |
| `CGO_ENABLED=0 go test -v ./...` | `darwin/arm64` | **通过** | `internal`（1 个边界守卫用例）+ `internal/gate0`（9 个顶层测试 + 3 个子测试全绿） |
| `go test -race ./...` | `darwin/arm64` | **通过** | `internal`（1.348s）+ `internal/gate0`（38.048s）零 data race |
| `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...` | Linux amd64 交叉编译 | **通过** | 输出 `LINUX_OK` |
| `CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build ./...` | Windows amd64 交叉编译 | **通过** | 补齐 `golang.org/x/net v0.59.0`（含 `publicsuffix`）校验条目后输出 `WINDOWS_OK`（原发现备注：初始 `go.sum` 未含 `mygo/internal/contentrules` 的 Windows 条件子包校验条目） |

---

## 五、进入 Wave 1 前的契约冻结与待办状态

1. **Spike 4 源码模式架构（已冻结）**：已由属主拍板锁定**候选 1**（`internal/doc` 保持 `[零 UI]` + `EditRemote` + `st.Version()` 对账 + 宿主自定义 `Undo/Redo` `MenuItem` 替代 `RoleUndo/RoleRedo`）。
2. **Spike 2 大文档重解析窗口策略（已冻结）**：已由属主拍板确认 M1a 阶段 `internal/syntax` 直连 `parser.Document.Edit()`（2k 块 `p95 ≤ 0.359 ms`），并预留大文档（> 5,000 块 / > 256 KB）分片重解析窗口接口，待 M1b ~1 MB 实机 GC/功耗测试决定是否开启。
3. **Spike 3 真机拼音确认（待确认）**：仅剩此项待属主运行 `CGO_ENABLED=0 go run ./cmd/spike-ime` 完成上述 5 步简体拼音手测，确认系统拼音候选窗贴光标与滚动跟随无异常后即可启动 Wave 1 5 路并行。
4. **Windows 交叉编译 `go.sum` 补齐（已完成并冻结）**：已在 `go.mod`/`go.sum` 精确补齐 `golang.org/x/net v0.59.0` 校验条目（未升级 `mygo` 且保留全部平台校验），`CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build ./...` 已通过。
