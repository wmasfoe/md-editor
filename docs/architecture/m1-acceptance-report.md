# Inkpoint MyGo Native UI — M1 集成与整体验收报告

> **分支**：`feature/mygo-native-ui-poc`（基线 `main` SHA：`39c0caa1` / `v0.28.1`）  
> **环境**：`go version go1.27.4 darwin/arm64`｜`macOS 27.0 (BuildVersion: 26A428)`｜`github.com/egoist/mygo@v1.0.0-beta.6`｜生产构建 `CGO_ENABLED=0`  
> **报告日期**：2026-12-09｜**解锁态补拍**：2026-12-09（桌面已解锁，`IOConsoleLocked: False`，详见 4.2 / 6.1 节）｜**缺陷修复 / 重打包 / 重新补拍**：2026-12-09（HEAD `4714d728`，详见第 5 节）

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
| 9 | `95cea84e` | 解锁态补拍 | 解锁态 Retina 实窗截图 5 张与解锁态 CPU% / RSS 采样补入本报告（无生产代码改动） |
| 10 | `4714d728` | `fix(mygo)` | 4 项视觉/材质缺陷修复（原生玻璃热切换、孤立 `•`、设置面板裁切、交通灯/H1/`☑`/Alert 细节）+ 6 条回归单测 |
| 11 | *(本提交)* | `docs(mygo)` | 本报告刷新：缺陷修复实证、重打包 SHA-256 与新 5 张截图指标 |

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

总计 **339 个测试事件通过（`pass=339, fail=0, skip=0`）**（本轮修复新增 6 条：`Test14_SidebarLiquidGlassHotToggleWithoutRestart`、`Test15_SettingsBodyOpensAtItsTop`、`TestBlankLineBetweenAlertAndTaskListHasNoListIndent`、`TestBlankLinesInsideAListKeepTheListIndent`、`TestHasListMarkerOnlyRealListLines`、`TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList`）：

| 包路径 | 状态 | 耗时 | 核心覆盖范围 |
| --- | --- | --- | --- |
| `github.com/wmasfoe/md-editor/cmd/inkpoint` | PASS (3) | 0.591s | `theme_bridge`、`editorPaneAdapter`、CLI/环境变量隔离、无头全链路集成（含 0 冗余 shaping、symlink 图片拦截） |
| `github.com/wmasfoe/md-editor/cmd/spike-ime` | `[no test files]` | — | Gate 0 人工真机 IME 烟测程序 |
| `github.com/wmasfoe/md-editor/internal` | PASS (1) | 0.138s | `TestZeroUIPackageImportBoundaries` 包边界守卫 |
| `github.com/wmasfoe/md-editor/internal/app` | PASS (15) | 0.783s | 顶栏标题/更新共存、侧栏模式与缩进线、玻璃材质热切换（帧像素 alpha 0↔255）、设置面板打开即正文归零、按 `TabID` 关闭脏标签、乐观锁冲突、草稿/会话分离、查找替换、Escape 栈、设置面板、菜单规则、拖放分类、`OpenFileQueue`、自动保存、链接安全跳转 |
| `github.com/wmasfoe/md-editor/internal/doc` | PASS (47) | 0.147s | Per-line EOL 逐字节保真、单源撤销栈、IME 合成边界与超时/失焦提交、双模式 `ReconcileSourceText`、`Search` |
| `github.com/wmasfoe/md-editor/internal/editorview` | PASS (18) | 2.146s | 虚拟化画布、2k 混合延迟矩阵、明暗切换 0 冗余 shaping、CJK 边界、Cmd+Click vs 普通点击、IME 合成、`Cmd+/` 共享撤销、即时格式、选区手势、`goalX`、HTML 转义复制 |
| `github.com/wmasfoe/md-editor/internal/gate0` | PASS (12) | 30.645s | Gate 0 4 项 Spike 基准与契约测试 |
| `github.com/wmasfoe/md-editor/internal/geometry` | PASS (39) | 0.143s | `Fenwick`、`DocUTF16Index`、`Viewport`、`GoalX` |
| `github.com/wmasfoe/md-editor/internal/settings` | PASS (27) | 0.191s | 设置原子读写、归一化、`StepFontSize` 1px 步进、AI/MCP opt-in 默认隔离 |
| `github.com/wmasfoe/md-editor/internal/storage` | PASS (94) | 0.451s | `WriteAtomic` 乐观锁、`DetectExternalChange`、`DraftStore`/`SessionStore`、`SafeResolveRelative` 防 symlink 逃逸 |
| `github.com/wmasfoe/md-editor/internal/syntax` | PASS (6) | 0.109s | 增量语法树包装、非 inline 块 `fnv1a64`、高亮、标题锚点解析、大纲提取 |
| `github.com/wmasfoe/md-editor/internal/theme` | PASS (16) | 0.204s | Light/Dark 调色板、对比度、GitHub 5 类 Alert、语法 Token 映射、`glass.Glass{Native: true}` 接口契约 |
| `github.com/wmasfoe/md-editor/internal/typeset` | PASS (21) | 0.155s | `InlineProjection`、`OffsetMap` 单调完备性、300 步随机增量≡全量 property test |
| `github.com/wmasfoe/md-editor/internal/workspace` | PASS (40) | 0.286s | `TabManager`、`Tree` 缩进线与 CRUD、拖放分类器、`OverlayStack`、`OpenFileQueue` |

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
- **Fixture 指纹**：`commit=4714d728`、`blocks=2022`、`bytes=62869`、`fnv1a64=0x35e6d43dffe1f0eb`（同一 fixture，本轮按修复后的 HEAD 重跑）（每 50 块混排 Frontmatter、H1/H2/Setext 标题、段落、CJK 粗斜体/高亮/转义/HTML 实体、链接、无序/有序/任务列表、嵌套引用、Go 围栏代码块、分割线、HTML 块、数学块与多空行；每单元 5 次预热 + 40 次采样）
- **参考门限**：Gate 1 阻断线 **`p95 ≤ 16.0 ms`**｜120Hz 追踪目标 **`p95 ≤ 8.3 ms`**｜`beta`（Rust GPUI）基线 **~67.6 ms**

