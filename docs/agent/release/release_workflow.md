# Release Workflow

本文记录当前桌面端（macOS / Linux / Windows）、Web 在线端（Playground）、uTools 插件与官网（Site）的发版、GitHub Release 和持续交付流程，供后续 agent 维护自动化时查询。

## 目标与路由契约

- **PR**：由 `.github/workflows/build-desktop.yml`、`build-site.yml`、`release-utools.yml` 与按路径触发的 `release-local-ai-runtime.yml` 执行各自范围的 lint、typecheck、test、构建或版本一致性校验；uTools workflow 会保留短期发布目录产物；runtime workflow 仅在涉及 runtime 构建/发布脚本或签名配置时运行 Linux x64/arm64 + Windows x64 build-only 验证（macOS runtime 构建不进 PR 触发，避免挤占 macOS 槽位）。
- **Desktop 发版（`v*` tag）**：
  - 由 `.github/workflows/release-desktop.yml` 先校验版本、tag 和 updater signing secret，再执行校验与 release-only 构建；
  - macOS 构建 DMG 及签名更新包，Linux x86_64 与 aarch64 构建 AppImage 与 DEB，Windows x64 与 ARM64 各构建 NSIS EXE；
  - 校验通过后创建或更新 GitHub Release；
  - stable 版本继续把产物同步到公开 `wmasfoe/homebrew-tap` Release，并同步 tap cask、安装脚本和应用内更新 manifest；
  - desktop 发布成功后，workflow 会通过 `pnpm release:site` 自动触发官网 changelog 发布。
  - **不再随包携带本地推理运行时**：`llama-server` 与动态库由独立的 `release-local-ai-runtime.yml` 按需分发，用户开启本地推理后再下载，不会随桌面安装包静默分发；桌面端下载/验签由配套 PR #379（`feature/on-demand-local-ai-runtime`）实现，两个 PR 需一起合并/发布。
- **Web 发版（方案 A：Vercel CLI 预构建发布）**：
  - 核心入口为 `pnpm release:web`（`scripts/web/deploy-web.mjs`）；
  - `apps/web/vercel.json` 显式设置 `"git": { "deploymentEnabled": false }`，关闭 PR 合并与 push 触发的自动部署；
  - 本地运行直接通过 Vercel CLI 执行 `pull` -> `build --prod` -> `deploy --prebuilt` 极速上线生产环境；
  - **绝不创建 GitHub Release**，保持 GitHub Releases 页面专用于桌面客户端安装包，确保仓库主页 `Latest` 徽标永远锁定在桌面客户端；
  - 版本号与日志由 `apps/web/package.json` 与 `apps/web/CHANGELOG.md` 维护，官网更新记录页以多 Tab 独立呈现；
  - 若推送 `web-v*` 标签，CI 仅执行校验与 Vercel 备份部署，不生成 Release 压缩包。
- **uTools 发版（`utools-v*` tag）**：
  - 由 `.github/workflows/release-utools.yml` 触发，首发版本为 `0.1.0`；
  - 校验 package、源码/构建 plugin manifest 与 tag 版本完全一致，并拒绝包含开发地址或缺少关键文件的产物；
  - 上传 `inkpoint-utools-${version}.zip` 并创建 GitHub Release；
  - uTools 市场没有公开发布 API/CLI，版本说明、截图、提交审核仍由维护者在官方开发者工具中完成。
- **移动端（Android / iOS）不再发版**：
  - 已删除 `release-mobile.yml`、`build-ios-ipa.yml`、`mobile-ci.yml`，以及 `release:android*` / `release:ios*` 命令和对应的版本脚本；
  - 已发布的最后一个版本（Android 0.2.1、iOS 0.2.1）仍保留在 R2，`/inkpoint/android/...`、`/inkpoint/ios/<version>/...` 的直链继续可用，官网下载面板指向这两个版本；
  - 历史条目只靠线上 `releases.json` 保留：`sync-r2-releases-manifest.mjs` 不再从 git tag 或环境变量生成移动端条目，只把线上清单里已有的移动端条目原样带过去；
  - 需要新的安装包时在本机编译：`pnpm build:android`、`pnpm build:ios`（见 `scripts/mobile/`）。
- **官网部署**：
  - 唯一入口为 `pnpm release:site`（`scripts/site/deploy-site.mjs`）；
  - `apps/site/vercel.json` 显式设置 `"git": { "deploymentEnabled": false }`；
  - 承载主站首页、Next.js ISR 全平台版本分发中心（`/releases`）、更新日志（`/changelog`）等；
  - 对应主域名：`editor.jiaqi.im`（历史域名 `editor.justdev.cn` 自动重定向至此）。
- **全球边缘分发网关与 R2 存储（Cloudflare Worker）**：
  - 唯一入口为 `pnpm deploy:worker`（`infra/distribution-worker`）；
  - 负责各平台安装包大文件直连（`/inkpoint/desktop/...`、`/inkpoint/android/...`）、版本清单 API（`/api/inkpoint/releases`）、应用内自动更新清单（`/inkpoint/desktop/updater.json`）与静态目录预渲染；
  - 对应主域名：`download.jiaqi.im`（历史域名 `download.justdev.cn` 自动重定向至此）。

## 核心发版与部署命令速查

