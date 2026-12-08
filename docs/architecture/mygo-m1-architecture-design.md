# Inkpoint（MyGo Native UI 版）总体架构与 M1 详细设计文档（v2）

> **状态**：v2（**Gate 0 已完成并冻结契约**，已基于 `egoist/mygo@v1.0.0-beta.6` 实测并吸收 6 处 API 差异；属主已拍板确认：**核心数据模型**（单一源码事实源 + 增量衍生投影）、**Rust `beta` 分支冻结为只读**、**液态玻璃左侧栏采用选项 2 `glass.Glass{Native: true}` + 关闭开关**、**源码模式共享撤销锁定候选 1**、**M1a 直连 `parser.Document.Edit()` 并预留分片重解析窗口**、**三端交叉编译 `go.sum` 已补齐**；**待属主完成 `cmd/spike-ime` 5 步简体拼音手测确认后启动 Wave 1**）  
> **日期**：2026-12-08  
> **目标分支**：`feature/mygo-native-ui-poc`（限时实验分支；从 `main` 切出后单 commit 清理旧 TS/Rust 文件，纯 Go 干净根目录，落在 Orca 托管 worktree；通过 Go/No-Go 前绝不合回 `main`）  
> **工具链**：Go `1.27.3+`（本机 `go1.27.4 darwin/arm64`）、`github.com/egoist/mygo@v1.0.0-beta.6`、`CGO_ENABLED=0`  
> **核心定位**：零历史兼容、不复用 Tauri（`main`）与 GPUI（`beta`）；**编辑器体验第一**，AI 放 M3。

### v1 → v2 关键修订摘要
1. 修正 `ui.ShapeRichTextWith` 返回的 `*internal/text.Layout` 未导出问题，改为 `CachedLayout` 闭包封装，并从 shaping 缓存键移除 `Dark bool`；
2. 修正 `parser.Block.Revision()` 仅覆盖 inline 块且 Setext 改级不递增的问题，改为复合缓存键 + 非 inline 块自管内容 revision/hash；
3. `OffsetMap.Pieces` 改为**块内相对字节偏移**（查表叠加 `block.Start`），并补充 `joinTexts` 合并转义/实体/续行时的重扫拆分规则；
4. 明确 `ui.TextInputClient` 暴露 **Display UTF-16** 坐标系，`UnmarkText()` 必须提交预编辑文本为 `OriginIMECommit`；
5. 补充 `ui/editor` 源码模式 `Command(run==false)` 菜单可用态与非选区 IME 缺口，纳入 Gate 0 实测决策；
6. 在并行 Wave 1 之前增设 **Gate 0 Spike（1–2 天）**，并将 M1 拆为 **M1a（核心手感）** 与 **M1b（液态玻璃外壳）**，补齐 11 条历史交互不变量；
7. 修正 `plugins/glass` 左侧栏分层方案、补齐 macOS QuickLook 脱离 JS `quicklook-engine.js` 的 M3 替代方案，并将 M2 拆为表格（M2a）与公式/图表（M2b/M2c）解耦交付。

---

## 一、三轨边界与两道 Go/No-Go 门禁

- **分支分工**：
  - `main`（Tauri v0.28.1）：正常生产维护与发版；
  - `beta`（Rust GPUI v0.23.4）：建议实验期间**冻结为只读**，避免三轨并行分裂精力；
  - `feature/mygo-native-ui-poc`：限时实验线，在通过 Gate 1 前**不接正式发版 / R2 自动更新 / QuickLook**，也不追 `main` 的外围新功能（如引用图、移动文件自动修链接）。
  - 在 `docs/architecture/` 保留一份指向 `main` 分支 `docs/agent/specs/` 的行为契约索引，防止规范漂移。

### Gate 0（已完成并冻结契约，待属主 5 步真机拼音手测确认后启动 Wave 1）
实测数据与基线记录见 [gate0-spike-report.md](./gate0-spike-report.md)：
1. **`CachedLayout` 闭包封装（已通过）**：`CGO_ENABLED=0` 编译通过，明暗主题切换与重绘 0 次多余 shaping（`CacheShapes=1, CacheHits=3`）；
2. **`parser.Document.Edit()` 真实延迟（已通过并冻结策略）**：1k/2k 块混合结构全矩阵 `p95 ≤ 0.359 ms`；~1 MB（33,698 块）头部因 `d.src` 全串拼接与 `tail` 克隆（`sizeof(Block)=272 B`）致 `p95 = 2.318 ms`（`10.52 MB/op`）。**已冻结策略**：M1a 直连 `parser.Document.Edit()`，`internal/syntax` 预留大文档（`> 5,000` 块或 `> 256 KB`）分片重解析窗口扩展点，待 M1b ~1 MB 实机 GC/功耗实测后决定是否启用；
3. **macOS 真机中文 IME（自动化与烟测通过，待属主 5 步简体拼音手测）**：Display UTF-16 `TextInputClient` 单测全绿，AppKit/Metal 实窗与 `plugins/automation` 烟测通过；待属主运行 `CGO_ENABLED=0 go run ./cmd/spike-ime` 完成真机拼音候选窗确认；
4. **源码模式共享撤销方案（已通过并冻结候选 1）**：实测对比候选 1 与候选 2 后锁定**候选 1**（见第 4.5 节），保持 `[零 UI]` 包纯洁并避免 `+7.15 MB` 体积与 `+5.85 s` 冷编译税。