| 大纲侧栏 | 位置 | 操作 | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | 结论（vs 16ms / 8.3ms） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `off` | `head` | `type` | 0.780 | **1.235** | 1.238 | 1.267 | **PASS** |
| `off` | `head` | `backspace` | 0.826 | **1.200** | 1.216 | 1.273 | **PASS** |
| `off` | `head` | `enter` | 0.791 | **1.237** | 1.278 | 1.343 | **PASS** |
| `off` | `head` | `arrow_down` | 0.000 | **0.000** | 0.000 | 0.000 | **PASS** |
| `off` | `middle` | `type` | 0.749 | **1.104** | 1.137 | 1.282 | **PASS** |
| `off` | `middle` | `backspace` | 0.799 | **1.155** | 1.200 | 1.267 | **PASS** |
| `off` | `middle` | `enter` | 0.795 | **1.203** | 1.208 | 1.229 | **PASS** |
| `off` | `middle` | `arrow_down` | 0.000 | **0.000** | 0.000 | 0.000 | **PASS** |
| `off` | `tail` | `type` | 0.675 | **1.097** | 1.103 | 1.190 | **PASS** |
| `off` | `tail` | `backspace` | 0.688 | **1.041** | 1.133 | 1.241 | **PASS** |
| `off` | `tail` | `enter` | 0.679 | **1.005** | 1.050 | 1.059 | **PASS** |
| `off` | `tail` | `arrow_down` | 0.000 | **0.000** | 0.000 | 0.000 | **PASS** |
| `on` | `head` | `type` | 1.172 | **1.469** | 1.534 | 1.614 | **PASS** |
| `on` | `head` | `backspace` | 0.961 | **1.409** | 1.542 | 1.589 | **PASS** |
| `on` | `head` | `enter` | 1.062 | **1.459** | 1.473 | 1.701 | **PASS** |
| `on` | `head` | `arrow_down` | 0.145 | **0.164** | 0.378 | 0.410 | **PASS** |
| `on` | `middle` | `type` | 0.923 | **1.345** | 1.410 | 1.437 | **PASS** |
| `on` | `middle` | `backspace` | 0.981 | **1.293** | 1.318 | 1.440 | **PASS** |
| `on` | `middle` | `enter` | 0.907 | **1.271** | 1.274 | 1.453 | **PASS** |
| `on` | `middle` | `arrow_down` | 0.136 | **0.155** | 0.375 | 0.458 | **PASS** |
| `on` | `tail` | `type` | 0.809 | **1.146** | 1.152 | 1.193 | **PASS** |
| `on` | `tail` | `backspace` | 0.862 | **1.379** | 1.380 | 1.389 | **PASS** |
| `on` | `tail` | `enter` | 0.846 | **1.312** | 1.360 | 1.365 | **PASS** |
| `on` | `tail` | `arrow_down` | 0.152 | **0.187** | 0.342 | 0.395 | **PASS** |

- **结论**：`outline=off` 最差 `p95 = 1.237 ms`（`outline=on` 最差 `p95 = 1.469 ms`，位于 `head` 的 `type`），相对 `beta` 基线（~67.6 ms）降低约 **46×**，不仅远低于 16.0 ms Gate 1 阻断线，也满足 **8.3 ms（120Hz）** 目标。本轮 4 项修复（`PaddingTop`、Alert 衔接、折线勾选、侧栏材质切换）未使最差 `p95` 越过 1.5 ms（同日重跑波动约 ±0.2 ms，均远低于门槛）。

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

### 4.2 解锁态复测与 5 张 Retina 实窗截图（本轮按 `4714d728` 重新补拍，覆盖上一轮同名 5 张）

- **屏幕状态证据**（拍摄前复查，桌面已解锁）：
  - `ioreg -n Root -d1 -a` → `IOConsoleLocked: False`
  - `CGSSessionCopyCurrentDictionary()` → `kCGSSessionOnConsoleKey: True`、`kCGSessionLoginDoneKey: True`，且 `CGSSessionScreenIsLocked` 键**不存在**（该键仅在锁屏时出现，等价于 `False`）
