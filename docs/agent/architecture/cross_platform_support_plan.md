# Linux 与 Windows 平台支持、ARM 架构与终端一键安装方案

用途：记录 `md-editor` 支持 Linux (x86_64, aarch64/ARM64) 与 Windows (x64, ARM64) 平台、多架构打包、终端一键安装脚本（Shell / PowerShell）以及 CI/CD Matrix 构建发布的完整设计与执行规范。

## 1. 目标与设计原则

### 1.1 核心目标
1. **多平台多架构覆盖**：
   - **Linux**：支持 `x86_64` 与 `aarch64` (ARM64)，生成 `.AppImage`（通用免依赖）与 `.deb` 安装包。
   - **Windows**：支持 `x64` 与 `arm64` (ARM64)，生成 NSIS `.exe` 安装包与便携版 `.zip`。
   - **macOS**：保持现有 Apple Silicon (`arm64`) 构建完全不受影响（遵守 Non-Goal 契约）。
2. **终端一键安装体验**：
   - **macOS & Linux 统一入口**：
     ```bash
     curl -fsSL https://raw.githubusercontent.com/wmasfoe/homebrew-tap/main/install-md-editor.sh | sh
     ```
     自动检测操作系统（Darwin / Linux）与 CPU 架构（x86_64 / aarch64），在 Linux 下自动下载 AppImage、设置可执行权限、部署至 `~/.local/share/md-editor/`、软链接至 `~/.local/bin/md-editor`、并注册 `~/.local/share/applications/md-editor.desktop` 桌面图标。
   - **Windows 专属入口**：
     ```powershell
     irm https://raw.githubusercontent.com/wmasfoe/homebrew-tap/main/install-md-editor.ps1 | iex
     ```
     自动检测处理器架构（`AMD64` vs `ARM64`），下载 NSIS 安装包并静默安装至用户目录。
3. **Local AI Runtime 按需分发一致性**：
   - 桌面安装包不再随包携带 llama.cpp 运行时（`llama-server` + 动态库 + `LICENSE.llama.cpp`）；运行时作为独立、不可变、签名的原生组件由 `.github/workflows/release-local-ai-runtime.yml` 构建并发布到 `https://download.jiaqi.im/inkpoint/ai/runtime/`。
   - 发布侧脚本：`scripts/release/build-local-ai-runtime.mjs`（各平台原生构建/依赖闭包/探针/确定性归档）与 `scripts/release/publish-local-ai-runtime.mjs`（四平台校验、manifest 签名与 App 公钥验签、不可变归档预检、按序上传 R2）。
   - 桌面端按需下载/验签由配套 PR #379（`feature/on-demand-local-ai-runtime`）实现；合并与发布时两个 PR 必须配套上线。
   - 代码层保持缺省时的优雅降级与防御性容错。

---

## 2. 架构拓扑与数据流

```mermaid
flowchart TD
    subgraph Repo["md-editor 仓库"]
        Branch["Git 分支: feature/cross-platform-support"]
        TauriConf["tauri.conf.json (多平台 Bundle 配置)"]
        RustSrc["Rust 壳层跨平台适配 (Window Chrome, Menu, Commands)"]
        RuntimeScript["scripts/release/build-local-ai-runtime.mjs + publish-local-ai-runtime.mjs"]
        InstallSh["scripts/release/write-install-script.mjs"]
        InstallPs["scripts/release/write-install-script-windows.mjs"]
    end

    subgraph CI["GitHub Actions CI Matrix"]
        MacOSJob["macOS Runner (arm64) -> DMG + Updater"]
        LinuxJob["Ubuntu Runner (x64 / aarch64) -> AppImage + Deb"]
        WinJob["Windows Runner (x64 / arm64) -> NSIS Exe + Zip"]
        RuntimeJob["Release Local AI Runtime (4 native runners) -> R2 download.jiaqi.im"]
    end

    subgraph Dist["分发与安装渠道"]
        GHRelease["GitHub Releases (全量产物)"]
        TapRepo["wmasfoe/homebrew-tap (Cask + install-md-editor.sh + install-md-editor.ps1)"]
        Site["apps/site/ 官网首页 (多平台下载与终端一键安装)"]
    end

    Branch --> TauriConf
    Branch --> RustSrc
    TauriConf --> CI
    RuntimeScript --> RuntimeJob
    CI --> GHRelease
    CI --> TapRepo
    InstallSh --> TapRepo
    InstallPs --> TapRepo
    TapRepo --> Site
```

