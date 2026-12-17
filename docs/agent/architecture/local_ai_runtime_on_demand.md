# 本地推理运行时按需组件

用途：记录「本地推理运行时按需下载」在 App 侧的冻结契约、模块边界、安全措施、目录布局、结构化错误码、前后端交互与测试入口。修改 `local_ai_runtime_pack`、`local_ai_runtime.rs`、AI 设置页本地推理运行时卡片或分发侧运行时清单前先读本文件。

## 1. 背景与决策

桌面安装包不再随包携带 llama.cpp runtime（`llama-server` 与动态库），改为独立原生组件，由用户在 AI 设置页「本地推理运行时」卡片中确认后按需下载安装：

- 下载源固定为 `https://download.jiaqi.im`（R2 + Cloudflare distribution worker）。
- 安装入口只在 AI 设置页；不放到外部插件页，不把 runtime 塞进外部 JS 插件体系。
- 不静默下载：`get_local_ai_runtime_status` / `check_local_ai_runtime_update` 只拉取清单元数据，归档下载必须经过用户确认。
- 支持平台 key 固定为 `macos-aarch64`、`linux-x86_64`、`linux-aarch64`、`windows-x86_64`，按编译目标 OS + 架构选择。

## 2. 前后端冻结契约

### 2.1 清单与签名

- 清单：`https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json`
- 签名：`https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig`
- `manifest.json`（UTF-8 JSON）关键字段：

```json
{
  "schemaVersion": 1,
  "runtimeVersion": "llama-b9789-r1",
  "llamaCppTag": "b9789",
  "cliContractVersion": 1,
  "platforms": {
    "macos-aarch64": {
      "archive": "llama-b9789-r1-macos-aarch64.tar.gz",
      "url": "https://download.jiaqi.im/inkpoint/ai/runtime/llama-b9789-r1/llama-b9789-r1-macos-aarch64.tar.gz",
      "sizeBytes": 0,
      "sha256": "<hex>",
      "files": [
        { "path": "llama-server", "sizeBytes": 0, "sha256": "<hex>", "executable": true },
        { "path": "libllama.0.dylib", "sizeBytes": 0, "sha256": "<hex>" }
      ]
    }
  }
}
```

- `schemaVersion` 当前只接受 `1`；`cliContractVersion` 当前支持值为 `1`，不等于 `1` 时不提供安装/更新，状态显示不兼容。
- `files[].path` 必须是归档根目录下的相对文件名（正斜杠、无子目录、无 `..`、无绝对路径），`executable` 缺省 false。
- 归档 URL 必须精确等于 `https://download.jiaqi.im/inkpoint/ai/runtime/<runtimeVersion>/<archive>`。
- 归档为 `.tar.gz`，条目必须与 `files` 完全一致，且只包含普通文件（没有额外文件、目录项、符号链接或硬链接）。

### 2.2 签名校验

- `manifest.json.sig` 是 Tauri CLI `tauri signer sign` 产出的签名内容，与 Tauri updater 共用 `tauri.conf.json` 的 `plugins.updater.pubkey`。
- `build.rs` 从 `tauri.conf.json` 解析 `plugins.updater.pubkey` 注入编译期常量 `INKPOINT_UPDATER_PUBKEY`，不在 Rust 源码中硬编码公钥，也不修改配置中的 pubkey 值。
- 客户端严格复刻 `tauri-plugin-updater::verify_signature`：base64 decode pubkey -> `minisign_verify::PublicKey::decode`；base64 decode sig -> `Signature::decode`；`public_key.verify(manifest_bytes, &signature, true)`。
- 下载清单与签名后必须先验签再解析；验签失败绝不可信任清单内容（错误码 `local-ai-runtime-signature-invalid`）。

### 2.3 数据目录布局

- 运行时根：`<app-data>/ai/runtime/`（与 `<app-data>/ai/models/` 同级）。
- 版本目录：`<app-data>/ai/runtime/<runtimeVersion>/`，解压出的文件直接放在这里。
- 指针：`<app-data>/ai/runtime/current.json`，至少包含 `runtimeVersion` 与 `installedAt`；额外记录 `cliContractVersion`、`platform`、`archiveSizeBytes`。写入使用同目录临时文件 + fsync + 原子 rename。
- 临时目录：`<app-data>/ai/runtime/.staging/<version>/` 与 `<app-data>/ai/runtime/.downloads/<version>.tar.gz.part`。