- **被测产物**：`CGO_ENABLED=0 go build -tags e2e -o /tmp/inkpoint-e2e ./cmd/inkpoint`（HEAD `4714d728`）
- **产物 SHA256**：`26e8dc3568167adcc956c2fe374ff094ab846fcfdbc0dbcc2673ca4857d57354`（22,973,906 bytes）
- **窗口与焦点**：`windows` → `id=1`、`title="verify-doc.md — Inkpoint"`、`kind=content`、`focused=True`、`visible=True`、`bounds=contentBounds={166, 81, 1180, 760}`（解锁后焦点恢复正常）
- **隔离环境**：`mktemp -d` 生成的 `INKPOINT_CONFIG_DIR` 与工作区目录各一（本轮 `/tmp/inkpoint-ws3.nNLoMj` + `/tmp/inkpoint-cfg3.QfCt4j`，用后即删），`MYGO_AUTOMATION=/tmp/inkpoint-shot.sock`；测试文档 `verify-doc.md`（742 bytes，`sha256 3a5dafe5…`）含 H1/H2、中文段落 `**“简单”**`、`==高亮==`、引用、`> [!NOTE]`、任务列表、Go 围栏代码块、表格与分割线。
- **截图目录（不入 git）**：`/Users/ikun/Library/Application Support/orca/agy-sessions/bca325ae4838a362593177f25189f335/brain/b21d0406-4c10-42d4-a076-17167201d612/scratch/wave3-screenshots/`
- **截图方法**：UI 状态全程由 `mygo-automation` 驱动（`press` / `key` / `fill`），像素由 `screencapture -x -R166,81,1180,760` 取窗口区域的屏幕合成结果（2360×1520，2.0× Retina）。**每次取图前先把被测进程 `System Events` 置前**（避免 `screencapture -R` 取到叠在其上的其它窗口或整帧失败 `could not create image from rect`；本轮失败帧一律重取，绝不留黑帧/错帧）。**未采用插件 `capture` 直接出图**，原因见下方 4.2.2：原生 `glass.Glass{Native: true}` 的背景合成分量不在窗口自身 backing store 中，`capture` 会把侧栏渲染成纯黑区块（仍作为交叉校验执行，数值见 4.2.2）。

#### 4.2.1 截图清单与非黑帧像素校验

> 校验方法：Python `zlib` + `struct` 手写 PNG 解码（8-bit RGBA，无隔行），按 60×60 均匀网格采样（3,721 个采样点）统计亮度 `0.2126R + 0.7152G + 0.0722B` 的均值/最小/最大/方差与唯一颜色数；判定红线为「均值 < 2 且方差 ≈ 0」。

| # | 文件名 | 分辨率 | 字节数 | SHA256（前 8 位） | 亮度均值 | 亮度最小/最大 | 亮度方差 | 唯一颜色数 | 非黑帧判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `01-main-light-glass.png` | 2360×1520 | 338,723 (0.32 MB) | `fc6e6616` | **241.89** | 23.79 / 255.00 | 909.62 | 69 | **PASS** |
| 2 | `02-outline-source.png` | 2360×1520 | 394,715 (0.38 MB) | `19e02ca7` | **244.02** | 18.79 / 255.00 | 632.68 | 65 | **PASS** |
| 3 | `03-settings.png` | 2360×1520 | 434,795 (0.41 MB) | `aeeaa796` | **191.52** | 14.72 / 255.00 | 2,392.33 | 139 | **PASS** |
| 4 | `04-dark-or-noglass.png` | 2360×1520 | 320,675 (0.31 MB) | `435a77d0` | **39.15** | 24.79 / 237.55 | 914.22 | 73 | **PASS**（深色工况，非黑帧：最大值 237.55、73 种颜色） |
| 5 | `05-noglass-fallback.png` | 2360×1520 | 312,965 (0.30 MB) | `c5153836` | **32.88** | 24.79 / 237.55 | 772.11 | 58 | **PASS**（深色无玻璃工况，非黑帧：最大值 237.55、58 种颜色） |

各图状态与验收点：

1. `01-main-light-glass.png`：浅色主题（在设置面板显式选「浅色」）+ 文件树侧栏 + 原生液态玻璃 `Native: true` + WYSIWYG 渲染（行内加粗/中文引号/`==高亮==`/引用/GitHub `[!NOTE]` Alert/任务列表/Go 代码块）+ 顶栏 `verify-doc.md` 与 `版本更新` 同屏可见（含原生红黄绿交通灯）。**本轮验收点**：`scrollY == 0`（H1 墨迹上沿 device `237..289`，标签条底边 68 DIP → 干净留白 28 DIP）、交通灯间距 86 DIP（`切换侧栏` bounds `x=86`）、`Note` Alert 无缝（竖条 device 列 `528..532` 连续贯通）、空行**无孤立 `•`**（该处零墨迹）、`☑` 为单条折线 ✓。
2. `02-outline-source.png`：点击单图标 `切换侧栏模式` 切至「大纲」侧栏（`大纲项 Inkpoint 实机验收文档`、`大纲项 第二小节：大纲跳转验证`）+ `Cmd+/` 切至源码模式（行号 + 源码逐字节）+ 查找栏打开并注入关键词 `大纲跳转`，状态栏显示 `1 of 1` 且命中处高亮。
3. `03-settings.png`：关闭查找栏、切回 WYSIWYG 后打开设置面板；顶部**唯一** `"设置"` 标题、**首组标题 `外观与排版` 完整零裁切**（墨迹 device `294..322`、上方 20 DIP 内边距完整）、`−` / `16` / `+` 1px 共享字号步进、`液态玻璃侧栏` 开关（开启态）、`AI` 分组占位提示已是 `http://127.0.0.1:8080` / `qwen3-0.6b`，`MCP 本地连接` 分组同屏。
4. `04-dark-or-noglass.png`：深色主题 + 原生液态玻璃开启（侧栏为桌面透视磨砂面，侧栏采样 RGB = `(63,63,58)`）。
5. `05-noglass-fallback.png`：**同一个进程内不重启**——在设置面板把「液态玻璃侧栏」开关从开→关、立即 `完成` 并立即截屏（纯色回退，侧栏采样 RGB = `(28,30,33)`）；随后再切回开，同进程立即恢复为 `(63,63,58)`（实证见第 5.1 节）。

