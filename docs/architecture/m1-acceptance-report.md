# Inkpoint MyGo Native UI — M1 集成与整体验收报告

> **分支**：`feature/mygo-native-ui-poc`（基线 `main` SHA：`39c0caa1` / `v0.28.1`）  
> **环境**：`go version go1.27.4 darwin/arm64`｜`macOS 27.0 (BuildVersion: 26A428)`｜`github.com/egoist/mygo@v1.0.0-beta.6`｜生产构建 `CGO_ENABLED=0`  
> **报告日期**：2026-12-09｜**解锁态补拍**：2026-12-09（桌面已解锁，`IOConsoleLocked: False`，详见 4.2 / 5.1 节）

---

## 一、分支基线与完整 Commit 链

- **冻结与隔离纪律**：`main`（Tauri v0.28.1）与 `beta`（Rust GPUI v0.23.4）在本实验线期间保持只读未改动；未执行 `git push` 或开 PR；未接正式发版 / R2 自动更新；未触碰 `/Users/ikun/Documents/md/111/`（由并行 worker 独立负责）。

| 顺序 | Commit SHA | 提交类型 | 说明 |
| --- | --- | --- | --- |
| 0 | `39c0caa1` | `main` 基线 | Tauri v0.28.1 行为契约基线 |
| 1 | `55e8d389` | 初始化 | 重置实验分支根目录（移除旧 TS/pnpm/Rust 工程脚手架） |
| 2 | `650ec888` | 骨架与 CI | 纯 Go `go.mod`、资源、`mygo.json`、`docs/architecture/` 与隔离 CI |
| 3 | `7228e185` | Gate 0 | 4 项高风险 Spike 验证与 [gate0-spike-report.md](./gate0-spike-report.md) |
| 4 | `4eb6f644` | 契约冻结 | 冻结 Gate 0 契约并补齐 Windows `go.sum` 校验和 |
| 5 | `00abf184` | Wave 1 | `[零 UI]` 核心包（`doc` / `syntax` / `typeset` / `geometry` / `storage` / `workspace` / `settings`）及包边界守卫 |
| 6 | `b7c305cf` | Wave 2 (Commit A) | `[MyGo UI]` 包：`internal/theme`、`internal/editorview`、`internal/app` |
| 7 | `61110f88` | Wave 3 (Commit B) | `cmd/inkpoint` 应用入口装配、E2E tag 接线与集成测试；`bench_test.go` 补全大纲开关对比；`app`/`editorview` 最小钩子 |
| 8 | `75079d63` | Wave 3 (Commit C) | 本验收报告 [m1-acceptance-report.md](./m1-acceptance-report.md) |
| 9 | *(本提交)* | 解锁态补拍 | 解锁态 Retina 实窗截图 5 张与解锁态 CPU% / RSS 采样补入本报告（无生产代码改动） |

---

## 二、全量构建、测试与静态检查汇总

### 2.1 构建、Vet、边界与交叉编译

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| Go Vet | `CGO_ENABLED=0 go vet ./...` | **PASS**（0 告警） |
| 默认构建 | `CGO_ENABLED=0 go build ./...` | **PASS** |
| E2E 二进制构建 | `CGO_ENABLED=0 go build -tags e2e -o /tmp/inkpoint-e2e ./cmd/inkpoint` | **PASS** |
| Linux 交叉编译 | `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...` | **PASS** |
| Windows 交叉编译 | `CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build ./...` | **PASS** |
| `[零 UI]` Import 边界 | `CGO_ENABLED=0 go test -v -count=1 ./internal -run TestZeroUIPackageImportBoundaries` | **PASS**（0.00s） |

### 2.2 全仓单元测试（`CGO_ENABLED=0 go test -json -count=1 ./...`）

总计 **333 个测试事件通过（`pass=333, fail=0, skip=0`）**：