### Gate 1（M1 退出 Go/No-Go 决策）
必须同时满足以下三项才继续投入 M2/M3，否则归档实验分支收拢回既有路线：
- 2,000 段**混合结构**文档头/中/尾打字、退格、回车、方向键 **p95 稳定 ≤ 16 ms**（显著优于 `beta` 的 ~67.6 ms；追踪目标 ≤ 8.3 ms / 120Hz）；
- macOS 中文 IME 无阻塞缺陷；
- MyGo 上游无难绕过的渲染、空转/打字功耗（`#2950`）或崩溃阻断。

---

## 二、核心数据模型：单一源码事实源 + 增量衍生投影

**不是「平铺字符串贴正则装饰」，也不是「脱离源码的纯 AST 双向重序列化」**；而是延续 Inkpoint 既有基因的 **单一源码事实源 + 增量衍生只读投影**：

```mermaid
flowchart TB
    Disk[".md 文件（UTF-8，保留 per-line LF / CRLF / CR）"] <-->|"原子写盘 + 预期磁盘版本校验"| L1

    subgraph L1["第 1 层：权威数据层 internal/doc（零 UI 依赖）"]
        Buf["Source Buffer（UTF-8 Markdown 字节 + 行尾表）"]
        Sel["Selection（源字节偏移 Anchor/Head + Upstream + TypingBias）"]
        Hist["共享 Transaction 撤销/重做栈（支持 OriginRemote 变基）"]
        IME["Composition 临时叠加层（不进 History，不标 dirty；UnmarkText 时提交）"]
    end

    L1 -->|"增量 ByteEdit{Start, End, Text}"| L2
    L1 <-->|"同一 Transaction 协议"| SrcView["源码视图 Cmd+/（复用 mygo ui/editor）"]

    subgraph L2["第 2 层：增量衍生与投影层 internal/syntax + internal/typeset（零 UI 依赖）"]
        Parser["parser.Document.Edit()（CommonMark 652/652 + GFM + Math + Frontmatter + CJK 强调）"]
        Ext["轻量后处理：==高亮== / 显式 EmptyLine 块 / 非 inline 块自管 ContentHash"]
        Proj["块内相对偏移 InlineProjection：DisplayRuns + OffsetMap(RelSrcByte ↔ DispRune)"]
        Parser --> Ext --> Proj
    end

    L2 -->|"仅视口可见块 + 上下缓冲带"| L3
    L2 -.->|"M2/M3 复用"| Export["HTML / 纯 Go 矢量 PDF / MCP 渲染导出"]

    subgraph L3["第 3 层：排版缓存与 GPU 交互层 internal/editorview（MyGo Native UI）"]
        Cache["LayoutCache：CachedLayout 闭包封装，key 不含 Dark"]
        Fen["双 Fenwick Tree：块高度前缀和 + Display UTF-16 偏移前缀和"]
        TIC["ui.TextInputClient（Display UTF-16 坐标系，macOS NSTextInputClient）"]
        Paint["ui.Painter（Metal 120Hz，paint-only 光标闪烁）"]
    end
```

---

## 三、仓库目录结构（纯 Go 干净根目录）

从 `main` 切出 `feature/mygo-native-ui-poc`，**单 commit 删除**旧 TS/pnpm/Rust 文件（不用 `--orphan`），CI workflow 与 `main` 的 release/changeset 流水线完全隔离：