#### 4.2.2 `capture` 与屏幕合成截图的交叉校验（原生玻璃取证说明）

同一状态下对同一窗口分别取 `mygo-automation screenshot`（插件 `capture`，仅窗口 backing store）与 `screencapture -R`（屏幕合成），亮度均值对比如下：

| 状态（同一构建 `4714d728` 的交叉复测） | 插件 `capture` 亮度均值 | 屏幕合成亮度均值 | 侧栏采样 RGB（capture / 屏幕） | 差异说明 |
| --- | --- | --- | --- | --- |
| 浅色 + 玻璃开 | 196.56 | 242.80 | `(0,0,0)` / `(254,254,254)` | 侧栏玻璃层在窗口截图中为纯黑 |
| 深色 + 玻璃开 | 26.98 | 38.56 | `(0,0,0)` / `(62,63,58)` | 同上 |
| 深色 + 玻璃关（纯色回退） | 32.22 | 32.46 | `(27,30,33)` / `(28,30,33)` | **两者一致**，证明差异来自原生玻璃的背景合成分量，而非渲染缺失 |

> 上一轮（HEAD `75079d63`）同名交叉校验数值为：浅色玻璃开 191.64 / 241.40、深色玻璃开 27.79 / 40.78、深色玻璃关 33.26 / 34.09；本轮为 `4714d728` 重新取样的等价结论。

- 结论：`capture` 对原生玻璃窗口会丢失窗口背后的桌面合成分量（表现为侧栏纯黑），因此交付截图采用屏幕合成；`05` 的回退态两者数值一致，可反证侧栏本身渲染正常。
- 该限制不影响在屏观感：解锁态下浅色玻璃采样 RGB = (254,254,254)、深色玻璃 = (63,63,58)、浅色纯色回退 = (244,241,235)、深色纯色回退 = (28,30,33)，四态肉眼可区分。
- 与既有 E2E 脚本一致：仍以全新 `mktemp -d` 配置/工作区隔离、串行拉起与销毁进程、socket 用后即删；清理后 `pgrep -f inkpoint` 无残留。

---

## 五、M1 视觉与材质 4 项缺陷修复实证（HEAD `4714d728`）

> **纪律**：本轮为纯本地打磨——未 `git push`、未开 PR、未改动 `main`（Tauri）或 `beta`（Rust GPUI）、未触碰 `/Users/ikun/Documents/md/111/`；截图、`.app` / `.dmg` 未入库（`dist/` 在 `.gitignore`）。

### 5.1 液态玻璃开关「开 → 关」即时卸载（无需重启）

- **根因（MyGo 侧）**：`mygo@v1.0.0-beta.6` 的 `ui/nativeglass.go:55-60` 中 `Element.NativeGlass` 把 `x.draw` 设为 `OpHole`，并且**只在节点销毁回调 `x.gone`** 里移除 `NSGlassEffectView`；而 `MaterialFunc` 返回 `nil`（`ui/material.go:180`）只清 `x.material`，既不清 `x.draw` 也不触发 `x.gone`。因此侧栏在切到「关」后仍留有玻璃孔洞，只有重启应用才回退。
- **改法**：`internal/app/sidebar.go` 抽出 `renderSidebarContents()`，用 `ui.Show(a.liquidGlassSig, glassSidebarCol, solidSidebarCol)` 在两个**独立** `ui.Column()` 之间切换——`true` 分支 `.Material(glass.Glass{Native: true})` + 透明底；`false` 分支不设 `Material`、带 `s.Background(th.SidebarBg)`。切换即销毁旧 `nodeID` → 同帧触发 `x.gone()`，`NSGlassEffectView` 与 `OpHole` 一并移除；反向亦即时挂载。
- **实机像素实证（同一个进程 PID 5297、连续运行 1:18、全程未重启，屏幕合成采样，3 个位置）**：