| 包路径 | 状态 | 耗时 | 核心覆盖范围 |
| --- | --- | --- | --- |
| `github.com/wmasfoe/md-editor/cmd/inkpoint` | PASS | 0.328s | `theme_bridge`、`editorPaneAdapter`、CLI/环境变量隔离、无头全链路集成（含 0 冗余 shaping、symlink 图片拦截） |
| `github.com/wmasfoe/md-editor/cmd/spike-ime` | `[no test files]` | — | Gate 0 人工真机 IME 烟测程序 |
| `github.com/wmasfoe/md-editor/internal` | PASS | 0.317s | `TestZeroUIPackageImportBoundaries` 包边界守卫 |
| `github.com/wmasfoe/md-editor/internal/app` | PASS | 0.608s | 顶栏标题/更新共存、侧栏模式与缩进线、按 `TabID` 关闭脏标签、乐观锁冲突、草稿/会话分离、查找替换、Escape 栈、设置面板、菜单规则、拖放分类、`OpenFileQueue`、自动保存、链接安全跳转 |
| `github.com/wmasfoe/md-editor/internal/doc` | PASS | 0.182s | Per-line EOL 逐字节保真、单源撤销栈、IME 合成边界与超时/失焦提交、双模式 `ReconcileSourceText`、`Search` |
| `github.com/wmasfoe/md-editor/internal/editorview` | PASS | 2.248s | 虚拟化画布、2k 混合延迟矩阵、明暗切换 0 冗余 shaping、CJK 边界、Cmd+Click vs 普通点击、IME 合成、`Cmd+/` 共享撤销、即时格式、选区手势、`goalX`、HTML 转义复制 |
| `github.com/wmasfoe/md-editor/internal/gate0` | PASS | 34.727s | Gate 0 4 项 Spike 基准与契约测试 |
| `github.com/wmasfoe/md-editor/internal/geometry` | PASS | 0.178s | `Fenwick`、`DocUTF16Index`、`Viewport`、`GoalX` |
| `github.com/wmasfoe/md-editor/internal/settings` | PASS | 0.205s | 设置原子读写、归一化、`StepFontSize` 1px 步进、AI/MCP opt-in 默认隔离 |
| `github.com/wmasfoe/md-editor/internal/storage` | PASS | 0.388s | `WriteAtomic` 乐观锁、`DetectExternalChange`、`DraftStore`/`SessionStore`、`SafeResolveRelative` 防 symlink 逃逸 |
| `github.com/wmasfoe/md-editor/internal/syntax` | PASS | 0.114s | 增量语法树包装、非 inline 块 `fnv1a64`、高亮、标题锚点解析、大纲提取 |
| `github.com/wmasfoe/md-editor/internal/theme` | PASS | 0.373s | Light/Dark 调色板、对比度、GitHub 5 类 Alert、语法 Token 映射、`glass.Glass{Native: true}` 接口契约 |
| `github.com/wmasfoe/md-editor/internal/typeset` | PASS | 0.153s | `InlineProjection`、`OffsetMap` 单调完备性、300 步随机增量≡全量 property test |
| `github.com/wmasfoe/md-editor/internal/workspace` | PASS | 0.243s | `TabManager`、`Tree` 缩进线与 CRUD、拖放分类器、`OverlayStack`、`OpenFileQueue` |

### 2.3 竞态测试（`go test -race -count=1 ./...`）

全部 13 个含测试包 **PASS**（0 个 data race）：
- `cmd/inkpoint` (1.684s)、`internal` (1.378s)、`internal/app` (2.072s)、`internal/doc` (1.353s)、`internal/editorview` (26.466s)、`internal/gate0` (42.308s)、`internal/geometry` (1.305s)、`internal/settings` (1.263s)、`internal/storage` (1.328s)、`internal/syntax` (1.143s)、`internal/theme` (1.222s)、`internal/typeset` (1.383s)、`internal/workspace` (1.151s)。
- 注：`-race` 运行时插桩会产生约 5–15× 墙钟开销，[bench_test.go](../../internal/editorview/bench_test.go) 在 `raceDetectorEnabled == true` 时仍完整执行 2k 矩阵以验证并发安全，但仅在非 `-race` 生产模式下强制 `p95 <= 16.0 ms` 门禁。

### 2.4 Fuzz 模糊测试汇总（`CGO_ENABLED=0`）

| 目标函数 | 包 | 执行次数（3s） | 速率 | 新语料 | 结果 |
| --- | --- | --- | --- | --- | --- |
| `FuzzBufferEOLRoundTrip` | `internal/doc` | 667,270 | 222,401/sec | +3 (total 32) | **PASS** |
| `FuzzSessionReconcile` | `internal/doc` | 179,659 | 59,886/sec | +16 (total 104) | **PASS** |
| `FuzzProjector` | `internal/typeset` | 206,534 | 68,752/sec | +123 (total 919) | **PASS** |