### 2.4 Tauri 命令与事件

命令（前端桥接与 Rust `#[tauri::command]` 同名）：

- `get_local_ai_runtime_status`
- `check_local_ai_runtime_update`
- `download_local_ai_runtime`
- `cancel_local_ai_runtime_download`
- `delete_local_ai_runtime`

进度事件：`local-ai-runtime-progress`，载荷与状态对象同构。

状态字段（camelCase）：

- `platform`：运行平台 key（不支持的平台为 `unsupported`）
- `status`：`not-installed` / `downloading` / `installed` / `update-available` / `incompatible` / `error`
- `installedVersion`、`latestVersion`、`hasUpdate`
- `archiveSizeBytes`、`downloadedBytes`、`installedSizeBytes`
- `cliContractVersion`
- `errorCode`、`errorMessage`

## 3. Rust 后端实现

模块位于 `apps/desktop/src-tauri/src/local_ai_runtime_pack/`：

| 文件 | 职责 |
| :--- | :--- |
| `manifest.rs` | 清单结构与校验、平台 key、URL 同源白名单与重定向策略、minisign 验签、归档 URL 精确匹配 |
| `http.rs` | reqwest 异步客户端（复用 tauri-plugin-updater 的 rustls 组合）：清单/签名拉取重试、归档流式下载、Range 续传（206/200）、进度回调、取消检查（250ms 轮询）、大小与整包 SHA-256 校验 |
| `archive.rs` | 纯 Rust `flate2` + `tar` 安全解压：只接受普通文件、拒绝路径穿越/链接/重复/清单外或缺失条目、逐文件 sizeBytes + sha256、总字节上限、Unix 权限 0o755/0o644 |
| `storage.rs` | 目录布局、`current.json` 原子读写、已安装状态检查（未安装/就绪/不兼容/损坏）、临时清理、删除整个运行时根目录（Windows 短重试） |
| `status.rs` | 未安装/下载中/已安装/需更新/不兼容/错误状态投影 |
| `install.rs` | 安装流水线：解压 staging -> 激活前停机 -> 原子切换版本目录 -> 原子写指针；失败回滚并保留旧版本与旧指针；成功后清理旧版本与临时目录 |
| `commands.rs` | 命令入口、单活动下载任务并发保护、进度节流广播、取消等待、删除/更新前停机 |
| `error.rs` | 结构化错误码与 Tauri 错误信封 |

关键行为：

- **解析路径两级**：`local_ai_runtime.rs::resolve_llama_server_path` 只保留 `MD_EDITOR_LLAMA_SERVER_PATH` 开发覆盖 -> `<app-data>/ai/runtime/current.json` 指向的激活版本目录下的 `llama-server`（或 `.exe`）；已移除 resource_dir / current_exe 扫描兜底。
- **运行库路径 prepend**：`apply_runtime_library_paths` 将运行时目录 prepend 到既有环境变量（Linux `LD_LIBRARY_PATH`、Windows `PATH`、macOS 开发辅助 `DYLD_LIBRARY_PATH`），绝不整体覆盖清空系统 PATH；无法合并时保留继承环境不变。macOS 运行时仍与动态库同目录、通过 `@loader_path` 加载。
- **Linux glibc / 动态后端**：Linux 归档由发布侧按目标 glibc 基线构建并随包携带所需动态库；客户端解压后通过 `LD_LIBRARY_PATH` prepend 加载同目录动态库。缺失依赖或平台不匹配时由运行时缺失/损坏/不兼容错误码报告，不尝试在线补装系统库。
- **并发与取消**：同一时刻只允许一个下载任务；重复点击返回当前下载状态而不启动第二条流水线；删除进行中拒绝新下载，下载仍在进行时删除返回 `local-ai-runtime-busy`。取消写入取消标记，下载循环最多 250ms 内响应；解压、激活前停机与版本/指针切换阶段也检查同一取消标记，取消时快速中止安装并回滚，不等待取消超时、也不会在取消后完成安装；取消/失败会清理 `.downloads` 与 `.staging`，状态回到原有本地状态（未安装或已安装旧版本）。
- **失败策略**：最终失败/取消统一清理临时下载与 staging；归档 SHA-256 或大小不符时立即删除临时归档；安装失败保留旧版本目录与旧 `current.json`（同版本覆盖失败也回滚旧目录）；激活回滚本身若失败（例如恢复旧版本目录失败），其错误会追加到返回的结构化错误信息中，不会被静默忽略。
- **停机**：更新激活前与删除前调用 `LocalAiRuntimeManager::stop_runtime()`（kill + wait 子进程退出）；Windows 删除目录遇文件锁重试 5 次（150ms 间隔）并返回清晰错误。