| 状态（同一进程内顺序操作） | 侧栏采样 RGB | 结论 |
| --- | --- | --- |
| 深色 + 液态玻璃开（交付截图 `04`） | `(63,63,58)` / `(63,63,58)` / `(63,63,58)` | 原生磨砂透视 |
| 设置面板把「液态玻璃侧栏」切到关 → 立即 `完成` → 立即截屏（交付截图 `05`） | `(28,30,33)` / `(28,30,33)` / `(28,30,33)` | **同进程即时变纯色 `SidebarFallback`，无需重启** |
| 再切回开 → 立即截屏（未入交付清单，仅作反向实证） | `(63,63,58)` / `(63,63,58)` / `(63,63,58)` | 反向即时恢复玻璃 |

- 浅色工况同样即时：玻璃开 `(254,254,254)` → 切关后 `(244,241,235)`（`SidebarBg` 纯色回退）。
- **单测**：`Test14_SidebarLiquidGlassHotToggleWithoutRestart`（`internal/app/app_test.go`）直接读帧像素状态：玻璃开时侧栏像素 alpha = 0（孔洞），切关后 alpha = 255 且侧栏内容（`文件树` / `alpha.md`）不丢，再切回 alpha = 0。

### 5.2 任务列表上方空行多出孤立圆点 `•`

- **根因**：`internal/typeset/projector.go` 的 `walkChildren` 在 `case parser.List` 中**先** `nextCS.listIndent++` 再 `walkChildren`，其第一个 `case parser.Item` 的 `emitGaps(itemLineStart, cs, …)` 用的是已递增的 `cs`；于是 `> [!NOTE]` 区块与随后任务列表之间的空行被合成为 `ListIndent = 1` 的 `BlockEmptyLine`（`ParserBlockIdx == -1`）。`internal/editorview/canvas.go` 的 `detectFirstListItemLine` 对 `ParserBlockIdx == -1` 一律返回 `true`，这一行空行就被当成列表首行画了 `•`。
- **改法**：① `case parser.List` 在递增 `cs` **之前**用父级 `cs` 调 `emitGaps(lineStartOffset(src, b.Start), cs, quoteEndLimit)`；② `canvas.go` 增加 `hasListMarker` / `firstLineHasListMarker`，`ParserBlockIdx <= 0` 分支只在源码行**确实带列表标记**（`-` / `*` / `+` / `1.` / `1)` / 任务框，允许 ≤3 空格缩进与 `>` 引用前缀）时才画标记，纯空行一律不画——同时保留真实空列表项 `- ` / `1. ` / `- [ ] `（不变量 #1）的标记与可落光标能力。
- **像素实证**：旧 `01` 在空行处 device `(552..554, 940)` 有 `•` 墨迹；新 `01` 同一位置只剩 Alert 左侧竖条（device 列 `528..532`），空行区零墨迹。
- **单测**：`TestBlankLineBetweenAlertAndTaskListHasNoListIndent`（断言中间空行 `ListIndent == 0`、`ParserBlockIdx == -1`、覆盖 `[17,18)`，两条任务项仍为 `ListIndent == 1` 且 `Unchecked`/`Checked`）、`TestBlankLinesInsideAListKeepTheListIndent`（loose list 内部空行仍为 `ListIndent == 1`）、`TestHasListMarkerOnlyRealListLines`（24 例表驱动，含 `---` / `*emphasis*` / 四空格缩进 / `> - item` 边界）、`TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList`（断言空行 `isFirstListItem == false`、两条任务行仍为 `true`）。**撤销修复后 `TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList` 与 `TestBlankLineBetweenAlertAndTaskListHasNoListIndent` 实测 FAIL**（`hasListMarker` 的 24 例表驱动在两种状态下均通过）；`internal/typeset` 的 300 步随机增量≡全量 property test 与 `OffsetMap.Validate()` 全绿。

### 5.3 设置面板首组标题「外观与排版」上半部被裁切

- **根因（实测定位，非 `PaddingTop` / 固定高度）**：面板几何本身正确——`偏好面板` 540×620（窗口 760 高、24 DIP 遮罩内边距），正文 `ScrollView` 538×564.87 恰好铺满卡片剩余高度，`外观与排版` 位于正文顶部 20 DIP 内边距处。真因是**面板正文的滚动偏移未归零**：只要 `ScrollView` 被滚过一点点（指针停在面板上滚动、或上一动作残留偏移），首组标题就会紧贴裁剪边缘被切掉上半部。旧 `03-settings.png` 中标题墨迹只剩 device `248..266`（视口顶边即 `248.27`），对应滚动 **28 DIP**；而新开面板实测墨迹为 `294..322`（完整未裁切）。同理，旧 `01` 中 H1 贴住标签条并非 `PaddingTop` 不足——同一 `PaddingTop = 18` 下 `scrollY == 0` 实测 H1 墨迹上沿 device `218`（109 DIP），旧帧为 `157`（78.5 DIP），即该帧 `scrollY ≈ 30 DIP`，由 `RevealCaret` 后的残留滚动造成。
- **改法**：① 面板正文 `ScrollView` 补齐 flex 约束 `s.Grow(1), s.Shrink(1), s.MinHeight(0)`（此前仅 `Grow(1)`，高度可被内容驱动）；② 新增 `a.settingsScroll *ui.ScrollState`，用 `TrackScroll` 绑定，并在 `OpenSettings()` 中 `ScrollTo(0, 0)`——保证**每次打开都从正文顶部开始**，同一面板内的用户滚动不会被强行拉回。
- **实证**：补拍 `03-settings.png` 中页签条下边框 device `248.27`，`外观与排版` 墨迹 device `294..322`（完整 18.84 DIP 高），上方 20 DIP 内边距清晰完整、**零裁切**。
- **单测**：`Test15_SettingsBodyOpensAtItsTop`——打开即 `settingsScroll.Y() == 0` 且标题 bounds 完整；`Wheel` 40 DIP 后标题被视口裁切（缺陷复现）；`CloseSettings` / `OpenSettings` 后又归零且标题完整。
- **顺带**：AI 分组占位提示由 Ollama 口径 `http://127.0.0.1:11434` / `qwen2.5:7b` 改为锁定的 `llama-server` 口径 `http://127.0.0.1:8080` / `qwen3-0.6b`（仅改 UI placeholder，`internal/settings` 单测断言不受影响）。