---

## 3. 详细设计与改动清单

### 3.1 Tauri 跨平台打包配置 (`apps/desktop/src-tauri/tauri.conf.json`)
- **多 Bundle 目标**：
  - `bundle.targets`：根据平台支持 `dmg`, `app`, `appimage`, `deb`, `nsis`, `zip`。
  - `bundle.linux.deb.depends`：配置标准 WebKitGTK/GTK3 运行时依赖。
  - `bundle.linux.appimage.bundleMediaFramework`：根据需要启用媒体框架打包。
  - `bundle.windows.nsis.installMode`：设置 `"currentUser"`，避免普通用户安装时弹出 UAC 提权。

### 3.2 Rust 壳层跨平台适配
- `apps/desktop/src-tauri/src/file_commands.rs`：
  - `open_with_system_default` / `reveal_file_tree_item_in_finder`：
    - macOS: `open` / `open -R`
    - Windows: `explorer.exe /select,<path>`
    - Linux: `xdg-open <dir>` 或 D-Bus 文件管理器接口
- `apps/desktop/src-tauri/src/window_chrome.rs`：
  - 交通灯与自定义标题栏 inset 严格限制在 `#[cfg(target_os = "macos")]`，Windows / Linux 采用标准原生边框或无装饰窗体。
- `apps/desktop/src-tauri/src/text_substitutions.rs`：
  - 保持非 macOS 平台的无操作 stub。
- `apps/desktop/src-tauri/src/app_menu.rs`：
  - 确保菜单栏在 Windows / Linux 原生菜单中不展示 macOS 专属的 App 菜单项，仅保留标准 File / Edit / View / Settings。