---

## 三、2,022 块混合结构端到端基准矩阵

- **测试命令**：`CGO_ENABLED=0 go test -v -count=1 ./internal/editorview -run TestMixed2kEditorViewLatencyMatrix`
- **Fixture 指纹**：`commit=61110f88`、`blocks=2022`、`bytes=62869`、`fnv1a64=0x35e6d43dffe1f0eb`（每 50 块混排 Frontmatter、H1/H2/Setext 标题、段落、CJK 粗斜体/高亮/转义/HTML 实体、链接、无序/有序/任务列表、嵌套引用、Go 围栏代码块、分割线、HTML 块、数学块与多空行；每单元 5 次预热 + 40 次采样）
- **参考门限**：Gate 1 阻断线 **`p95 ≤ 16.0 ms`**｜120Hz 追踪目标 **`p95 ≤ 8.3 ms`**｜`beta`（Rust GPUI）基线 **~67.6 ms**

| 大纲侧栏 | 位置 | 操作 | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | 结论（vs 16ms / 8.3ms） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `off` | `head` | `type` | 0.769 | 1.083 | 1.149 | 1.191 | **PASS**（远低于 8.3ms） |
| `off` | `head` | `backspace` | 0.837 | **1.186** | 1.191 | 1.244 | **PASS** |
| `off` | `head` | `enter` | 0.792 | 1.109 | 1.124 | 1.130 | **PASS** |
| `off` | `head` | `arrow_down` | 0.000 | 0.000 | 0.000 | 0.000 | **PASS** |
| `off` | `middle` | `type` | 0.764 | 0.969 | 0.969 | 0.979 | **PASS** |
| `off` | `middle` | `backspace` | 0.759 | 1.008 | 1.098 | 1.230 | **PASS** |
| `off` | `middle` | `enter` | 0.760 | 1.019 | 1.024 | 1.070 | **PASS** |
| `off` | `middle` | `arrow_down` | 0.000 | 0.000 | 0.000 | 0.000 | **PASS** |
| `off` | `tail` | `type` | 0.639 | 0.927 | 0.932 | 0.934 | **PASS** |
| `off` | `tail` | `backspace` | 0.650 | 0.977 | 0.977 | 0.988 | **PASS** |
| `off` | `tail` | `enter` | 0.652 | 0.963 | 0.996 | 1.026 | **PASS** |
| `off` | `tail` | `arrow_down` | 0.000 | 0.000 | 0.000 | 0.000 | **PASS** |
| `on` | `head` | `type` | 0.930 | 1.342 | 1.352 | 1.376 | **PASS** |
| `on` | `head` | `backspace` | 0.929 | **1.364** | 1.388 | 1.395 | **PASS** |
| `on` | `head` | `enter` | 0.894 | 1.324 | 1.336 | 1.396 | **PASS** |
| `on` | `head` | `arrow_down` | 0.145 | 0.167 | 0.193 | 0.397 | **PASS** |
| `on` | `middle` | `type` | 0.852 | 1.201 | 1.223 | 1.296 | **PASS** |
| `on` | `middle` | `backspace` | 0.884 | 1.187 | 1.259 | 1.305 | **PASS** |
| `on` | `middle` | `enter` | 0.925 | 1.185 | 1.274 | 1.316 | **PASS** |
| `on` | `middle` | `arrow_down` | 0.151 | 0.242 | 0.245 | 0.288 | **PASS** |
| `on` | `tail` | `type` | 0.803 | 1.134 | 1.155 | 1.170 | **PASS** |
| `on` | `tail` | `backspace` | 0.910 | 1.233 | 1.450 | 1.725 | **PASS** |
| `on` | `tail` | `enter` | 0.872 | 1.356 | 1.401 | 1.562 | **PASS** |
| `on` | `tail` | `arrow_down` | 0.139 | 0.162 | 0.276 | 0.334 | **PASS** |

- **结论**：`outline=off` 最差 `p95 = 1.186 ms`（`outline=on` 最差 `p95 = 1.364 ms`），相对 `beta` 基线（~67.6 ms）降低约 **50×**，不仅远低于 16.0 ms Gate 1 阻断线，也满足 **8.3 ms（120Hz）** 目标。

---

## 四、`mygo-automation` 空白隔离双跑 E2E 与屏幕状态证据

### 4.1 锁屏态基线（首次运行，保留对比）