```text
md-editor/
├── go.mod                      # go 1.27.3，核心仅依赖 github.com/egoist/mygo@v1.0.0-beta.6
├── go.sum
├── mygo.json                   # 应用元数据、文件关联 (.md/.markdown/.mdown/.mkd)；注：icon 接收 PNG（默认 resources/icon.png），macos.icon 仅接收 .car/.icon/.icns，main 指向 "./cmd/inkpoint"
├── AGENTS.md                   # 纯 Go 开发/测试/分支/Commit 规范
├── LICENSE                     # GPL-3.0-or-later
├── NOTICE
├── resources/                  # icon.png / icon-dev.png / macOS InfoPlist.strings
├── docs/
│   └── architecture/           # 本设计文档 + 指向 main 分支 docs/agent/specs/ 的索引
├── .github/workflows/
│   └── ci-mygo.yml             # 独立实验分支 CI（先验证 runner 可拉取 Go 1.27.3+）
├── cmd/
│   └── inkpoint/
│       ├── main.go             # 入口、单实例锁、OnOpenFile FIFO 队列
│       └── automation_e2e.go   # //go:build e2e 导入 plugins/automation
└── internal/
    ├── doc/                    # [零 UI] Buffer、行尾表、Selection、Transaction、共享 Undo、RemoteEdit 变基
    ├── syntax/                 # [零 UI] parser.Document 封装、非 inline 块 rev/hash、==高亮==、CJK 词边界、Frontmatter
    ├── typeset/                # [零 UI] 扁平 VisualBlock、DisplayRun、块内相对 OffsetMap、joinTexts 拆分、EmptyLine
    ├── geometry/               # [零 UI] 双 Fenwick Tree（高度 + Display UTF-16）、统一坐标换算、goalX、视口切片
    ├── editorview/             # [MyGo UI] Typora 画布（TextInputClient + CachedLayout + Painter）+ ui/editor 源码适配器
    ├── storage/                # [零 UI] 原子写盘、预期磁盘版本校验、pending draft 与 hot-exit 分离、外部变更检测
    ├── workspace/              # [零 UI] 多标签（按 TabID 索引）、文件树扫描与 CRUD、最近文件、拖放分类器
    ├── settings/               # [零 UI] JSON 配置持久化（共享字号、主题、玻璃开关、自动保存、AI 预留节）
    ├── theme/                  # [MyGo UI] 明暗色板、Liquid Glass 令牌、macOS 交通灯 inset 常量
    ├── app/                    # [MyGo UI] 窗口外壳、顶栏、侧栏、标签条、查找替换、OpenOverlays、设置窗、原生菜单
    ├── tex/                    # [M2b, 零 UI] 独立自研纯 Go 公式排版（系统 STIXTwoMath + 矢量路径）
    ├── mermaid/                # [M2c, 零 UI] 独立自研纯 Go Mermaid（flowchart/sequence/state/timeline）
    ├── pdf/                    # [M3, 零 UI] 独立自研纯 Go 流式矢量 PDF（书签/锚点/CJK）
    ├── ai/                     # [M3, 零 UI] 自研极简写作 Harness + Provider 抽象 + 隐私路由 + opt-in 画像 + Eval
    └── mcp/                    # [M3, 零 UI] modelcontextprotocol/go-sdk 本地 MCP Server
```

**依赖边界守卫（CI 自动单测，Gate 0 已冻结）**：所有标注 `[零 UI]` 的包**严禁** import `github.com/egoist/mygo`、`github.com/egoist/mygo/ui` 或 `github.com/egoist/mygo/ui/editor`（仅允许纯标准库的 `mygo/ui/markdown/parser` 与 `mygo/ui/syntax`）。*(注：Gate 0 Spike 4 已锁定候选 1，确认 `internal/doc` 不直接封装 `ui/editor.Buffer`。)*

---

## 四、核心数据结构与修正后的 MyGo 契约

### 4.1 权威文档层（`internal/doc`）

```go
type ByteEdit struct {
	Start int    // 应用前 UTF-8 源字节起点
	End   int    // 应用前 UTF-8 源字节终点
	Text  string // 替换文本（内部换行统一为 '\n'）
}

type TypingBias uint8

const (
	BiasDefault TypingBias = iota
	BiasOutside            // 落在隐藏标记外侧（不继承格式）
	BiasInside             // 落在隐藏标记内侧（继承格式）
)

type Selection struct {
	Anchor   int        // 源码 UTF-8 字节偏移
	Head     int        // 源码 UTF-8 字节偏移
	Upstream bool       // 软换行/Bidi 视觉亲和度（对应 ui.TextUpstream / TextDownstream）
	Bias     TypingBias
}

type EditOrigin uint8

const (
	OriginInput EditOrigin = iota
	OriginDelete
	OriginIMECommit  // 独立 1 步 Undo，不与前序碎字合并
	OriginCommand    // 格式快捷键 / 标题 / 列表 / 粘贴 / 草稿恢复 / 表格重排（独立 1 步）
	OriginSourceMode // 源码模式编辑（进同一条撤销栈）
	OriginRemote     // 外部文件重载 / MCP / AI 远端变更（不清空 Undo，变基迁移偏移）
)

type Transaction struct {
	Version   uint64
	Edits     []ByteEdit
	Inverse   []ByteEdit
	BeforeSel Selection
	AfterSel  Selection
	Origin    EditOrigin
	Timestamp int64 // 可注入假时钟，避免测试依赖 wall-clock
}

// Composition 是 IME 预编辑临时叠加层：不写 Buffer、不进 History、不标 dirty。
type Composition struct {
	Active      bool
	ReplaceFrom int    // 源码字节起点
	ReplaceTo   int    // 源码字节终点
	Text        string // 预编辑文本（带下划线）
	SelStart    int    // Text 内 UTF-8 起点
	SelEnd      int    // Text 内 UTF-8 终点
}
```