| 命令 | 对应脚本 / 目录 | 说明 |
| :--- | :--- | :--- |
| `pnpm release:desktop` | `scripts/release/publish-desktop.mjs` | 桌面端完整发版流程（版本更新、Changelog 写入、commit、`v*` tag 与 push，同时支持 `desktop-v*`） |
| `pnpm release:desktop:version` | `scripts/release/version-desktop.mjs` | 仅更新桌面端核心版本文件（desktop package, Tauri, Cargo；root package 固定为 `0.0.0` 容器占位）与 `apps/desktop/CHANGELOG.md` |
| `pnpm build:android` | `scripts/mobile/build-android-apk.mjs` | 本机编出 `dist-mobile/Inkpoint_<version>.apk`（Debug 签名，需 JDK 17 与 Android SDK） |
| `pnpm build:ios` | `scripts/mobile/build-ios-ipa.mjs` | 本机编出 `dist-mobile/Inkpoint-<version>-unsigned.ipa`（未签名，需 macOS 与 Xcode） |
| `pnpm release:web` | `scripts/web/deploy-web.mjs` | Web 端本地 Vercel CLI 预构建极速上线入口（对标 `release:site`） |
| `pnpm release:web:version` | `scripts/release/version-web.mjs` | 仅更新 Web 端版本文件与 `apps/web/CHANGELOG.md` |
| `pnpm deploy:web` | `scripts/web/deploy-web.mjs` | Web 端部署别名入口 |
| `pnpm release:site` | `scripts/site/deploy-site.mjs` | 官网 Vercel CLI 预构建发布入口（发布至 `editor.jiaqi.im`） |
| `pnpm deploy:worker` | `infra/distribution-worker` | Cloudflare Worker 边缘分发网关发布入口（发布至 `download.jiaqi.im`） |
| `pnpm dev:site` | `site` | 本地启动官网 Next.js 开发环境（端口 3000） |
| `pnpm dev:worker` | `infra/distribution-worker` | 本地启动 Cloudflare Worker 边缘网关调试环境（Wrangler） |

## 下载中心历史版本清单（`inkpoint/releases.json`）契约

下载中心的版本列表**不是**扫 R2 目录得到的，而是读 R2 里的预构建清单 `inkpoint/releases.json`；
Worker 优先用该清单，只有清单缺失/为空时才回退到 GitHub Releases API，最后才用仓库内置的
`infra/distribution-worker/src/fallback-releases.json`。清单由
`scripts/release/sync-r2-releases-manifest.mjs` 生成并在发版时 `--upload` 覆盖。

内置的 `fallback-releases.json` 只在**本机**跑上面的脚本时更新，发版 CI 不会把它写回仓库，
所以每次发版后它都会落后一版。它同时是 R2 与 GitHub 都不可用时 Worker 唯一的数据来源，
也是桌面端兜底版本号的来源（`releases/manifest.ts` 的 `latestFallbackDesktopVersion`）。
桌面发版后在本机执行一次 `node scripts/release/sync-r2-releases-manifest.mjs`，把更新后的文件随下一个 PR 提交。

因此有两个必须守住的契约：

1. **生成清单必须能读到 GitHub Releases**（桌面端条目唯一来源）：
   - CI 里必须把 `GITHUB_TOKEN` / `GH_TOKEN` 传给同步步骤（三个 workflow 的 R2 上传步骤已显式传入）。
     不带 token 时匿名调用 `api.github.com` 会被 **403 限流**；
   - 本地运行时脚本会用 `gh auth token` 兜底，未登录时同样会降级。
2. **任何降级都不得缩小历史**：
   - 历史桌面端条目会从「线上清单 ∪ 仓库 fallback」合并补齐（并清洗 `utools-v*` 这类非发行 tag 脏数据）；
   - 生成后有一道护栏 `evaluateReleaseHistoryShrink`：桌面端 / 移动端去重版本数少于基线时，
     **跳过写入与上传**并打印原因（线上清单保持原样）；确需主动下架版本时用
     `--allow-history-shrink` 或 `ALLOW_RELEASE_HISTORY_SHRINK=true` 显式放行。

### 事故复盘（2026-10-17：下载中心 desktop 只剩最新版）

- 现象：`/inkpoint/desktop/` 只列 `0.13.1`，但 R2 里的历史安装包都还在。
- 根因链：`release-desktop.yml` 的同步步骤未传 `GITHUB_TOKEN` → `api.github.com` 返回 **403** →
  脚本把「拉取失败」当成「历史上只有这些版本」（当时桌面端条目只来自 GitHub，且不合并历史）→
  仍以 `--upload` 覆写 R2 清单 → 桌面端条目归零，页面仅剩 Worker 从 `version.json` 补出的当前版本。
  证据：该次 Release Desktop App run 日志中 `GitHub API releases page 1 returned HTTP 403` +
  `✓ Fetched 0 releases from GitHub` + `✅ Successfully uploaded inkpoint/releases.json to R2!`。
- 已修：CI 传 token；桌面端历史合并；护栏 fail-closed；`fallback-releases.json` 重新生成（补齐 0.10.3–0.13.1）。

### 修复手册（清单被截断时）

```bash
# 1) 本地（已 gh auth login）重新生成清单：会打印护栏结论，历史不足会拒绝写盘
node scripts/release/sync-r2-releases-manifest.mjs

# 2) 确认条目数/版本范围正常后，再上传到 R2 并刷边缘缓存
node scripts/release/sync-r2-releases-manifest.mjs --upload
node scripts/release/purge-download-cache.mjs

# 3) 线上校验（应能看到完整历史，而不是 1 条桌面版本）
curl -s https://download.jiaqi.im/api/inkpoint/releases | head -c 400
```

### 应用内更新 manifest 契约（全平台）

- 客户端配置的清单查找顺序依次为 `https://downloads.jiaqi.im/inkpoint/desktop/updater.json`、
  `https://download.jiaqi.im/inkpoint/desktop/updater.json`、
  `https://raw.githubusercontent.com/wmasfoe/homebrew-tap/main/md-editor-latest.json`。