- **被测产物**：`/tmp/inkpoint-e2e`（`CGO_ENABLED=0 go build -tags e2e ./cmd/inkpoint`）
- **产物 SHA256**：`e0c2d39d3c59ddd0760542d9beb8b6e3f6fdbe97543302a1a93b6a8bb65daf46`
- **锁屏检查证据**（执行前复查 `ioreg -n Root -d1 -a`）：
  - `IOConsoleLocked: True`
  - `CGSSessionScreenIsLocked: True`（`kCGSSessionOnConsoleKey: True`）
- **截图处置**：严格遵守防黑帧纪律，**锁屏受限，待解锁后补拍**——本次跳过 `capture` 且未在 `scratch/wave3-screenshots/` 保留任何黑帧像素截图。
- **空白隔离双跑非截图断言结果**（Run 1 & Run 2 均使用全新 `mktemp -d` 作为 `INKPOINT_CONFIG_DIR` 与工作区目录，并串行拉起/销毁进程与 Unix socket）：

| 断言项 | Run 1 | Run 2 | 实测详情 |
| --- | --- | --- | --- |
| 窗口创建与 `idle` | **PASS** | **PASS** | `id=1`, `title="verify-doc.md — Inkpoint"`, `visible=True`, `contentBounds={166, 81, 1180, 760}`（锁屏下 `focused=False`） |
| 顶栏文件名与更新按钮同时可见 | **PASS** | **PASS** | `verify-doc.md` (`x=514.09, w=87.69`) 与 `版本更新` (`x=1043.89, w=65.67`) 无重叠截断 |
| 侧栏单图标切换 `文件树 ↔ 大纲` | **PASS** | **PASS** | 初始见 `打开目录` 与 `树节点 verify-doc.md`；点击 `切换侧栏模式` 后显示 `大纲项 Inkpoint 实机验收文档`、`大纲项 第二小节：大纲跳转验证` |
| 画布聚焦与中文输入 | **PASS** | **PASS** | 聚焦 `Inkpoint WYSIWYG Editor` 并注入 `"实机中文输入"`，切源码模式验证总长度 `129` 且包含该字符串 |
| 原生菜单 `撤销 / 重做` 与双模共享栈 | **PASS** | **PASS** | 调用 `menu ["编辑", "撤销"]` 后 `"实机中文输入"` 消失；`["编辑", "重做"]` 后恢复 |
| `Cmd+/` 源码模式往返 | **PASS** | **PASS** | `Inkpoint Source Editor` ↔ `Inkpoint WYSIWYG Editor` 正常切换 |
| 查找栏（`Cmd+F`）与 `Escape` 关闭 | **PASS** | **PASS** | 触发 `Cmd+F`、`查找输入框` `setValue`、按 `Escape` 后 `查找替换浮层` 消失 |
| 设置面板（唯一标题/1px字号/液态玻璃） | **PASS** | **PASS** | 仅顶部唯一 `"设置"` 标题；点击 `增大字号` 由 `16 -> 17`；切换 `液态玻璃侧栏开关` `True -> False`；按 `Escape` 关闭 `偏好面板` |
| 进程与配置清理 | **PASS** | **PASS** | `stderr` 日志为空，已清理所有临时进程、socket 与临时目录 |

### 4.2 解锁态复测与 5 张 Retina 实窗截图（本次补齐）

- **屏幕状态证据**（拍摄前复查，桌面已解锁）：
  - `ioreg -n Root -d1 -a` → `IOConsoleLocked: False`
  - `CGSSessionCopyCurrentDictionary()` → `kCGSSessionOnConsoleKey: True`、`kCGSessionLoginDoneKey: True`，且 `CGSSessionScreenIsLocked` 键**不存在**（该键仅在锁屏时出现，等价于 `False`）