### 4.2 块内相对 `OffsetMap` 与 `joinTexts` 重扫规则（`internal/typeset`）

- **`MapPiece` 存块内相对字节偏移**（相对 `VisualBlock.SrcStart`），文档头部插入 1 字节时，下方未变块**只需平移 `SrcStart`/`SrcEnd`，其 `InlineProjection`、`OffsetMap` 与 `CachedLayout` 全部保持有效！**
- **正确处理 `parser` 的 `joinTexts` 合并与多行 `SoftBreak`**：核实 `mygo/ui/markdown/parser/inline.go` 与 `html.go` 后，`joinTexts` 会把 `\*` 转义、`&amp;` 实体合并为单个 `Inline{Kind: Text}`（`len(inl.Text) != inl.End - inl.Start`）；在多行引用/列表中，换行处的 `Inline{Kind: SoftBreak}` 本身会跨越 `\n> `（实测 `End - Start = 3`），而跨行行内代码 `Inline{Kind: Code}` 亦会因剥离 `> ` 续行前缀导致 `len(inl.Text) != inl.End - inl.Start`。
  - **规则**：构建 `OffsetMap` 时，若 `src[inl.Start:inl.End] == inl.Text` 走快路径生成 1 段 `PieceText`；**否则**按 `d.Line(blockIdx, k)` 与 `d.LineCount(blockIdx)` 逐行重扫（已实测 `d.Line(i, k)` 对包括 `Paragraph`/`Heading` 在内的所有含 `segs` 叶块均有效），把引用/列表续行前缀记为 `PieceHidden`，把 `\*` 转义与 HTML 实体记为 `PieceEntity`（整段映射到解码后的 rune），严禁假设 `parser.Text` 是 1:1 切片。

```go
type PieceKind uint8

const (
	PieceText     PieceKind = iota // 1:1 UTF-8 映射
	PieceHidden                    // 隐藏标记（"**"、"## "、"> " 续行前缀、"](url)"），DispLen == 0
	PieceAtomic                    // 不可分内联对象（行内公式/图片），占 1 个 U+FFFC rune
	PieceEntity                    // 转义或实体（"\*" -> "*"、"&amp;" -> "&"）
	PieceComposed                  // IME 临时预编辑文本（仅展示期存在）
)

type MapPiece struct {
	RelSrcStart, RelSrcEnd int // 相对 block.SrcStart 的 UTF-8 字节偏移
	DispStart, DispEnd     int // 块内 DisplayText 的 rune 偏移
	Kind                   PieceKind
	FormatMask             FormatFlags
}
```

#### 映射示例：`你好 **世界**！`（`block.SrcStart = 100`）
- `[0, 7)` `"你好 "` ↔ `[0, 3)` (`PieceText`)
- `[7, 9)` `"**"` ↔ `[3, 3)` (`PieceHidden`)
- `[9, 15)` `"世界"` ↔ `[3, 5)` (`PieceText`, Bold)
- `[15, 17)` `"**"` ↔ `[5, 5)` (`PieceHidden`)
- `[17, 20)` `"！"` ↔ `[5, 6)` (`PieceText`)
- 查全局源偏移时统一加 `block.SrcStart`；`TypingBias` 控制光标停在 `disp=3` 时写入 `107`（粗体外）还是 `109`（粗体内）；删空 `**a**` 成 `****` 时自动清理孤立空标记（1 步 Undo 还原）。

### 4.3 复合缓存键与未导出 `*text.Layout` 闭包封装