### 3.1 结构化错误码

Tauri 命令错误采用 untagged 信封：运行时错误序列化为 `{ "code": "...", "message": "..." }`，历史普通错误保持字符串以兼容现有调用。前端按 `code` 分支，不做文案匹配。

- 运行时不可用类：`local-ai-runtime-missing`、`local-ai-runtime-incompatible`、`local-ai-runtime-corrupt`、`local-ai-runtime-unsupported-platform`。
- 清单/网络/下载/安装类：`local-ai-runtime-manifest-invalid`、`local-ai-runtime-signature-invalid`、`local-ai-runtime-network-error`、`local-ai-runtime-download-cancelled`、`local-ai-runtime-download-failed`、`local-ai-runtime-archive-invalid`、`local-ai-runtime-install-failed`、`local-ai-runtime-delete-failed`、`local-ai-runtime-busy`、`local-ai-runtime-io-error`。

### 3.2 后台与用户操作差异

- 用户主动操作（续写、纠错、提炼等）缺少或无法使用运行时：返回结构化错误对象，前端 toast 显示本地化文案并提供「打开 AI 设置」操作，跳转到 AI 设置页并定位本地推理运行时卡片；绝不自动下载。
- 风格学习 / 后台 `StyleAnalysis`：`@md-editor/ai` 风格引擎识别同一组 `local-ai-runtime-*` 结构化错误码后返回 `skipped` 状态，协调器静默跳过本轮、不弹窗、不计入失败上报。

## 4. 前端交互

- 运行时卡片 `apps/desktop/src/components/settings/LocalAiRuntimeCard.tsx` 只出现在 AI 设置页（`AiSettingsPanel`），不进入外部插件设置页。
- 首屏体积约束：运行时卡片、老用户迁移提示（`LocalAiRuntimeNotices.tsx`）、设置页控制器（`local-ai-runtime-controller.ts`）、结构化错误提示（`local-ai-request-error.ts`）、跨窗口设置目标导航（`local-ai-runtime-settings-target.ts`）与四语言运行时专用文案（`local-ai-runtime-i18n.ts`，加载时用 i18next `addResourceBundle` 注册）全部放入独立按需 chunk；AI 设置面板本身也在切换到 AI 标签时按需加载，保证 boot gzip 包体不增长。
- 状态覆盖：未安装（展示清单已知下载大小、官方来源 `download.jiaqi.im`、下载按钮）、下载中（进度条/字节/取消）、已安装（版本、占用、删除）、需更新（已安装→最新版本、更新、删除）、错误（错误信息、重试）、不兼容（本地化说明、可删除旧版本）。
- 下载、更新与删除均先弹出确认对话框（复用项目现有 `ConfirmActionDialog`）：下载/更新显示版本、大小、来源，确认后才调用 `download_local_ai_runtime`；删除显示已安装版本与占用空间，确认后才调用 `delete_local_ai_runtime`，并说明本地模型文件不会被删除；首次渲染与点击按钮本身不会自动下载或删除。
- 下载进度条暴露 `role="progressbar"` 与 `aria-valuemin`/`aria-valuemax`/`aria-valuenow`；状态徽标使用 `role="status"` 与 `aria-live="polite"`，下载状态变化与完成由 live region 播报。
- 老用户已下载模型但缺运行时：运行时卡片与设置页提示显示「运行时已拆分为独立组件，安装后可继续使用已有模型，无需重新下载模型。」；风格学习开启且模型可用但运行时缺失时同样提示，不改变模型文件。
- 状态归一化与错误码工具在 `apps/desktop/src/app/ai/local-ai-runtime-state.ts`（首屏只消费错误码/就绪判定时走极小的 `local-ai-error-code.ts` 与 `local-ai-runtime-ready.ts`），Tauri 桥接在 `apps/desktop/src/app/ai/local-ai-runtime.ts`；`desktopLocalAiInvokeImpl` 包装错误时保留 `.code` 字段。