- **被测产物**：`CGO_ENABLED=0 go build -tags e2e -o /tmp/inkpoint-e2e ./cmd/inkpoint`（HEAD `75079d63`）
- **产物 SHA256**：`b541e59efd74e9c1bf8abc465908806be7bc14b6c7e8ce357fdc571551eae55b`（22,955,650 bytes）
- **窗口与焦点**：`windows` → `id=1`、`title="verify-doc.md — Inkpoint"`、`kind=content`、`focused=True`、`visible=True`、`bounds=contentBounds={166, 81, 1180, 760}`（解锁后焦点恢复正常）
- **隔离环境**：`mktemp -d` 生成的 `INKPOINT_CONFIG_DIR` 与工作区目录各一，`MYGO_AUTOMATION=/tmp/inkpoint-capture.sock`；测试文档含 H1/H2、中文段落 `**“简单”**`、`==高亮==`、引用、`> [!NOTE]`、任务列表、Go 围栏代码块、表格与分割线。
- **截图目录（不入 git）**：`/Users/ikun/Library/Application Support/orca/agy-sessions/bca325ae4838a362593177f25189f335/brain/b21d0406-4c10-42d4-a076-17167201d612/scratch/wave3-screenshots/`
- **截图方法**：UI 状态全程由 `mygo-automation` 驱动（`press` / `key` / `fill` / `wheel` / `wait`），像素由 `screencapture -x -R166,81,1180,760` 取窗口区域的屏幕合成结果（2360×1520，2.0× Retina）。**未采用插件 `capture` 直接出图**，原因见下方 4.2.2：原生 `glass.Glass{Native: true}` 的背景合成分量不在窗口自身 backing store 中，`capture` 会把侧栏渲染成纯黑区块（但仍作为交叉校验执行，数值一并记录）。

#### 4.2.1 截图清单与非黑帧像素校验

> 校验方法：Python `zlib` + `struct` 手写 PNG 解码（8-bit RGBA，无隔行），按 60×60 均匀网格采样（3,721 个采样点）统计亮度 `0.2126R + 0.7152G + 0.0722B` 的均值/最小/最大/方差与唯一颜色数；判定红线为「均值 < 2 且方差 ≈ 0」。

| # | 文件名 | 分辨率 | 字节数 | SHA256（前 8 位） | 亮度均值 | 亮度最小/最大 | 亮度方差 | 唯一颜色数 | 非黑帧判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `01-main-light-glass.png` | 2360×1520 | 349,454 (0.33 MB) | `cc98081b` | **241.40** | 3.94 / 255.00 | 978.94 | 87 | **PASS** |
| 2 | `02-outline-source.png` | 2360×1520 | 385,398 (0.37 MB) | `a5305f18` | **242.11** | 3.94 / 255.00 | 928.30 | 101 | **PASS** |
| 3 | `03-settings.png` | 2360×1520 | 465,150 (0.44 MB) | `0fe218bc` | **191.52** | 3.94 / 255.00 | 2,456.78 | 165 | **PASS** |
| 4 | `04-dark-or-noglass.png` | 2360×1520 | 331,173 (0.32 MB) | `4f8c5d98` | **40.78** | 3.86 / 230.39 | 1,015.61 | 104 | **PASS**（深色工况，非黑帧：最大值 230.39、104 种颜色） |
| 5 | `05-noglass-fallback.png` | 2360×1520 | 324,120 (0.31 MB) | `e6d141ce` | **34.09** | 3.86 / 230.39 | 835.03 | 81 | **PASS**（深色无玻璃工况，非黑帧：最大值 230.39、81 种颜色） |

各图状态与验收点：

1. `01-main-light-glass.png`：浅色主题 + 文件树侧栏 + 原生液态玻璃 `Native: true` + WYSIWYG 渲染（行内加粗/中文引号/`==高亮==`/引用/GitHub `[!NOTE]` Alert/任务列表/Go 代码块）+ 顶栏 `verify-doc.md` 与 `版本更新` 同屏可见（含原生红黄绿交通灯）。
2. `02-outline-source.png`：点击单图标 `切换侧栏模式` 切至「大纲」侧栏（`大纲项 Inkpoint 实机验收文档`、`大纲项 第二小节：大纲跳转验证`）+ `Cmd+/` 切至源码模式（行号 + 源码逐字节）+ 查找栏打开并注入关键词 `大纲跳转`，状态显示 `1/1`。
3. `03-settings.png`：关闭查找栏、切回 WYSIWYG 后打开设置面板；顶部**唯一** `"设置"` 标题、`−` / `16` / `+` 1px 共享字号步进、`液态玻璃侧栏` 开关（开启态）、`AI` 预留分组与 `MCP 本地连接` 预留分组同屏。
4. `04-dark-or-noglass.png`：深色主题 + 原生液态玻璃开启（侧栏为桌面透视磨砂面，采样 RGB≈(63,63,58)）。
5. `05-noglass-fallback.png`：深色主题 + 关闭液态玻璃开关（纯色回退，侧栏采样 RGB≈(28,30,33)），与第 4 张构成材质对比。