已核实 `ui/shaperich.go` 返回 `*internal/text.Layout`（未导出类型，外部包不能做 struct/map 字段），且 `parser.Block.Revision()` 对 `CodeBlock`/`HTMLBlock`/`Frontmatter`/`ThematicBreak`/`MathBlock` 恒为 `0`、Setext 标题改级（`---` ↔ `===`）时 `rev` 不变。同时需注意 3 项 `mygo@v1.0.0-beta.6` 实测 API 约束：
1. `l.Selection(from, to)` 返回 `[]internal/text.Rect`（非 `[]ui.Rect`），`CachedLayout.Selection` 闭包内必须逐项显式转换 `ui.Rect(r)`；
2. `ui.Tester.Stats().Shaped` 仅统计 `ui.Text` / `ui.TextEdit`，不统计 `ShapeRichTextWith`，自绘画布零冗余 shaping 必须通过 `LayoutCache` 自带计数器验证；
3. `Context.ShapeRichText(spans, attrs, width)` 仅支持纯宽度参数（走窗口 `text.System`），带 `TextShape` 的 `ui.ShapeRichTextWith` 仅为包级函数（走 `text.Shared()`）。

```go
// LayoutKey 唯一决定一段文本的 shaping 几何；刻意不含 Dark bool（切深浅色只重绘，不重排）。
type LayoutKey struct {
	Kind        BlockKind
	Level       uint8   // H1..H6
	Alert       uint8   // GitHub Alert 类型
	QuoteDepth  uint8
	ListIndent  uint8
	ContentRev  uint64  // inline 块取 (parserRev | hash 辅助)，非 inline 块由 internal/syntax 计算 fnv1a64
	WidthPx     int32   // 量化后的可用宽度（DIP * scale 取整）
	FontSizeQ   uint16  // 字号 * 4
	HasComp     bool
}

// CachedLayout 通过闭包隐藏未导出的 *internal/text.Layout，支持 LRU 缓存（默认上限 512 块）。
type CachedLayout struct {
	Width, Height   float32
	DispRunes       int
	DispUTF16Len    int
	Paint           func(p *ui.Painter, spans []ui.Span, x, y float32, fallback style.Color)
	CaretAt         func(pos ui.TextCaretPosition) (x, y, h float32)
	PositionAt      func(x, y float32) ui.TextCaretPosition
	MoveCaret       func(pos ui.TextCaretPosition, dir int) ui.TextCaretPosition
	SelectionRanges func(anchor, caret ui.TextCaretPosition) []ui.RuneRange
	Selection       func(from, to int) []ui.Rect
}
```

### 4.4 `ui.TextInputClient` 坐标系与 IME 契约
- **统一暴露 Display UTF-16 坐标系**（包含块间 `\n` 分隔符及组词期 `PieceComposed` 长度增量），通过第二棵 Fenwick Tree 维护全局 `Display UTF-16` 前缀和（`O(log N)` 互转），确保 macOS `NSTextInputClient` / 听写 / 长按重音在 `**世界**|` 处查到的前一个字符是 `界` 而非 `**`。
- **`UnmarkText()` 必须提交**：失焦时 MyGo 引擎调用 `UnmarkText()`（语义为保留已组词文本并结束组词）；因 `Composition` 不在 `Buffer` 中，`UnmarkText()` **必须把 `comp.Text` 以 `OriginIMECommit` 提交进 `Session`**。
- **强制 flush 时机**：切换标签、执行保存、`Cmd+/` 切换源码模式前，先 flush 活跃组词。

### 4.5 源码模式（`Cmd+/`）共享撤销方案（Gate 0 已冻结：**候选 1**）
已核实 `ui/editor/input.go` 在 `Command(name, run==false)` 时直接读 `ed.buf().CanUndo()/CanRedo()`（绕过 `OnInput`），`ui/menu_edit.go` 在 macOS 上 `EditItems()` 不包含 `"undo"`，顶部菜单 `mygo.RoleUndo`/`RoleRedo` 直接走 `SurfaceCommandEnabled`；同时 `ReplaceText` 在非选区替换（如 macOS 长按字母选重音）时亦绕过 `OnInput`。基于 Spike 4 量化对比，属主已拍板锁定**候选 1**：
1. **`[零 UI]` 核心**：`internal/doc` 保持零 UI 依赖，自持源码字节、`Selection` 与共享 `Transaction` 撤销栈；
2. **源码缓冲区双向同步**：`internal/editorview` 源码视图适配器通过 `EditRemote` 将 `Session` 变更推入 `editor.Buffer`，并用 `ui.Effect` 订阅 **`editor.State.Version()`**（内置 `st.ed.track()`），自动捕获绕过 `OnInput` 的非选区 IME 替换，回滚 `Buffer` 局部撤销后归一进 `Session` 单一撤销栈；
3. **菜单可用态一致**：宿主菜单栏 `Edit → Undo / Redo` **禁止使用 `mygo.RoleUndo` / `mygo.RoleRedo`**，改用绑定 `activeSession.CanUndo()` / `CanRedo()` 的自定义 `mygo.MenuItem`（配 `CmdOrCtrl+Z` / `Shift+CmdOrCtrl+Z` 加速器），并在 `editor.State.OnInput` 中同步拦截 `InputCommand` / `Cmd+Z` / `Cmd+Shift+Z`。

