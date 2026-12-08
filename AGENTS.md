# Inkpoint（MyGo Native UI 实验分支）开发规范

## 1. 分支与实验定位
- 本分支为 **`feature/mygo-native-ui-poc`**：纯 Go + `github.com/egoist/mygo@v1.0.0-beta.6` Native UI 实验线。
- **冻结与隔离纪律**：
  - `main`（Tauri）与 `beta`（Rust GPUI，已冻结为只读）禁止在本实验线中修改或同步改动。
  - 通过 Gate 1 Go/No-Go 门禁前，**禁止**将本分支合回 `main`，也**禁止**接入正式发版 / R2 自动更新。
  - 严禁从 `ArcMD` 或其他第三方仓库拷贝源码（公式 / Mermaid / PDF 均需独立纯 Go 自研）。
- 行为契约参考基线：见 [docs/architecture/main-specs-index.md](docs/architecture/main-specs-index.md) 与 [docs/architecture/mygo-m1-architecture-design.md](docs/architecture/mygo-m1-architecture-design.md)。

## 2. 工具链与构建 / 测试要求
- **Go 版本**：`go 1.27.3+`（本机基线 `go1.27.4 darwin/arm64`）。
- **零 CGO 生产构建**：
  - 所有生产构建与常规测试必须保持 `CGO_ENABLED=0`：
    - `CGO_ENABLED=0 go build ./...`
    - `CGO_ENABLED=0 go test ./...`
  - 严禁在业务代码中引入任何 C 代码、cgo 伪包 `import "C"` 或 C 静态库绑定。
- **竞态测试**：
  - `go test -race ./...` 需要 Go race detector 的 CGO 运行时插桩，**仅用于竞态测试验证**，不代表业务代码依赖 CGO。

## 3. `[零 UI]` 包 Import 边界守卫
- 标注 `[零 UI]` 的核心包（`internal/doc`、`internal/syntax`、`internal/typeset`、`internal/geometry`、`internal/storage`、`internal/workspace`、`internal/settings`，以及后续 `internal/tex`、`internal/mermaid`、`internal/pdf`、`internal/ai`、`internal/mcp`）：
  - **严禁** import `github.com/egoist/mygo`、`github.com/egoist/mygo/ui`、`github.com/egoist/mygo/ui/editor`、`github.com/egoist/mygo/plugins/...` 等 GUI/窗口包。
  - **仅允许** import 纯标准库与无 GUI 依赖的解析子包：`github.com/egoist/mygo/ui/markdown/parser`、`github.com/egoist/mygo/ui/syntax`（若 Gate 0 结论决定调整边界，需经属主拍板后显式更新本文档与 `internal/boundary_test.go`）。
- UI 交互仅限落在 `internal/editorview`、`internal/theme`、`internal/app`、`cmd/...` 等 `[MyGo UI]` 包中。
- `internal/boundary_test.go` 在 `go test` 中自动校验全部包依赖边界。

## 4. 数据与交互核心纪律
- **单一源码事实源 + 增量衍生投影**：所有编辑统一走源码 UTF-8 字节层，保持逐字节保真与 per-line EOL，WYSIWYG 与源码模式共享同一撤销栈。
- **液态玻璃左侧栏**：采用 `glass.Glass{Native: true}`（系统原生玻璃透视桌面），必须同时保留「关闭液态玻璃材质」设置开关。
- **提交信息规范**：遵循 Conventional Commits（例如 `feat(doc): ...`、`fix(editorview): ...`、`test(mygo): ...`、`chore(mygo): ...`）。