#### 4.2.2 `capture` 与屏幕合成截图的交叉校验（原生玻璃取证说明）

同一状态下对同一窗口分别取 `mygo-automation screenshot`（插件 `capture`，仅窗口 backing store）与 `screencapture -R`（屏幕合成），亮度均值对比如下：

| 状态 | 插件 `capture` 亮度均值 | 屏幕合成亮度均值 | 差异说明 |
| --- | --- | --- | --- |
| 01 浅色 + 玻璃开 | 191.64 | 241.40 | 侧栏玻璃层在窗口截图中为纯黑 (0,0,0) |
| 02 大纲 + 源码 + 玻璃开 | 192.36 | 242.11 | 同上 |
| 03 设置面板 + 玻璃开 | 158.87 | 191.52 | 同上 |
| 04 深色 + 玻璃开 | 27.79 | 40.78 | 同上 |
| 05 深色 + 玻璃关（纯色回退） | 33.26 | 34.09 | **两者一致**，证明差异来自原生玻璃的背景合成分量，而非渲染缺失 |

- 结论：`capture` 对原生玻璃窗口会丢失窗口背后的桌面合成分量（表现为侧栏纯黑），因此交付截图采用屏幕合成；`05` 的回退态两者数值一致，可反证侧栏本身渲染正常。
- 该限制不影响在屏观感：解锁态下浅色玻璃采样 RGB≈(254,254,254)、深色玻璃采样 RGB≈(63,63,58)、浅色纯色回退≈(245,241,234)、深色纯色回退≈(28,30,33)，均可用肉眼区分。
- 与既有 E2E 脚本一致：仍以全新 `mktemp -d` 配置/工作区隔离、串行拉起与销毁进程、socket 用后即删；清理后 `pgrep -f inkpoint` 无残留。

---

## 五、CPU% 与 RSS 内存采样（MyGo `#2950` 观测）

> [!IMPORTANT]
> **采样状态**：本节主表为**解锁态实测**（`IOConsoleLocked: False`、`CGSSessionScreenIsLocked` 键缺失、`kCGSSessionOnConsoleKey: True`），解锁桌面透视下 Metal 合成器正常运行；锁屏态基线保留在 5.2 节作对比。

### 5.1 解锁态实测量（深色主题，干净重启后各工况独立取值）

采样方法：以 `ps -o %cpu=,rss= -p <pid>` 每 1 秒采样 5 次（5 秒窗口）；打字载荷由自动化协议 `input` 以每 100ms 一次 `text` 事件注入（5.5s 共 55 次）。

| 工况（5s × 1Hz 采样） | CPU% 序列 | CPU 均值 | CPU 峰值 | RSS 均值 | RSS 峰值 |
| --- | --- | --- | --- | --- | --- |
| 空转（液态玻璃 `Native: true` 开启） | `0.0, 0.0, 0.0, 0.0, 0.0` | **0.00%** | **0.00%** | **128.33 MB** | **128.33 MB** |
| 空转（液态玻璃关闭，纯色回退） | `0.1, 0.0, 0.0, 0.0, 0.0` | **0.02%** | **0.10%** | **126.20 MB** | **126.28 MB** |
| 持续打字（每 100ms 注入 1 字符，5s） | `3.0, 15.8, 16.2, 15.9, 13.3` | **12.84%** | **16.20%** | **131.32 MB** | **131.94 MB** |

- 两条空转工况均在同一主题、同一干净重启状态下取样，可直接对比：原生玻璃相对纯色回退仅 **+2.13 MB RSS**（128.33 vs 126.20 MB），空转 CPU 均在 `ps` 分辨率噪声内（≤0.1%）。
- 打字工况首帧含首次输入预热（3.0%），稳定段为 13–16%，相对锁屏基线（13.70% 均值）无劣化。

### 5.2 锁屏态基线（保留对比）