### 5.4 视觉细节打磨

1. **macOS 交通灯间距**：`MacTrafficLightInsetLeft` `76 → 86`（`internal/theme/chrome.go` 与 `internal/app/deps.go` 的 `DefaultMacTrafficLightInsetLeft` 单点一致，`internal/theme` / `internal/app` 单测同步断言 86）。实机 `切换侧栏` 按钮 bounds `x = 86`（原 76），绿灯右缘与按钮之间留出舒适间距。
2. **H1 顶部呼吸感**：`PaddingTop` `18 → 28`（`internal/editorview/canvas.go`）。`scrollY == 0` 实测：画布盒顶 78 DIP、H1 盒顶 106 DIP（内边距 28 DIP）、H1 墨迹上沿 118.5 DIP，距标签条底边（68 DIP）50.5 DIP——**干净留白 28 DIP** 达标；同时确认 H1 上沿不再贴住标签条。
3. **任务勾选框**：MyGo 的 `ui.Painter.Line`（`ui/paint.go:1206`）只画**横线或竖线**（取长短轴，宽度落在另一轴），此前 `☑` 的两条对角线段被画成两个轴对齐色块。改为 `p.StrokePolyline` 单条折线 `(bx+3.2, by+7.2) → (bx+5.8, by+10.0) → (bx+10.8, by+4.2)`、线宽 `1.8 → 1.5`，Retina 下呈现干净利落的 ✓。
4. **Alert 细缝**：同一 Alert 的相邻块（`blocks[i-1].Alert == vb.Alert` / `blocks[i+1].Alert == vb.Alert`）把背景与左侧竖条按块间 `gap` 纵向衔接、衔接侧圆角置 0（`FillRadii`），仅首块顶角与末块底角保留 4 DIP 圆角。`Note` 标题行与正文行之间的白色细缝消除（竖条在 device 列 `528..532` 连续贯通）。

## 六、CPU% 与 RSS 内存采样（MyGo `#2950` 观测）

> [!IMPORTANT]
> **采样状态**：本节主表为**解锁态实测**（`IOConsoleLocked: False`、`CGSSessionScreenIsLocked` 键缺失、`kCGSSessionOnConsoleKey: True`），解锁桌面透视下 Metal 合成器正常运行；锁屏态基线保留在 6.2 节作对比。

### 6.1 解锁态实测量（深色主题，干净重启后各工况独立取值）

采样方法：以 `ps -o %cpu=,rss= -p <pid>` 每 1 秒采样 5 次（5 秒窗口）；打字载荷由自动化协议 `input` 以每 100ms 一次 `text` 事件注入（5.5s 共 55 次）。

| 工况（5s × 1Hz 采样） | CPU% 序列 | CPU 均值 | CPU 峰值 | RSS 均值 | RSS 峰值 |
| --- | --- | --- | --- | --- | --- |
| 空转（液态玻璃 `Native: true` 开启） | `0.0, 0.0, 0.0, 0.0, 0.0` | **0.00%** | **0.00%** | **128.33 MB** | **128.33 MB** |
| 空转（液态玻璃关闭，纯色回退） | `0.1, 0.0, 0.0, 0.0, 0.0` | **0.02%** | **0.10%** | **126.20 MB** | **126.28 MB** |
| 持续打字（每 100ms 注入 1 字符，5s） | `3.0, 15.8, 16.2, 15.9, 13.3` | **12.84%** | **16.20%** | **131.32 MB** | **131.94 MB** |

- 两条空转工况均在同一主题、同一干净重启状态下取样，可直接对比：原生玻璃相对纯色回退仅 **+2.13 MB RSS**（128.33 vs 126.20 MB），空转 CPU 均在 `ps` 分辨率噪声内（≤0.1%）。
- 打字工况首帧含首次输入预热（3.0%），稳定段为 13–16%，相对锁屏基线（13.70% 均值）无劣化。

### 6.2 锁屏态基线（保留对比）