---

## 五、M1 必须前置锁死的 11 条历史不变量（源自 `main`/`beta` 真实踩坑）

1. **空行与容器退出**（`main #334`、`beta #306`）：`> xxx` → Enter → Enter 退到文末真实空行时绝不吞 Enter/Backspace/Delete，`ArrowUp`/`ArrowLeft` 不整块原子选中引用；空引用行（`> `）、空列表项（`- `）、仅有 `[!NOTE]` 行的 GitHub Alert（`parser` 产出 `LineCount == 0`）、以及列表内部分隔空行，都必须生成可落光标、可 IME 组词的渲染行。
2. **切模式状态归零 + `mode generation`**（`main #334`、`beta #307`）：切 `Cmd+/` 时清零 `TypingBias`、组词、虚拟尾行、浮层，并递增 `modeGen` 阻止旧异步结果跨模式落盘。
3. **IME 连续组词保护**（`main #334`）：marker 边界 association 不得向外扩张吞掉预编辑文本；单测/实机必须覆盖**空引用行与粗体边界连续多次 `SetMarkedText`**。
4. **单一坐标换算函数**（`beta`）：点击、拖选、光标绘制、`BoundsForRange`（IME 候选窗）全部复用 `internal/geometry` 中同一份 `content ↔ element` 换算函数，杜绝滚动后漂移。
5. **容器内代码围栏退格守卫**（`beta #307`）：代码体首字节退格禁止吞掉开围栏换行，必须覆盖嵌套在引用/列表内的围栏（如 `> ```rust`）。
6. **热路径零重复全量解析**（`beta #307`）：退格、回车、方向键守卫以及大纲（Outline）提取全部复用同一份已解析 `parser.Document`。
7. **CJK 强调与链接目标字节保真**（`beta #307`）：单测覆盖 `**“简单”**`、`**「a」**到**「b」**` 及含全角标点的链接 `[文档](文件「甲」.md)`，绝不改写目标字节。
8. **链接与本地图片安全**（`beta #307`）：单击链接选中可编辑，`Cmd+Click` 才跟随；`#fragment` 锚点支持中文/全角/百分号编码/重名标题；含空格相对路径用 `<...>` 包裹；**拒绝 symlink 逃逸**；缺失图片目录先弹窗确认（取消无副作用）。
9. **查找替换与 `Escape` 栈**（`beta #307`/`#310`）：编辑时 live 重算匹配（不抢光标不滚动）；替换采用 guarded replace（校验 expected bytes，陈旧返回 `StaleMatch`），绑定产出该匹配的 query；`Escape` 按显式 `OpenOverlays` 绘制栈只关最顶层，输入框优先消费。
10. **保存、外部变更与多标签隔离**（`main #318`、`beta #307`/`#310`）：落盘前校验预期磁盘版本（防 watcher 晚到静默覆盖外部修改）；原子写临时文件 + rename；pending draft 与 hot-exit session 分离 owner；草稿恢复是一步可撤销 `Transaction`；关闭脏标签按 **`TabID`** 校验（绝不按 active tab 索引）；dirty 圆点预留固定占位防文字抖动。
11. **系统打开与无文本块**（`beta #307`）：`OnOpenFile` 全量入队（FIFO + 身份去重），忙时/最小化时等待恢复不丢弃；不可读文件给清晰错误提示；`ThematicBreak` 等无文本块不分配虚假文本行 key。

---

## 六、macOS 原生外壳与 `plugins/glass` 布局规范（M1b）

> **角色说明**：当前 `orca bot list` 无独立 `UI Designer` bot，默认沿用 `main` 既有视觉规范为基线（若属主需要可新建 bot 或亲自审图）。

### 液态玻璃左侧栏分层方案（已锁定选项 2：`e329` 属主拍板）
默认 `glass.Glass{Native: false}` 通过 shader 采样**同一窗口帧内画在它下方的元素**；若放进并排不重叠的 `ui.SplitView`，底下只有纯色背景，**没有玻璃透视效果**。属主已拍板锁定：
- **采用选项 2（系统桌面透视）**：侧栏使用 **`glass.Glass{Native: true}`**（macOS 26+ 用 AppKit `NSGlassEffectView` 透视窗口背后桌面，macOS 14/15 自动回退 shader）。
- **必须提供「关闭液态玻璃材质」设置开关**（兼顾功耗与后续 Linux Vulkan SPIR-V 退化 CPU 场景），并自动遵循系统 `Reduce Transparency` / `High Contrast`（`plugins/glass` 内部已支持）。