### 3.3 Local AI Runtime 构建与按需分发脚本 (`scripts/release/build-local-ai-runtime.mjs` / `publish-local-ai-runtime.mjs`)
- 运行时不再随桌面安装包分发；旧的随包准备脚本 `scripts/release/prepare-llama-runtime.mjs` 已删除，`apps/desktop/src-tauri/binaries/` 不再提交 llama 文件。
- 构建脚本 `scripts/release/build-local-ai-runtime.mjs`：按 `--platform`（`darwin-aarch64`、`linux-x86_64`、`linux-aarch64`、`windows-x86_64`）在对应原生 runner 上下载 llama.cpp 官方 release 与 LICENSE，解析最小运行时闭包（macOS `otool -L`、Linux `readelf` DT_NEEDED + 全部动态 `libggml-cpu-*.so` 后端、Windows PE 导入表 + 全部 `ggml-cpu-*.dll` 后端与 x64 VC++ Redistributable app-local DLL），执行原生校验（macOS ad-hoc hardened runtime 签名与只读探针、Linux 只读探针与 GLIBC 基线、Windows 干净 PATH/空临时目录探针）后产出确定性 `.tar.gz` 与平台 manifest 条目。
- 发布脚本 `scripts/release/publish-local-ai-runtime.mjs`：汇总四平台条目生成 `manifest.json`，用 Tauri CLI 签名并用 `tauri.conf.json` 的 updater 公钥验签；上传前预检四平台归档 R2 key 未占用（已存在则拒绝并要求新的 `runtime_version`）；按“四平台归档 → manifest.json → manifest.json.sig”顺序上传，全部成功后触发 purge 并写 job summary。
- 分发侧：[downloads 服务](https://github.com/wmasfoe/downloads)在 `download.jiaqi.im` 提供 `/inkpoint/ai/runtime/manifest.json`、`.sig` 与 `<version>/<archive>`；桌面端下载/验签由配套 PR #379 实现，两个 PR 需一起合并/发布。

### 3.4 终端一键安装脚本生成器
- **`scripts/release/write-install-script.mjs`**：
  - 生成 `install-md-editor.sh`，同时兼容 macOS 与 Linux：
    - `uname -s` 检测 `Darwin` -> 执行 macOS DMG 挂载安装流程。
    - `uname -s` 检测 `Linux` -> 检测 `uname -m`（`x86_64` 或 `aarch64` / `arm64`），下载对应 AppImage，校验 sha256，部署至 `~/.local/share/md-editor/`，软链接至 `~/.local/bin/md-editor`，生成 `~/.local/share/applications/md-editor.desktop`。
- **`scripts/release/write-install-script-windows.mjs`**：
  - 生成 `install-md-editor.ps1`：
    - 读取 `$env:PROCESSOR_ARCHITECTURE`，下载对应的 NSIS `Setup.exe`。
    - 校验 sha256。
    - 调用 `Start-Process -FilePath $installer -ArgumentList "/S" -Wait` 完成静默安装。
- **单元测试**：
  - `scripts/release/write-install-script.test.mjs`
  - `scripts/release/write-install-script-windows.test.mjs`

### 3.5 GitHub Actions CI/CD Matrix
- **PR 校验工作流 (`.github/workflows/build-desktop.yml`)**：
  - 矩阵覆盖 `macos-latest`, `ubuntu-latest`, `windows-latest`。
  - 运行 `pnpm lint`, `pnpm typecheck`, `pnpm test`, `cargo test`。
- **Tag Release 发布工作流 (`.github/workflows/release-desktop.yml`)**：
  - 多平台 Matrix 并行打包：
    - macOS arm64 (`macos-latest`)
    - Linux x64 (`ubuntu-24.04`)
    - Linux arm64 (`ubuntu-24.04-arm` 或 cross)
    - Windows x64 (`windows-latest`)
    - Windows arm64 (`windows-latest` cross)
  - 聚合发布作业：
    - 上传全部安装包至 GitHub Release。
    - 同步更新公开 `wmasfoe/homebrew-tap`（Cask、`install-md-editor.sh`、`install-md-editor.ps1`、`md-editor-latest.json`）。
    - 触发官网 changelog 发布。
- **Local AI Runtime 独立发布工作流 (`.github/workflows/release-local-ai-runtime.yml`)**：
  - `workflow_dispatch` 在四个原生 runner（macOS arm64、Linux x64、Linux arm64、Windows x64）构建/校验 runtime 归档；`publish` 输入默认 `false`（dry-run，不签名/不传 R2），显式 `publish=true` 且四平台全部成功后才签 manifest 并上传 R2；
  - 涉及 runtime 脚本/签名配置的 PR 仅触发 Linux x64/arm64 + Windows x64 build-only 产物验证（不签名、不传 R2、不需要发布 secrets），macOS runtime 构建不进 PR 触发以避免挤占 macOS 槽位。

### 3.6 官网展示适配 (`apps/site/`)
- 首页下载区用**平台切换器**收敛入口，不要把 macOS / Linux / Windows 的主按钮和安装命令并排铺开。
- 根据请求 `User-Agent` 预选平台，只展示一个主下载按钮；次要架构（如 ARM64）和「全部安装包」用文字链。
- 一键安装命令与平台切换共用状态：macOS/Linux 用 `curl | sh`，Windows 用 `irm | iex`；macOS 隔离标记命令收入折叠区。
- 页头「下载」按 UA 指向当前平台主安装包，不再写死 macOS DMG。
- Deb 等其余格式不在首页展开，统一走公开 Releases 列表。

---

## 4. 验收与验证计划

1. **自动化测试**：
   - `pnpm test:release`：验证多平台安装脚本生成逻辑与哈希校验。
   - `pnpm typecheck` & `pnpm lint`：保证无 TS / Rust / Lint 报错。
   - `pnpm test` & `cargo test`：全套单元测试通过。
2. **多平台编译与打包验证**：
   - 验证 `pnpm tauri build` 在各平台下的配置文件有效性。
3. **安装脚本真机/容器验证**：
   - 在 Linux 环境模拟执行生成的 `install-md-editor.sh`，验证 AppImage 放置与 desktop 文件创建。
   - 验证 `install-md-editor.ps1` 的 PowerShell 语法与参数解析。