| 工况（5s × 1Hz 采样） | CPU% 序列 | CPU 均值 | CPU 峰值 | RSS 均值 (MB) | RSS 峰值 (MB) |
| --- | --- | --- | --- | --- | --- |
| 空转（液态玻璃 `Native: true` 开启） | `0.0, 0.0, 0.0, 0.1, 0.1` | **0.04%** | **0.10%** | **115.86 MB** | **116.02 MB** |
| 空转（液态玻璃关闭，纯色降级） | `0.1, 0.0, 0.0, 0.0, 0.0` | **0.02%** | **0.10%** | **123.18 MB** | **123.20 MB** |
| 持续打字（每 100ms 注入文本，5s） | `13.2, 14.0, 13.8, 14.8, 12.7` | **13.70%** | **14.80%** | **125.16 MB** | **125.59 MB** |

- 锁屏基线 RSS 绝对值偏高/偏低取决于当时打开过的浮层与已加载视图数量（本次解锁态为干净重启后取样，两组空转仅差主题与材质），故对比以「同状态口径」为准：**玻璃开关对空转 CPU 无可测影响，对 RSS 影响约 2 MB 量级**。

---

## 六、macOS `.app` 与 `.dmg` 打包产物（PoC 未公证构建）

- **打包方式说明**：尝试 `go run github.com/egoist/mygo/cmd/mygo@v1.0.0-beta.6 build` 时因模块缓存未离线预置 `go.digitalxero.dev/rpm`（且无网络权限）回退采用等价零 CGO 离线打包流程：`CGO_ENABLED=0 go build -ldflags="-s -w -X main.version=0.1.0-poc"` + `Info.plist`（含 `.md`/`.markdown`/`.mdown`/`.mkd` `CFBundleDocumentTypes`）+ `sips` 生成 `AppIcon.icns` + `codesign --force --deep --sign -` ad-hoc 签名 + `hdiutil create -format UDZO`。
- **签名与公证状态**：仅做本地 **ad-hoc 签名（未公证）**；按证据作废规则，任何生产源码改动后须重新构建并失效以下 SHA256 记录。

| 产物路径 | 体积 | SHA256 (`shasum -a 256`) |
| --- | --- | --- |
| `dist/Inkpoint.app`（整包） | 15 MB | — |
| `dist/Inkpoint.app/Contents/MacOS/Inkpoint` | 15,619,344 bytes (15 MB) | `835ae06aeb2544ff0586d0f7b9c68dfccda39e90d168447552f387d883c174d4` |
| `dist/Inkpoint-0.1.0-poc-darwin-arm64.dmg` | 7,304,565 bytes (7.0 MB) | `8f8099e1de9043f817807ca5c9b703942e99b222b06f57e4e0d06616f5da825d` |

---

## 七、Gate 1 退出门槛评估与已知限制

### 7.1 Gate 1 核心退出门槛对照

1. **正确性与边界（单测 / 竞态 / Fuzz / Import 守卫）**：**已达成**
   - `CGO_ENABLED=0` 全仓 333 个单测 100% 通过，`go test -race ./...` 0 数据竞争，3 个 Fuzz 目标共跑超 105 万次 0 崩溃，`TestZeroUIPackageImportBoundaries` 0 违规。
2. **2,000+ 块混合结构延迟门槛（`p95 ≤ 16 ms`，目标 `≤ 8.3 ms`）**：**已达成**
   - 2,022 块混合结构全矩阵（大纲关/开 × 头/中/尾 × 打字/退格/回车/方向键）最差 `p95 = 1.364 ms`，远优于 16 ms 阻断线与 8.3 ms 120Hz 目标。
3. **M1b 实机自动化、截图、功耗与打包**：**已补齐（仅剩 B 类人工清单待属主确认）**
   - 空白隔离双跑非截图自动化断言 **已全绿通过**，`.app`/`.dmg` **已成功产出**；
   - 解锁态（`IOConsoleLocked: False`、`CGSSessionScreenIsLocked` 键缺失）**5 张 Retina 实窗截图已补齐**（2360×1520 / 2.0×，全部通过非黑帧像素校验），**解锁态 CPU% / RSS 采样已补齐**（第 5.1 节）；
   - 剩余门槛仅为下方 B 类**人工**验收清单（IME 候选窗、真实剪贴板、外部修改冲突、2,000+ 块主观手感等），须由属主在解锁桌面实机确认后方可给出 Gate 1 Go/No-Go 放行签字。

### 7.2 已知限制