### 既有视觉与交互约束清单
- 顶栏：**文件名与版本更新按钮同时可见**（`#325`）；macOS 交通灯 inset 收敛为 `internal/theme/chrome.go` 单个常量（应对 `#3089`）。
- 侧栏：顶栏左侧**单图标切换「文件树 ↔ 大纲」**、标题居中（`#337`）；文件树图标列对齐与缩进引导线（`#339`）。
- 设置窗口：**「设置」标题仅在顶部显示**；一级分组 `16px/600`、字段 `13px/500`、组距 `24px`（`#326`/`#328`）；**字号设置采用带 `−`/`+` 按钮、每次增减 `1 px` 的输入框，同时作用于 WYSIWYG 与源码模式**；MCP 本地连接配置归入「AI」设置（M3 启用，**M1 主菜单不放未就绪 AI 入口**，`#331`）。
- 拖放提示：拖入文件悬停时显示横幅（复用真正 drop 的同一分类器，区分打开 `.md`、插入图片与拒绝提示，`#310`）。

---

## 七、分阶段里程碑（拆细可验收）

| 阶段 | 范围 | 关键退出门槛 |
| --- | --- | --- |
| **Gate 0（1–2 天）** | 4 项 Spike 验证（`CachedLayout`、`parser.Edit` 头/中部基准、macOS 真机拼音 IME、`ui/editor` 撤销菜单） | 4 项全部拿到实测数据并冻结接口契约 |
| **M1a（核心手感闭环）** | 多标签（按 `TabID`）+ 自研 Typora 画布（H1–H6、段落、显式空行、粗/斜/删/行内代码/`==高亮==`/链接、无序/有序/任务列表、嵌套引用、围栏代码块高亮、分割线、独立图片、Frontmatter、HTML 源码块）+ 即时语法与快捷键 + **补齐手感项**（`Tab`/`Shift+Tab` 2 空格 vs 列表升降级、跨块拖选自动滚屏、CJK 双击选词/三击选段、`Opt/Cmd+方向键`、`Shift+Click`、`goalX`、软换行亲和度）+ macOS IME + `Cmd+/` 共享撤销 + 原子保存/脏保护 | `go test -race ./...` + 300 步随机 property test + Fuzz + 混合结构 2k 段基准 **p95 ≤ 16 ms**（目标 ≤ 8.3 ms） |
| **M1b（液态玻璃外壳）** | 液态玻璃顶栏/侧栏（含材质开关）、文件树 CRUD/拖拽与缩进引导线、大纲、拖放悬停横幅、查找替换（guarded replace）、`OpenOverlays` Escape 栈、设置窗、自动保存/草稿恢复/外部变更横幅、GitHub Alerts、HTML 复制、`.app`/`.dmg` 打包 | `mygo-automation` 空白隔离根目录连跑两次全绿 + B 类人工清单 + 功耗实测 + `/Users/ikun/Documents/md/111/` demo 文档 |
| **M2a（表格）** | GFM 表格所见即所得（每单元格独立 `InlineProjection`、Tab/方向键导航、行列手柄拖拽、单步 Undo） | 独立交付，不回退 M1 帧率 |
| **M2b（公式）** | 独立自研纯 Go **`internal/tex`**（macOS 预装 `STIXTwoMath.otf`/`STIXGeneral*.otf` + 缺失降级 + 程序化矢量结构件）与行内公式浮窗 | 锁定最小语法白名单，超范围降级源码 |
| **M2c（Mermaid）** | 独立自研纯 Go **`internal/mermaid`**（`flowchart`/`sequence`/`state`/`timeline`），其余降级源码块 | CJK 真实 `Measure` 测宽，直接 `ui.Painter` 绘矢量 |
| **M3（AI + 导出 + QuickLook）** | • 自研 **`internal/ai`**（`Provider` 抽象、`llama-server` 子进程、隐私路由、GBNF/LoRA/KV cache、前置守卫/思维链剥离/四重锚点、**默认显式 opt-in 且与 MCP 隔离的空闲本地写作画像**、云端混合路由、`eval` 离线评测）<br>• 自包含 HTML 导出（保底）+ 独立自研 **`internal/pdf`**（流式矢量 PDF，书签/锚点/CJK `.ttc`）<br>• **`internal/mcp`**（`modelcontextprotocol/go-sdk`，含自身渲染器导出）<br>• **macOS QuickLook 扩展替代方案**（见下文说明） | Eval 达标、PDF 复制中文不乱码、DMG 实机安装验证 |