| 工况（5s × 1Hz 采样） | CPU% 序列 | CPU 均值 | CPU 峰值 | RSS 均值 (MB) | RSS 峰值 (MB) |
| --- | --- | --- | --- | --- | --- |
| 空转（液态玻璃 `Native: true` 开启） | `0.0, 0.0, 0.0, 0.1, 0.1` | **0.04%** | **0.10%** | **115.86 MB** | **116.02 MB** |
| 空转（液态玻璃关闭，纯色降级） | `0.1, 0.0, 0.0, 0.0, 0.0` | **0.02%** | **0.10%** | **123.18 MB** | **123.20 MB** |
| 持续打字（每 100ms 注入文本，5s） | `13.2, 14.0, 13.8, 14.8, 12.7` | **13.70%** | **14.80%** | **125.16 MB** | **125.59 MB** |

- 锁屏基线 RSS 绝对值偏高/偏低取决于当时打开过的浮层与已加载视图数量（本次解锁态为干净重启后取样，两组空转仅差主题与材质），故对比以「同状态口径」为准：**玻璃开关对空转 CPU 无可测影响，对 RSS 影响约 2 MB 量级**。

---

## 七、macOS `.app` 与 `.dmg` 打包产物（PoC 未公证构建）

- **打包方式说明**：尝试 `go run github.com/egoist/mygo/cmd/mygo@v1.0.0-beta.6 build` 时因模块缓存未离线预置 `go.digitalxero.dev/rpm`（且无网络权限）回退采用等价零 CGO 离线打包流程：`CGO_ENABLED=0 go build -ldflags="-s -w -X main.version=0.1.0-poc"` + 既有 `Info.plist`（含 `.md`/`.markdown`/`.mdown`/`.mkd` `CFBundleDocumentTypes`）+ 既有 `AppIcon.icns` + `codesign --force --deep --sign -` ad-hoc 签名 + `hdiutil create -format UDZO`。
- **签名与公证状态**：仅做本地 **ad-hoc 签名（未公证）**；按证据作废规则，本轮生产源码改动后**已重新构建并刷新全部 SHA-256**（上一轮 `835ae06a…` / `8f8099e1…` 记录作废）。
- **本轮重打包（HEAD `4714d728`，2026-12-09）**：`CGO_ENABLED=0 go build -ldflags="-s -w -X main.version=0.1.0-poc" -o dist/Inkpoint.app/Contents/MacOS/Inkpoint ./cmd/inkpoint` → `codesign --force --deep --sign - dist/Inkpoint.app`（`CodeDirectory v=20400 flags=0x2(adhoc)`）→ `hdiutil create -volname Inkpoint -srcfolder dist/Inkpoint.app -ov -format UDZO …`。

| 产物路径 | 体积 | SHA256 (`shasum -a 256`) |
| --- | --- | --- |
| `dist/Inkpoint.app`（整包） | 15 MB | — |
| `dist/Inkpoint.app/Contents/MacOS/Inkpoint` | 15,636,240 bytes (15 MB) | `c214211c1be9fbc2d86fdf5ec3f666de8bf93929a7fb247a35bd387b318d2e6b` |
| `dist/Inkpoint-0.1.0-poc-darwin-arm64.dmg` | 7,311,091 bytes (7.0 MB) | `b54238749bce8206e889deadcfce07764e43f2ab892b4da3c1779f9f452a23de` |

---

## 八、Gate 1 退出门槛评估与已知限制

### 8.1 Gate 1 核心退出门槛对照

1. **正确性与边界（单测 / 竞态 / Fuzz / Import 守卫）**：**已达成**
   - `CGO_ENABLED=0` 全仓 339 个单测 100% 通过，`go test -race ./...` 0 数据竞争（13 个含测试包全部 PASS），`TestZeroUIPackageImportBoundaries` 0 违规（修复前 333 个，本轮 +6 条回归测试）。
2. **2,000+ 块混合结构延迟门槛（`p95 ≤ 16 ms`，目标 `≤ 8.3 ms`）**：**已达成**
   - 2,022 块混合结构全矩阵（大纲关/开 × 头/中/尾 × 打字/退格/回车/方向键，按 `4714d728` 重跑）最差 `p95 = 1.469 ms`，远优于 16 ms 阻断线与 8.3 ms 120Hz 目标。
3. **M1b 实机自动化、截图、功耗与打包**：**已补齐（仅剩 B 类人工清单待属主确认）**
   - 空白隔离双跑非截图自动化断言 **已全绿通过**，`.app`/`.dmg` **已成功产出**；
   - 解锁态（`IOConsoleLocked: False`、`CGSSessionScreenIsLocked` 键缺失）**5 张 Retina 实窗截图已按 `4714d728` 重新补拍**（2360×1520 / 2.0×，全部通过非黑帧像素校验），**4 项缺陷修复已实机像素实证**（第 5 节，含不重启的热切换 `开 → 关 → 开` RGB 实测），**解锁态 CPU% / RSS 采样已补齐**（第 6.1 节）；
   - 剩余门槛仅为下方 B 类**人工**验收清单（IME 候选窗、真实剪贴板、外部修改冲突、2,000+ 块主观手感等），须由属主在解锁桌面实机确认后方可给出 Gate 1 Go/No-Go 放行签字。

### 8.2 已知限制