- **`OnDataDragOver` 拖放悬停路径分类限制**（见 [internal/app/drop.go](../../internal/app/drop.go)）：`mygo@v1.0.0-beta.6` 的 `OnDataDragOver` 仅提供 `transfer.Offer`（格式列表如 `FileList`/`URIList`），在松手 `OnDataDrop` 前无法读取具体文件路径；因此真实 OS 拖入悬停时横幅显示通用引导提示 `"松开以打开 Markdown 文档或插入图片"`，松手瞬间再由 `workspace.ClassifyDrop` 精确分流。
- **原生液态玻璃的窗口级截图取证限制**：`mygo` 插件 `capture`（窗口 backing store）不含窗口背后的桌面合成分量，原生 `glass.Glass{Native: true}` 区域会呈现为纯黑区块（本报告 4.2.2 已量化：玻璃开均值 191.64/27.79 vs 屏幕合成 241.40/40.78；玻璃关两者一致 33.26 / 34.09）。解锁态截图因此改用 `screencapture -R` 取屏幕合成，UI 状态仍由 `mygo-automation` 全程驱动。
- **切换 `液态玻璃侧栏` 开关为「关」时侧栏材质不即时移除（需重启生效）**：解锁态实机复现——在设置面板把 `液态玻璃侧栏开关` 由 `True` 切到 `False`（`settings.json` 已落盘 `liquidGlassEnabled: false`、开关可访问状态已变为未选中），但同帧屏幕合成中侧栏像素与切换前**完全一致**（深色工况 `RGB(63,63,58)`），仅在重启应用后侧栏才变为纯色回退 `RGB(28,30,33)`；反方向「关→开」则即时生效。该现象属 MyGo 侧 `MaterialFunc` 由非 nil 变为 nil 后未重建材质层的行为，本轮按纪律**未改动生产代码**，作为 Gate 1 B 类观感确认项交由属主判定是否需要在 M2 之前修复或上报 `mygo@v1.0.0-beta.6`。

---

## 八、B 类人工验收清单（待属主实机确认）

请属主在已解锁桌面执行以下人工核验（**截图与解锁态 CPU/RSS 采样已完成，见第 4.2 / 5.1 节**，本节仅剩需人判断与主观觀感的核验项）：

- [ ] **系统简体中文拼音 IME 候选窗与滚动跟随**：打开 `dist/Inkpoint.app` 载入长文，用系统拼音在普通段落、粗体边界（`**世界**|`）及滚屏后（`ScrollY > 0`）组词，确认候选窗紧贴光标且选词上屏无偏移错位。
- [ ] **空引用行连续组词**：在 `> ` 空引用行连续输入多轮拼音候选词并中途取消/上屏，确认前缀不吞字且仅在 `UnmarkText` 提交后进入单步撤销栈与脏状态。
- [ ] **真实系统剪贴板图片与 HTML 复制**：在编辑器中粘贴真实剪贴板图片、执行 `复制为 HTML`（`Cmd+Shift+C`）后粘贴到外部富文本应用验证格式正确。
- [ ] **缺失 `images/` 目录确认**：向尚未建立 `images/` 子目录的已保存文档拖入外部图片，确认弹窗提示后点「取消」无目录创建且文档零改动，点「创建并插入」后正确拷贝并生成相对 Markdown 图片语法。
- [ ] **脏文档外部修改三选一（含原文件 MD5 校验）**：编辑已保存文件（保持未保存脏状态），外部进程修改磁盘原文件；确认弹出非破坏性冲突横幅；测试「另存为」与「重新加载」分支时用 `md5` 校验磁盘原文件未被静默覆盖。
- [ ] **2,000+ 块大文档主观手感**：打开 2,000+ 块混合文档在头部/中部/尾部连续快速中文打字、回车、退格与触控板快速滚动，确认无掉帧卡顿。
- [ ] **不可读文件错误提示**：尝试打开无读取权限（`chmod 000`）或已损坏权限的 `.md` 文件，确认顶部弹出友好错误横幅且不崩溃、不丢弃其他标签。
- [ ] **浅/深色与「降低透明度」下的原生液态玻璃观感**：分别在浅色、深色模式以及 macOS「辅助功能 → 减少透明度」开启时观察左侧栏 `glass.Glass{Native: true}` 与关闭液态玻璃开关后的纯色回退效果。**截图与 5s CPU/RSS 采样已由本次解锁态复测补齐**（第 4.2 / 5.1 节），本项仅需属主对观感做主观确认；同时请复看「已知限制」中**切换开关为关时不即时生效（需重启）**一条，确认是否需要在 M2 前修复。