> **macOS QuickLook 已知断裂点与 M3 替代方案**：  
> `main` 的 `InkpointQuickLook.appex` 是 Swift 通过 `JavaScriptCore` 执行 `quicklook-engine.js`（由 `packages/compiler` 经 Vite 打包）。清理 TS/pnpm 后 `build-quicklook.sh` 将失去该 JS 引擎。M3 需从两条路二选一：① **纯 Swift 静态 HTML 渲染器**（最契合 QuickLook 沙盒）；② **Go 离线 HTML 渲染器编成 C 静态库（独立扩展构建步骤）桥接给 Swift**（避免沙盒内 `exec` 子进程受限）。同时在 M3 验证 `mygo build` 后注入 `Contents/PlugIns/*.appex` 与重签名脚本。

---

## 八、验收与性能门禁规范

1. **零 UI 单测**：`go test -race ./...` + 包 import 边界测试 + `OffsetMap` 单调完备性 + 300 步随机编辑「增量 ≡ 全量逐字段等价」property test + `go test -fuzz`。
2. **混合结构性能基准（严禁纯段落 fixture）**：
   - Fixture 每 50 块混排标题、段落、列表、引用、代码围栏、链接、粗斜体、空行与 CJK，每次输出记录 **commit SHA + fixture fnv1a64 hash**；
   - 矩阵：**头部 / 中部 / 尾部** × **打字 / 退格 / 回车 / 上下方向键** × **大纲侧栏开/关**；
   - 指标：p50 / p95 / p99、max、`allocs/op`、`B/op`；**2,000 段阻断线 p95 ≤ 16 ms，追踪目标 ≤ 8.3 ms**；
   - 另测 **空转（光标闪烁 + 液态玻璃）与持续打字的 CPU / GPU 占用**（验证 `#2950` 实际影响）。
3. **实机 E2E（`mygo-automation`）**：
   - 空白隔离配置根目录连跑两次全绿；启动前杀旧实例防 `open -a --env` 污染真实配置；
   - 截图前断言 `CGSSessionScreenIsLocked == 0` 防锁屏黑帧；
   - **未签名构建产物 sha256 证据作废规则**：任何生产代码改动须重新打包复跑。
4. **精简 B 类人工验收清单**：系统拼音候选窗贴光标与滚动跟随、空引用行连续组词、真实剪贴板图片、缺失图片目录确认、脏文档三选一（含原文件 md5 校验）、2k 段主观手感、不可读文件错误提示、浅/深色及降低透明度下的液态玻璃观感。
5. **可操作 Demo**：`/Users/ikun/Documents/md/111/` 产出 `demo-00` 导览 + 含混合 CRLF、引用尾空行、CJK 强调、含空格图片目录、长文 5 类示例文档（不动已有文件）。

---

## 九、Gate 0 通过后的并行 Worker 拆解

- **Gate 0（1 个 worker / `antigravity` `gemini-4-hydrogen`）**：在 Orca 托管 worktree 切 `feature/mygo-native-ui-poc`，单 commit 清理旧文件，初始化 `go.mod` / `mygo.json` / `AGENTS.md` / `ci-mygo.yml`，完成 4 项 Spike 实测并回报数据。
- **Wave 1（M1a 零 UI 核心，契约冻结后 5 路并行）**：
  - `internal/doc`（`gemini-4-hydrogen`）
  - `internal/syntax` + `internal/typeset`（`gemini-4-hydrogen`）
  - `internal/geometry`（`pi` `deepseek-v4.1-flash`）
  - `internal/storage`（原子写盘、版本校验、草稿/hot-exit、外部变更，`pi` `deepseek-v4.1-flash`）
  - `internal/workspace` + `internal/settings`（多标签 `TabID`、文件树、最近文件、拖放分类器、配置，`pi` `deepseek-v4.1-flash`）
- **Wave 2（M1a/M1b UI，2 路并行）**：
  - `internal/editorview`（`gemini-4-hydrogen`）
  - `internal/theme` + `internal/app` + `cmd/inkpoint`（`pi` `deepseek-v4.1-flash`）
- **Wave 3（集成、基准、`mygo-automation` 实机 E2E、`.dmg` 打包与 Demo）**。

*所有 worker 派发时均明确要求：遇不确定、分歧或阻塞严禁自行猜测拍板，直接向我提问。*