- **`OnDataDragOver` 拖放悬停路径分类限制**（见 [internal/app/drop.go](../../internal/app/drop.go)）：`mygo@v1.0.0-beta.6` 的 `OnDataDragOver` 仅提供 `transfer.Offer`（格式列表如 `FileList`/`URIList`），在松手 `OnDataDrop` 前无法读取具体文件路径；因此真实 OS 拖入悬停时横幅显示通用引导提示 `"松开以打开 Markdown 文档或插入图片"`，松手瞬间再由 `workspace.ClassifyDrop` 精确分流。
- **原生液态玻璃的窗口级截图取证限制**：`mygo` 插件 `capture`（窗口 backing store）不含窗口背后的桌面合成分量，原生 `glass.Glass{Native: true}` 区域会呈现为纯黑区块（本报告 4.2.2 已量化：玻璃开均值 196.56 / 26.98 vs 屏幕合成 242.80 / 38.56；玻璃关两者一致 32.22 / 32.46，侧栏 RGB 仅差 1）。解锁态截图因此改用 `screencapture -R` 取屏幕合成，UI 状态仍由 `mygo-automation` 全程驱动。
- ~~切换 `液态玻璃侧栏` 开关为「关」时侧栏材质不即时移除（需重启生效）~~ **已在 `4714d728` 修复**（第 5.1 节）：根因为 MyGo `Element.NativeGlass` 只在节点销毁时移除 `NSGlassEffectView`；侧栏改为两套独立元素由 `ui.Show` 切换后，`开 → 关` 与 `关 → 开` 均在**同进程同帧**生效（深色 `63,63,58 ↔ 28,30,33`、浅色 `254,254,254 ↔ 244,241,235`）。
- **MyGo `ui.Painter.Line` 只画横线/竖线**（`ui/paint.go:1206`：取长短轴、宽度落在另一轴），画斜线/折线须用 `StrokePolyline` / `StrokePath`——此前 `☑` 的对角勾被画成轴对齐色块即源于此（第 5.4 节）。
- **截图取证的两个操作约束**：① 编辑器的 `RevealCaret` 会随光标最小滚动，取 `scrollY == 0` 的帧须用全新进程或先 `Cmd+A` + `←` 归零（上一轮 `01` / `03` 的「贴边」「裁切」均为残留滚动造成，已分别用 `PaddingTop 28` 与 `settingsScroll.ScrollTo(0,0)` 加固）；② `screencapture -R` 取的是屏幕合成，取图前必须把被测进程置前，否则会取到叠在其上的窗口或整帧失败。

---

## 九、B 类人工验收清单（待属主实机确认）

请属主在已解锁桌面执行以下人工核验（**截图与解锁态 CPU/RSS 采样已完成，见第 4.2 / 6.1 节**，本节仅剩需人判断与主观观感的核验项）：

- [ ] **系统简体中文拼音 IME 候选窗与滚动跟随**：打开 `dist/Inkpoint.app` 载入长文，用系统拼音在普通段落、粗体边界（`**世界**|`）及滚屏后（`ScrollY > 0`）组词，确认候选窗紧贴光标且选词上屏无偏移错位。
- [ ] **空引用行连续组词**：在 `> ` 空引用行连续输入多轮拼音候选词并中途取消/上屏，确认前缀不吞字且仅在 `UnmarkText` 提交后进入单步撤销栈与脏状态。
- [ ] **真实系统剪贴板图片与 HTML 复制**：在编辑器中粘贴真实剪贴板图片、执行 `复制为 HTML`（`Cmd+Shift+C`）后粘贴到外部富文本应用验证格式正确。
- [ ] **缺失 `images/` 目录确认**：向尚未建立 `images/` 子目录的已保存文档拖入外部图片，确认弹窗提示后点「取消」无目录创建且文档零改动，点「创建并插入」后正确拷贝并生成相对 Markdown 图片语法。
- [ ] **脏文档外部修改三选一（含原文件 MD5 校验）**：编辑已保存文件（保持未保存脏状态），外部进程修改磁盘原文件；确认弹出非破坏性冲突横幅；测试「另存为」与「重新加载」分支时用 `md5` 校验磁盘原文件未被静默覆盖。
- [ ] **2,000+ 块大文档主观手感**：打开 2,000+ 块混合文档在头部/中部/尾部连续快速中文打字、回车、退格与触控板快速滚动，确认无掉帧卡顿。
- [ ] **不可读文件错误提示**：尝试打开无读取权限（`chmod 000`）或已损坏权限的 `.md` 文件，确认顶部弹出友好错误横幅且不崩溃、不丢弃其他标签。
- [ ] **浅/深色与「降低透明度」下的原生液态玻璃观感**：分别在浅色、深色模式以及 macOS「辅助功能 → 减少透明度」开启时观察左侧栏 `glass.Glass{Native: true}` 与关闭液态玻璃开关后的纯色回退效果。**截图与 5s CPU/RSS 采样已由解锁态复测补齐**（第 4.2 / 6.1 节），本项仅需属主对观感做主观确认；同时请顺手复看 **`开 → 关 → 开` 热切换已即时生效、无需重启**（第 5.1 节，RGB 实证 `63,63,58 ↔ 28,30,33`）。