- `tauri-plugin-updater` 2.10.1 在清单请求失败或收到非成功状态时继续尝试下一项。HTTP 204 直接结束检查，
  响应 JSON 解码失败会直接报错。首份成功解析的发布清单用于版本和平台判断，清单版本偏旧或缺少当前平台时不会再查后续来源。
  下载失败与验签失败也不会触发 endpoint 切换。参见 [Tauri updater 2.10.1 源码](https://docs.rs/crate/tauri-plugin-updater/2.10.1/source/src/updater.rs)。
- `scripts/release/write-r2-updater-manifest.mjs` 生成 legacy R2 清单及 tap 备用清单，平台匹配规则在 `UPDATER_PLATFORMS`。
  tap 清单使用 tap 的 GitHub Release 资产链接。SDK 模式的下载域清单生成见 [桌面下载中心 SDK](./desktop_downloads_sdk.md)。
- 平台键遵循 tauri-plugin-updater 的查找顺序（先 `{os}-{arch}-{installer}`，再 `{os}-{arch}`）：
  - macOS：`darwin-aarch64`（+`-app`），产物 `*.app.tar.gz`；Intel 产物名需带 `x64`/`x86_64` 才会进 `darwin-x86_64`；
  - Windows x64 的 `windows-x86_64` 与 `windows-x86_64-nsis` 指向同一份 x64 更新包，保留同版本历史 x64 ZIP 优先级（`.nsis.zip`、`.zip`、NSIS EXE）；
  - Windows ARM64 的 `windows-aarch64` 与 `windows-aarch64-nsis` 只使用 `Inkpoint_<version>_arm64-setup.exe` 及其同名 `.sig`。下载平台为 `windows-arm64`，Windows x64 与 ARM64 确切文件名分别进入对应的版本清单和安装脚本；
  - Linux：`linux-{x86_64,aarch64}`（+`-appimage`）指向 AppImage，`linux-{x86_64,aarch64}-deb` 指向 deb。
    **deb 键必须存在**：否则 deb 安装的应用会落到裸键拿到 AppImage 字节，`dpkg -i` 失败。
- 只有「产物 + 同名 `.sig`」齐全的平台才写入清单。Linux job 的 artifact 上传必须包含 `*.AppImage.sig` / `*.deb.sig`，
  发布时同时保留内联签名和版本化的签名文件。直写和 SDK 的切换与预检见 [桌面下载中心 SDK](./desktop_downloads_sdk.md)。
- 新发版的 SDK、legacy 与 tap 清单生成步骤通过 `REQUIRED_UPDATER_PLATFORMS` 加入两条 Windows ARM64 键。legacy 在首次远端发布写入前，从仓库根目录运行 `write-r2-updater-manifest.mjs` 完成检查。生成器用当前 checkout 的 Tauri updater 公钥分别验证两个 Windows 更新包的同名签名。legacy R2 上传版本化安装包及其签名，tap 备用 manifest 引用 tap Release 的同名安装包。历史仅 x64 的发版依照原版资产和原 tag 的脚本恢复。
- PowerShell 安装脚本通过 Windows 的 `IsWow64Process2` 识别系统的原生架构，即使脚本运行在 x64 或 x86 模拟进程中。系统未提供该 API、架构不受支持，或旧版本没有 ARM64 安装包时，脚本会在下载前报告原因。
- 每次稳定版发布后，分别读取两个下载域的 `/inkpoint/desktop/updater.json`，确认都指向本次稳定版，且平台键、签名和对应的版本化包一致。
  包 URL 可以使用各自的域名，需核对实际指向的产物，并单独验证 tap 备用清单及其 GitHub Release 资产可用。
- 事故记录（2026-10-17）：旧查找只匹配 `*x64*.nsis.zip|*.zip` → Windows 自 0.12.x 起收不到应用内更新；
  （2026-11-08）Linux 签名早已生成但从未上传、也从未写入清单 → Linux 从未收到过应用内更新。

## 本地推理运行时按需分发（Local AI Runtime）

桌面安装包不再内置 llama.cpp 运行时（`llama-server` + 动态库 + `LICENSE.llama.cpp`），
改为由独立 workflow 构建/签名/发布，App 在用户明确开启本地推理后再按需下载，
下载源固定为 `https://download.jiaqi.im`（不向 UI 暴露任意第三方源）。
本仓库 PR #378 只负责分发侧（worker + 构建/发布脚本）；桌面端下载/验签由配套 PR #379
（`feature/on-demand-local-ai-runtime`）实现，两个 PR 必须一起合并/发布，避免桌面端本地推理断链。

### 发布物与公开契约

- 清单：`https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json`
- 签名：`https://download.jiaqi.im/inkpoint/ai/runtime/manifest.json.sig`
- 归档：`https://download.jiaqi.im/inkpoint/ai/runtime/<runtimeVersion>/<archiveName>`
- R2 key 与公开路径一一对应：`inkpoint/ai/runtime/manifest.json`、`inkpoint/ai/runtime/manifest.json.sig`、
  `inkpoint/ai/runtime/<runtimeVersion>/<archiveName>`。
- `runtimeVersion` 默认 `llama-b9789-r1`（对应 llama.cpp tag 默认 `b9789`），格式 `^[a-z0-9][a-z0-9.-]*$`；
  平台 key 固定为 `macos-aarch64`、`linux-x86_64`、`linux-aarch64`、`windows-x86_64`；
  归档名 `<runtimeVersion>-<platformKey>.tar.gz`。
- `manifest.json` 为 UTF-8 JSON：`schemaVersion: 1`、`runtimeVersion`、`llamaCppTag`、`cliContractVersion: 1`、
  `platforms.<platformKey>`（`archive`、`url`、`sizeBytes`、`sha256`、`files[]`）。`files[].path` 是归档根目录相对路径（正斜杠），
  归档条目必须正好是这些文件（全部在根目录，无目录项/额外文件/符号链接/硬链接）；
  `executable: true` 只能标在各平台 `llama-server`（Windows 为 `llama-server.exe`）上，且必须包含 `LICENSE.llama.cpp`。
- 清单与签名由既有共享 Tauri minisign 密钥签名：`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
  （与 updater 同一把密钥，公钥即 `tauri.conf.json` 的 `plugins.updater.pubkey`）。
  签名覆盖 `manifest.json` 的精确字节；`manifest.json.sig` 由 `tauri signer sign manifest.json` 产出。
  发布脚本签完后必须用 `tauri.conf.json` 的 App updater 公钥做 minisign 验签（含 key id、文件字节与 trusted comment 全局签名）；
  验签失败直接退出，不会进入上传步骤。
- 发布顺序与不可变归档：上传前先通过 Cloudflare R2 API 预检四个平台归档 key 是否已存在，
  任一目标归档已存在则拒绝发布并报错要求使用新的 `runtime_version`（归档 URL 不可变且长期缓存、不参与 purge，禁止同版本覆盖）。
  预检通过后按“四个平台归档全部成功上传 R2 → 最后上传 `manifest.json` 与 `manifest.json.sig`”顺序执行；
  本地校验或签名/预检任一失败都不会进入上传步骤。归档不可变不 purge，`scripts/release/purge-download-cache.mjs` 仅 purge 清单与签名两个可变 URL。
  job summary（“Local AI Runtime published”）仅在全部上传与 purge 成功后才写入；dry-run 与任何失败都不写。

### 构建与发布流程

- 唯一 workflow：`.github/workflows/release-local-ai-runtime.yml`（`workflow_dispatch` 输入 `runtime_version` 默认 `llama-b9789-r1`、
  `llama_cpp_tag` 默认 `b9789`、`publish` 布尔输入默认 `false`；`publish=false` 为 dry-run，四平台都构建校验并上传短期 artifact，但不签名、不传 R2；
  与桌面端 `v*` tag / `release-desktop.yml` 完全解耦，权限 `contents: read`）。
  同时支持 `pull_request` 按 `paths` 过滤触发（仅当改动涉及 `scripts/release/build-local-ai-runtime.mjs`、
  `publish-local-ai-runtime.mjs`、`local-ai-runtime-*.mjs`、`LICENSE.vc-runtime.txt`、本 workflow、`entitlements.plist`
  或 `tauri.conf.json` 时）：只在 Linux x64 / Linux arm64 / Windows x64 三个原生 runner 做 build-only 构建/校验并上传短期 artifact，
  不签名、不传 R2、不需要发布 secrets；macOS runtime 构建 job 带 `if: github.event_name == 'workflow_dispatch'`，
  不占 PR CI 的 macOS 槽位（PR 阶段 macOS 原生构建由本机原生验证覆盖，合入后可用 dry-run dispatch 验证四平台）。
  `publish` job 带 `if: github.event_name == 'workflow_dispatch' && inputs.publish == true && inputs.runtime_version != '' && inputs.llama_cpp_tag != ''`，
  仅在手动触发、显式开启 `publish` 且发布输入齐全时运行。
- 四个原生平台 job 并行构建并上传 artifact，均不设 `continue-on-error`，任一失败都不会发布：
  - `macos-latest`（校验 `uname -m == arm64`，仅 `workflow_dispatch`）→ `build-local-ai-runtime.mjs --platform macos-aarch64`
  - `ubuntu-22.04`（x86_64）→ `--platform linux-x86_64`
  - `ubuntu-24.04-arm`（aarch64）→ `--platform linux-aarch64`
  - `windows-latest`（AMD64）→ `--platform windows-x86_64`
- `publish` job 跑在 `ubuntu-latest`，`needs` 全部四个构建 job：下载 artifact → 运行
  `scripts/release/publish-local-ai-runtime.mjs` 校验四平台条目/归档完整性 → 组装确定性 `manifest.json` →
  用 `pnpm --filter @md-editor/desktop exec tauri signer sign manifest.json` 生成签名并用 `tauri.conf.json` updater 公钥验签 →
  预检四平台归档 R2 key 不存在 → `npx wrangler r2 object put <bucket>/<key> --file ... --remote` 先上传四个归档、再上传清单与签名 → 触发 purge → 写 job summary。
  secrets 沿用桌面发版：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_ZONE_ID`、`PURGE_TOKEN`、
  `R2_BUCKET_NAME`（默认 `inkpoint-releases`）、`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；
  缺失或命令失败会直接让发布 job 失败（不静默跳过）。
- 本地脚本用法：

```bash
# 在对应原生平台打包单个平台（默认当前 host；可用 --upstream-archive / --license-file 复用本地缓存）
node scripts/release/build-local-ai-runtime.mjs --platform macos-aarch64 --output-dir dist-local-ai-runtime
# 校验输入并生成 manifest.json（不签不上传）
node scripts/release/publish-local-ai-runtime.mjs --input-dir runtime-artifacts --output-dir dist-local-ai-runtime-publish --dry-run
```

### 原生平台校验与安全约束

- **确定性归档**：`scripts/release/local-ai-runtime-tar.mjs` 用纯 Node 写出固定 ustar 头 + gzip 的 `.tar.gz`
  （条目按路径代码单元排序、mtime/uid/gid=0、server 0755 其余 0644、根目录扁平、无目录/符号链接/硬链接），
  避免 Windows runner 路径/编码/时间戳差异，manifest 生成可复现；发布前会解包逐项比对 `files[].path/sizeBytes/sha256/executable` 与归档大小/SHA-256。
- **macOS (`macos-aarch64`)**：只允许在 macOS arm64 原生 runner 构建；从上游归档解析 `llama-server` 的 `otool -L` 传递闭包，
  只允许 `@rpath` / `@loader_path` / `@executable_path` 与系统库路径，符号链接解引用后以依赖引用名落盘。
  打包前对 server 与所有 dylib 执行 `codesign --force --sign - --options runtime --entitlements apps/desktop/src-tauri/entitlements.plist`
  并 `codesign --verify --strict`；签名后再次用 `otool -L` 校验闭包完整；清空 `DYLD_*` 且暂存目录 `chmod 555` 后执行
  `llama-server --version` 与 `llama-server --list-devices`。
- **Linux (`linux-x86_64` / `linux-aarch64`)**：只在对应原生架构 runner 构建；用 `readelf -d` / `objdump -p` 解析 DT_NEEDED 闭包，
  并额外收入全部运行时 dlopen 的 `libggml-cpu-*.so` 后端库，且把这些动态后端加入解析队列后继续递归 drain 其 DT_NEEDED 依赖
  （后端依赖 server 静态闭包之外的本地库也会被收入归档，缺依赖直接失败）。
  执行探针时自行把暂存目录前置到 `LD_LIBRARY_PATH`、目录只读后运行 `--version` 与 `--list-devices`；
  用 `readelf -V` / `objdump -T` 扫描最高 GLIBC 符号版本并记录，超基线直接失败停止发布：
  - `linux-x86_64` ≤ `GLIBC_2.35`（Ubuntu 22.04 基线）
  - `linux-aarch64` ≤ `GLIBC_2.39`（Ubuntu 24.04 基线）
- **Windows (`windows-x86_64`)**：纯 JS 解析 PE 导入表计算静态闭包，并收入全部 `ggml-cpu-*.dll` 动态后端 DLL；
  仅允许 Windows 系统 DLL 与显式随包提供的 VC++ 运行库，不允许静默依赖宿主已安装的 VC++ 运行库。
  上游 `llama-b9789-bin-win-cpu-x64.zip` 的 `llama-server.exe` 与全部 DLL 依赖 `MSVCP140.dll` / `VCRUNTIME140.dll` / `VCRUNTIME140_1.dll`，
  而 zip 自身不包含它们。构建脚本采用 Microsoft 支持的 **app-local 部署**：只从 runner 上 Visual C++ Redistributable 的
  **x64** `Microsoft.VC*.CRT` 目录（通过 `vswhere` 定位 Visual Studio 安装，目录父级必须名为 `x64`，绝不从 x86/其它架构取文件）
  原样复制这三个 DLL 到 runtime 归档根目录（`--vc-runtime-mode bundle` 为默认；收集不到会直接失败，也可显式传 `--vc-runtime-dir`）。
  同时生成 `LICENSE.vc-runtime.txt`（模板 `scripts/release/LICENSE.vc-runtime.txt`）并写入归档与 manifest：头部记录
  runtime 版本、llama.cpp tag、x64 redist 来源目录/`Microsoft.VC*.CRT`/MSVC redistributable 版本，以及三个 DLL 的
  `FileVersion`（由 runner 上 PowerShell 读取 `VersionInfo.FileVersion`）；归档与 manifest 逐文件列出并校验
  `sizeBytes`/`sha256`（包含 VC runtime DLL 与声明文件）。构建前会用导入表检查确认 `llama-server.exe` 与全部随包 DLL
  （含动态 CPU 后端与 VC runtime）的非系统导入闭包完全由随包 DLL 满足；随后在隔离的空临时目录、最小化 `PATH`
  （仅暂存目录 + `System32`）并移除 `VC*`/`VS*`/`INCLUDE`/`LIB`/SDK 环境变量的干净环境中执行
  `llama-server.exe --version` 与 `--list-devices`，避免借用 runner 已装运行库。`vcRuntimeMode=system` 仅作为显式覆写保留
  （不放宽默认 `bundle` 策略，且在日志记录宿主依赖）。
- 桌面 App 侧已移除随包 runtime：`apps/desktop/src-tauri/tauri.conf.json` 无 `externalBin`，
  `tauri.macos.conf.json` 仅保留 QuickLook appex 映射与 entitlements；`apps/desktop/src-tauri/binaries/` 不再提交 llama 文件，
  `prepare-llama-runtime.mjs` 已删除，`release-desktop.yml` / `build-desktop.yml` / `release-beta.yml` 均不再准备 llama sidecar 或设置相关 `LD_LIBRARY_PATH`。
- Worker 侧新增路由（`infra/distribution-worker/src/router/routes/local-ai-runtime.ts`，注册早于旧目录/下载路由）：
  `GET /inkpoint/ai/runtime/manifest.json` 与 `.sig` 读固定 R2 key 并短缓存（`max-age=60`，发版后 purge）；
  `GET /inkpoint/ai/runtime/<version>/<archive>` 严格校验版本与已知平台归档名，只读 R2 同路径，返回 `application/gzip`、
  不可变长缓存并支持 Range 206/416，缺失返回 404 JSON，不回源 GitHub、不代理任意 URL、不计入桌面下载统计；
  前缀下非法路径直接 404，不会串到历史 `/:app/:version/:filename` 路由。

## CI 拓扑与并行策略

两个入口 workflow 的分工与并行约束（改这里之前先读这一节，否则容易把已验证的工作重新串到关键路径上，
或者把尚未上传产物的构建 job 漏在发布门禁之外）。

### PR：`build-desktop.yml`

- 独立并行 job：`Lint & Format`、`Typecheck`、`Unit Tests`、`Rust Validation (macOS|Linux|Windows)`、`Release Script Tests (macOS)`、`Web Diagram E2E`、`Build Linux AppImage`。
- 桌面端浏览器 E2E 是 PR CI 的最长链路（曾占单 job 12m27s 中的 9m29s），因此拆成 `Browser E2E (1..N/N)` 的 Playwright `--shard` 分片并行 job；
  分片由 `matrix.shard` 列表决定，`--shard=<n>/${{ strategy.job-total }}` 自动跟随，失败时上传 `playwright-report-shard-<n>`（含 trace）。
- **PR CI 只有 2 个 macOS 槽位**：`Release Script Tests (macOS)`（只跑 `llama-runtime-bundle.test.mjs`，验证本地推理运行时打包契约、确定性归档 fixture、依赖闭包纯逻辑、桌面配置裁剪与独立 runtime workflow 门禁；不依赖仓库提交的二进制或真实下载，`otool`/`codesign`/只读探针等原生校验由 `release-local-ai-runtime.yml` 对应原生 job 执行）与
  `Rust Validation (macOS)`。其余 job 跑在 `ubuntu-latest`（`Build Linux AppImage` 用 `ubuntu-22.04`，
  `Rust Validation (Windows)` 用 `windows-latest`）。
  `ubuntu-24.04-arm` 不在 `build-desktop.yml` 的 PR CI 里（仅 `release-desktop.yml` 的 Linux ARM64 构建与按路径过滤的
  `release-local-ai-runtime.yml` 的 Linux arm64 runtime build-only 验证使用；macOS runtime 构建不进 PR 触发）。
  这么分的根因是 macOS runner 容量紧张：排队满 15m01s 会被 GitHub 直接取消，曾把 `Browser E2E` 与 `v0.28.1` 的发布打挂。
- 桌面端浏览器 E2E 现在跑在 `ubuntu-latest`（`vite --mode e2e` 的浏览器态，不需要 macOS 环境），
  所以 **E2E spec 里禁止硬编码 `Meta+…`**：统一用 `apps/desktop/e2e/editor-e2e-helpers.ts` 的 `MOD_KEY`，
  或用 `process.platform === "darwin" ? … : …` 分支（如 `Control+End` 到文末、`Control+y` 重做）。
  唯一例外是 `codemirror-menu-select-all.spec.ts`：它的 `beforeEach` 主动把 `navigator.platform` mock 成 `MacIntel`
  以加载 CM6 的 macOS keymap，所以那里必须继续用 `Meta+z`。
- 分片数保持 **3 片**不变（增减分片只需改 `matrix.shard` 列表）。
- `All Checks Passed` 是唯一的汇总门禁：它遍历 `needs` 里所有上游 job 的 `result`，
  **新增 job 只加到 `needs` 列表即可**，不需要再手写判断表达式（旧实现每加一个 job 就要改一次 shell 字符串，漏改会静默放行）。
  唯一允许 `skipped` 的是 `build-linux-appimage`（仅 `pull_request` 运行），且该容忍在 PR 事件上无效。

### 发版：`release-desktop.yml` / `release-beta.yml`

- 顺序：`verify` 与四个平台构建**并行** → `publish-*` 发布。两个 `publish-*` job 都跑在 `ubuntu-latest`：
  Tauri 更新包签名在各平台构建 job 内完成（当前 CI 构建并无 Apple 公证步骤），
  发布只是在 `ubuntu-latest` 上做 shell + node + `gh` + wrangler，没有 macOS 专属步骤。
  macOS 的 `shasum -a 256` 已换成 GNU `sha256sum`（输出格式一致）。
- `verify`（ubuntu）跑 JS 侧全量门禁（oxlint / prettier / structure / typecheck / `pnpm test`）。
  它存在的原因：tag 指向的 `chore(release): release x.y.z` 提交由发版脚本生成，**从未经过 PR CI**。
  **这个前提是这个取舍成立的基础**：如果有人直接在任意提交上打 `v*` tag（手糊 tag、cherry-pick 分支），
  `verify` 覆盖不到 darwin-only 的 `test:release` 断言（在 ubuntu 上按 `process.platform` 跳过），
  也不跑 `lint:rust` / `test:rust`（靠 PR CI 的三平台 `test-rust` matrix 与各平台真实构建）。
  那种情况下应该走完整本地门禁再打 tag。
  以前这段校验串在 `build-macos` 里跑（占该 job 24m27s 中的 9m22s，而 macOS 通常是最长链路），
  等于用已重复的校验阻塞不可逆的发布；抽成并行 job 后它的耗时被平台构建完全吸收。
- `publish-release` 必须 `needs` **全部**构建 job，包括 `build-linux-arm64`。
  `continue-on-error: true` 只表示「失败了不把 workflow 染红」，**不表示时序可以省**；
  job 级 `continue-on-error` 的失败对下游仍然报告 `needs.<job>.result == success` 且下游照常运行，
  所以 arm64 构建失败不会阻塞发布，但 arm64 未跑完就一定不会被发布。
  反过来，若把它从 `needs` 摘掉，它就成了独立节点：另外三个构建一完成就发布，
  `actions/download-artifact` 只能拿到已完成 job 的产物，Linux ARM64 安装包会被静默漏发（R2 / GitHub Release / tap 同时缺失），
  且发布 job 已结束、补跑也追不回来。
- **arm64 被取消（cancelled）时发布会被 skip**，这是有意的：`continue-on-error` 只吞 failure，不吞 cancelled。
  取消意味着该平台产物状态未知，宁可本次不发也不发一个不完整的全平台版本。
  代价是 arm64 runner 排队时也会把发布往后推（可接受：发版是人触发的，不是高频路径）。

## 合并 PR 后的线上部署决策矩阵

当一个 PR 合并入 `main` 分支后，维护者或 Agent 应先执行 `git checkout main && git pull`，并根据本次 PR 涉及的修改范围决定执行哪项上线命令：

1. **若修改了 `apps/site/` 目录**（如官网文案、Next.js ISR 版本中心 `/releases`、更新日志 UI、样式等）：
   - 执行：`pnpm release:site`
   - 验证：检查 `https://editor.jiaqi.im/` 是否正常生效。
2. **若修改了 `infra/distribution-worker/` 目录**（如分发网关路由、R2 代理策略、静态目录模板等）：
   - 执行：`pnpm deploy:worker`
   - 验证：检查 `https://download.jiaqi.im/` 是否正常生效。
3. **若同时修改了 `apps/site/` 和 `infra/distribution-worker/`**：
   - 先执行：`pnpm release:site`
   - 再执行：`pnpm deploy:worker`
4. **若修改了 `apps/web/` 目录**（Web 在线 Playground）：
   - 执行：`pnpm release:web`
   - 验证：检查 `https://editor.jiaqi.im/playground` 是否正常生效。
5. **若是桌面端客户端版本发布**：
   - 走标准客户端发布命令：`pnpm release:desktop`（由 GitHub Actions 构建多端二进制并自动同步至 R2 与公开 Tap）。
6. **移动端**：不再发版，也没有 CI。需要安装包时在本机执行 `pnpm build:android` / `pnpm build:ios`。

## Linux 双架构分发契约（amd64 / arm64）

- CI 产物命名（`release-desktop.yml`）：AppImage 为 `*_amd64.AppImage` / `*_aarch64.AppImage`，DEB 为 `*_amd64.deb` / `*_arm64.deb`；`x86_64.AppImage` 历史上从未存在，官网与脚本禁止构造该文件名。
- AppImageHub 目录项：AppImage 内必须有 `usr/share/metainfo/*.appdata.xml`（组件 id `dev.md_editor.app`，因为 AppStream 不允许 rDNS 中间段使用连字符；Tauri identifier 仍是 `dev.md-editor.app`。launchable 为 `Inkpoint.desktop`，`project_license` 为 `GPL-3.0-or-later`），不得打包 `libwayland-client.so.0`（由宿主提供），并在 linuxdeploy 打包时写入 `gh-releases-zsync|wmasfoe|md-editor|latest|Inkpoint_*_{amd64|aarch64}.AppImage.zsync`。`release-desktop.yml` 与 `release-beta.yml` 把同名 `.AppImage.zsync` 上传到该仓库的 GitHub Release（AppImageUpdate 的 `latest` 通道读的是这里，不是 R2 或 Homebrew tap）。排除库和 update information 都发生在签名之前；构建后不得再改写 AppImage 字节，否则 Tauri updater 的 minisign `.sig` 会失效。验收读取 ELF `.upd_info` 段和旁边的 `.zsync`，不执行 `--appimage-updateinformation`：CI 设置了 `APPIMAGE_EXTRACT_AND_RUN=1`，type2 runtime 会把该参数交给应用本身。Pull request 的 `Build Linux AppImage` 会跑 `pnpm build:linux`，手动矩阵仍然只在 `workflow_dispatch` 时构建。
- `version.json` 槽位：`linux_appimage` / `linux_deb` 固定为 x64，`linux_appimage_arm64` / `linux_deb_arm64` 固定为 ARM64，由 `update-r2-version-manifest.mjs` 按架构精确匹配写入（禁止取 readdir 首个命中）。
- latest 路由：`/desktop/linux/latest` 与 `/desktop/linux-deb/latest` 默认 x64；ARM 用户走 `/desktop/linux-arm64/latest` 与 `/desktop/linux-deb-arm64/latest`。Worker 绝不跨架构回退（同扩展名仅剩异架构包时才兜底）。
- 架构识别必须同时处理 `aarch64` 与 `arm64`（`aarch64` 不含 `arm64` 子串）：`router.ts` 的 `isArm64AssetName` / `isX64AssetName` 为唯一口径，`sync` 脚本与 manifest 脚本各自镜像该逻辑。
- 线上数据恢复：存量 `version.json` 的 x64 槽位可能指向 ARM 包，随下一次桌面发版重建 manifest 自动修复；紧急时可手动重跑 manifest 脚本并上传 R2。
- 宿主 coreutils 兼容：`ubuntu-latest`/`ubuntu-22.04`/`ubuntu-24.04-arm` 仍是 GNU coreutils，但 Ubuntu 25.10+ 把 `cp` 换成了 uutils coreutils。uutils 的 `cp --parents` 在处理绝对路径目录源时会丢掉 `--target-directory` 前缀，使得 linuxdeploy-plugin-gtk 的 `copy_tree` 把 `/usr/share/glib-2.0/schemas` 拷到自身并报 `are the same file`，整个 AppImage 打包中断。`scripts/release/appimage-catalog.mjs` 的 `prepareGnuCoreutilsShim()` 会检测这一点（读 `cp --version` 是否含 `uutils`），把同名 GNU 二进制（`gnucp`、`gnumkdir` …，即 Ubuntu 的 `gnu-coreutils` 包）软链到 `~/.cache/md-editor/gnu-coreutils-shim` 并前置到 `PATH`；宿主已是 GNU coreutils 时返回 `null`、完全不动 `PATH`。因此 Linux 本机构建只要求安装 `gnu-coreutils`，无需改 `cp` 系统默认项。
  - 候选 applet 必须自己报 `GNU coreutils` 版本横幅才入 shim：`/usr/bin` 里同一前缀还住着 `gnuplot`、`gnugo`、`gnuchess`，按前缀猜会把 `plot`/`go`/`chess` 顶到整条构建 PATH 最前面。
  - shim 目录每次构建重建（不是只增不减）：悬空软链在 PATH 上仍算命中，会吃掉同名命令。
  - 这条分支在 CI 里跑不到（三个 runner 镜像都还是 GNU coreutils），所以语义由 `appimage-catalog.test.mjs` 的端到端单测钉住：在一个 `cp` 自称 uutils 的假 PATH 上，shim 后 `cp --archive --parents` 必须把文件落到 AppDir 下。换 runner 镜像或 GitHub 弃用 `ubuntu-22.04` 时，这条单测就是回归闸门。

## 相关文件索引

- `.github/workflows/build-desktop.yml`: PR 和手动触发的跨平台校验构建入口。
- `.github/workflows/release-desktop.yml`: `v*` / `desktop-v*` tag 触发的桌面端 GitHub Release 和 Homebrew tap 同步入口。
- `.github/workflows/release-web.yml`: `web-v*` tag 触发的 Web 端 GitHub Release 与部署工作流。
- `.github/workflows/release-utools.yml`: uTools PR 构建产物和 `utools-v*` tag GitHub Release 工作流。
- `.github/workflows/release-beta.yml`: `beta` 分支 push 触发的桌面端 beta 预发布构建入口。
- `.github/workflows/release-local-ai-runtime.yml`: 本地推理运行时独立的四平台原生构建/签名/R2 发布 workflow（`workflow_dispatch` 默认 `publish=false` dry-run 验证四平台，显式 `publish=true` 才上传 R2；相关 PR 路径仅触发 Linux x64/arm64 + Windows x64 build-only 验证，不占 macOS PR 槽位）。
- `scripts/release/build-local-ai-runtime.mjs`: 单平台 llama.cpp 运行时最小闭包下载、原生校验（macOS 签名/闭包/只读探针、Linux GLIBC 基线、Windows PE 导入与 VC++ 运行库）与确定性 `.tar.gz`/平台 manifest 条目生成。
- `scripts/release/publish-local-ai-runtime.mjs`: 四平台条目校验、确定性 `manifest.json` 组装、Tauri CLI 签名 + App updater 公钥验签、不可变归档 R2 预检、按序上传 R2、缓存 purge 与成功后 job summary。
- `scripts/release/local-ai-runtime-contract.mjs` / `local-ai-runtime-tar.mjs` / `local-ai-runtime-package.mjs`: 运行时 URL/R2 key/manifest 契约、确定性 tar.gz 读写校验、平台依赖闭包与探针环境纯逻辑。
- `scripts/release/llama-runtime-bundle.test.mjs`: 运行时打包/分发契约回归测试（node 内置模块 + 合成 fixture，不依赖 committed 二进制或网络）。
- `scripts/release/LICENSE.vc-runtime.txt`: Windows 归档内 `LICENSE.vc-runtime.txt` 的 Microsoft Visual C++ Redistributable app-local 再分发声明正文模板；构建脚本在头部追加来源目录、版本与各 DLL FileVersion。
- `scripts/release/version-desktop.mjs`: 同步更新 desktop package、Tauri config、Cargo manifest 的版本号（root package 保持 `0.0.0` 容器占位），并更新 `apps/desktop/CHANGELOG.md`。
- `scripts/release/publish-desktop.mjs`: 交互式桌面端发版编排脚本。
- `scripts/release/version-web.mjs`: 更新 `apps/web/package.json` 与 `apps/web/CHANGELOG.md`。
- `scripts/release/publish-web.mjs`: 交互式 Web 端发版编排脚本。
- `scripts/release/deploy-web.mjs`: Web 端唯一 Vercel CLI 发布入口；由 `pnpm deploy:web` 触发。
- `scripts/release/validate-utools-release.mjs`: 校验 uTools 版本、tag、正式 manifest 和构建目录完整性。
- `scripts/mobile/build-android-apk.mjs`、`scripts/mobile/build-ios-ipa.mjs`: 本机编译 APK / 未签名 IPA。
- `scripts/release/changelog.mjs`: Changelog 解析与更新共享工具模块。
- `scripts/site/deploy-site.mjs`: 官网唯一 Vercel CLI 发布入口；由 `pnpm release:site` 触发。
- `apps/desktop/CHANGELOG.md`: 桌面端更新历史。
- `apps/web/CHANGELOG.md`: Web 在线端更新历史。
- `apps/utools/CHANGELOG.md`: uTools 插件更新历史。

## Sentry source map

桌面端运行时 release 来自 `sentryReleaseName()`（`apps/desktop/src/app/error-reporting/sentry-release.ts`），形如 `inkpoint@0.22.3`，**不设置 dist**。`@sentry/vite-plugin` 的 release 选项调用同一个函数，避免和 `Sentry.init({ release })` 漂移。组织默认 `lijiaqi`，项目默认 `inkpoint`。

只有会打进安装包的生产构建（`isShippableDesktopBuild`）且环境变量 `SENTRY_AUTH_TOKEN` 非空时，Vite 才把 `build.sourcemap` 设为 `hidden` 并挂上插件：插件注入 Debug ID、上传 source map，然后按 `sourcemaps.filesToDeleteAfterUpload`（`./dist/**/*.map`）删除映射。没有 token 时不挂插件，`sourcemap` 为 `false`，`vite build` 的 `dist` 里没有 `.map`。插件选项和 sourcemap 模式由 `desktopSentryVitePluginOptions` 与 `desktopSourcemapSetting` 提供。

`apps/desktop/package.json` 的 `build`（Tauri `beforeBuildCommand`）在 `vite build` 之后仍运行 `scripts/release/strip-sourcemaps.mjs`，删掉上传失败时可能留下的 `.map` 和 `sourceMappingURL`。Tauri 嵌入的是 `frontendDist: ../dist`，`bundle.resources` 为空，不会另带一份映射。`scripts/release/assert-no-sourcemaps.mjs` 在桌面构建、网页构建和各平台打包后失败退出，只要产物里还剩 map 或注释。Token 失效或 Sentry 不可用时，`warnSentryUploadFailure` 在 GitHub Actions 里输出 `::warning::`，本地则 `console.warn`，构建继续。macOS 正式版仍执行 `pnpm build:macos:release`（dmg 与 updater 各构建一次），上传次数不变。

Web 不启用 Sentry，也不生成 source map，但网页构建同样检查 `apps/web/dist`。

Token 只来自环境变量 `SENTRY_AUTH_TOKEN`。不要写入仓库，也不要使用会被插件自动读取的 `.env.sentry-build-plugin`（已在 `.gitignore`）。

## 必需 Secret

`md-editor` 仓库需要配置：
- `HOMEBREW_TAP_TOKEN`: 写入公开 `wmasfoe/homebrew-tap` 的 cask 文件、安装脚本、updater manifest。
- `TAURI_SIGNING_PRIVATE_KEY`: 签名应用内更新包。
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: 仅当私钥设置了密码时需要。
- `VERCEL_TOKEN`: 官网 CLI 部署。
- `VERCEL_ORG_ID`: 官网目标 Org ID。
- `VERCEL_PROJECT_ID`: 官网目标 Project ID。
- `SENTRY_AUTH_TOKEN`: **Secret**（Settings → Secrets and variables → Actions → Secrets）。按 [Sentry 权限文档](https://docs.sentry.io/api/permissions/)，上传 source map 的 token 需要 `project:releases` 和 `org:read`（`sentry-cli` 管理 release 时，`project:releases` 之外还要 `org:read`）。Vite 插件文档也接受 Organization auth token，或带 Project: Read & Write 与 Release: Admin 的 personal token。只在发版打包步骤里注入：`.github/workflows/release-desktop.yml`（macOS、Linux x64、Linux aarch64、Windows）和 `.github/workflows/release-beta.yml`（macOS、Linux x64、Windows）。这些步骤会先跑 `scripts/release/note-sentry-auth.mjs`。正式版 `release-desktop.yml` 带 `--require`：secret 缺失或只有空白时退出码 1，发版停止。Beta `release-beta.yml` 不带该参数，secret 为空时只警告并继续。`.github/workflows/build-desktop.yml` 的 PR Linux AppImage 与手动多平台构建不注入 token，只跑 strip 和 assert。未配置时跳过上传。创建入口：`https://sentry.io/orgredirect/organizations/lijiaqi/settings/auth-tokens/`。

可选 Variables（Settings → Secrets and variables → Actions → Variables），不配则用代码里的默认值：
- `SENTRY_ORG`: 默认 `lijiaqi`。
- `SENTRY_PROJECT`: 默认 `inkpoint`。