## 5. 测试入口

Rust 单测（`apps/desktop/src-tauri`）：

```sh
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
```

覆盖：

- `local_ai_runtime_pack::manifest::tests`：有效签名通过/篡改拒绝/错误公钥拒绝、URL 精确白名单与重定向策略、schema/契约版本拒绝、路径与文件名安全校验。
- `local_ai_runtime_pack::archive::tests`：有效归档解压与可执行位（0o755/0o644）、路径穿越/绝对路径、符号/硬链接/目录条目、多余/缺失/重复条目、大小与 SHA-256 不符拒绝。
- `local_ai_runtime_pack::install::tests`：解压校验流水线与激活前停机回调、指针写入失败/同版本覆盖失败回滚并保留旧版、安装/激活阶段取消保留旧版并清理 staging、回滚失败写入错误信息、成功清理旧版本与 staging。
- `local_ai_runtime_pack::storage::tests`：`current.json` 原子写入无残留、缺失/损坏/不兼容/就绪状态、删除整个运行时根目录与临时清理。
- `local_ai_runtime_pack::http::tests` / `archive::tests` / `commands::tests`：下载取消标记、解压过程取消、下载并发占用与删除进行中 `Busy` 状态。
- `local_ai_runtime::tests`：两级路径解析、缺失/损坏/不兼容错误码、`PATH`/`LD_LIBRARY_PATH` prepend 回归。
- `local_ai_runtime_pack::error::tests`：结构化 `{code,message}` 与普通字符串错误序列化契约。
- `fixtures/manifest_signature.json` 为固定测试 minisign 密钥/签名夹具（非生产密钥）。

前端测试（`apps/desktop` / `packages/ai`）：

- `apps/desktop/tests/components/local-ai-runtime-card.test.ts`：卡片各状态、仅确认后下载/更新、取消/删除/重试、错误与老用户迁移文案。
- `apps/desktop/tests/app/ai/local-ai-runtime.test.ts`：状态归一化、结构化错误码解析与提示键、命令/事件桥接契约、Web 预览降级。
- `apps/desktop/tests/app/controller/settings-runtime-controller.test.ts`：设置控制器加载/进度事件/检查更新/下载/取消/删除与结构化错误投影。
- `apps/desktop/tests/app/settings/ai-settings-panel.test.ts`：运行时卡片位于 AI 设置页、老用户提示与确认下载。
- `apps/desktop/tests/local-ai-bridge.test.ts`：原生推理拒绝时保留 `error.code`。
- `packages/ai/tests/style/engine.test.ts`：运行时缺失/不兼容/损坏时后台风格学习静默跳过。

完整验证命令：

```sh
pnpm lint
pnpm test
pnpm typecheck
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

## 6. 未验证项与边界

- 没有真实 `download.jiaqi.im` 端到端下载与三平台真机交叉编译条件；网络下载、Range 续传、Windows 文件锁重试与 Linux 动态库加载由单测/纯函数与逻辑覆盖，发布前仍需在 macOS arm64、Linux x86_64/aarch64、Windows x86_64 真机验证实际清单与归档。
- 发布/分发侧（`.github/workflows/**`、`scripts/release/**`、`infra/distribution-worker/**`、`tauri.conf.json` / `tauri.macos.conf.json` / `binaries/**`）的打包移除与 R2 发布由独立 PR（#378）负责，两者需配套发布；本分支保留当前随包配置以保证单独通过 CI，`build.rs` 占位逻辑的清理待 #378 合入后再追加。
