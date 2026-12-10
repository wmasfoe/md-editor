# Release Workflow

本文记录当前桌面端（macOS / Linux / Windows）、Web 在线端（Playground）、uTools 插件与官网（Site）的发版、GitHub Release 和持续交付流程，供后续 agent 维护自动化时查询。

## 目标与路由契约

- **PR**：由 `.github/workflows/build-desktop.yml`、`build-site.yml` 与 `release-utools.yml` 执行各自范围的 lint、typecheck、test、构建或版本一致性校验；uTools workflow 会保留短期发布目录产物。
- **Desktop 发版（`v*` tag）**：
  - 由 `.github/workflows/release-desktop.yml` 先校验版本、tag 和 updater signing secret，再执行校验与 release-only 构建；
  - macOS 构建 DMG 及 signed updater artifact，Linux 构建 AppImage 与 DEB，Windows 构建 NSIS EXE；
  - 校验通过后创建或更新 GitHub Release；
  - stable 版本继续把产物同步到公开 `wmasfoe/homebrew-tap` Release，并同步 tap cask、安装脚本和应用内更新 manifest；
  - desktop 发布成功后，workflow 会通过 `pnpm release:site` 自动触发官网 changelog 发布。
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
  - 历史条目只靠 Worker 的历史链路保留（R2 `releases.json` 与内置兜底快照），发布记录里没有移动端条目，也不会被桌面发版删除；
  - 需要新的安装包时在本机编译：`pnpm build:android`、`pnpm build:ios`（见 `scripts/mobile/`）。
- **官网部署**：
  - 唯一入口为 `pnpm release:site`（`scripts/site/deploy-site.mjs`）；
  - `apps/site/vercel.json` 显式设置 `"git": { "deploymentEnabled": false }`；
  - 承载主站首页、Next.js ISR 全平台版本分发中心（`/releases`）、更新日志（`/changelog`）等；
  - 对应主域名：`editor.jiaqi.im`（历史域名 `editor.justdev.cn` 自动重定向至此）。
- **全球边缘分发网关与 R2 存储（Cloudflare Worker，已独立仓库）**：
  - 代码与部署入口在独立仓库 [wmasfoe/downloads](https://github.com/wmasfoe/downloads)（`apps/worker`），本仓不再包含 Worker 源码与 `deploy:worker` 命令；
  - 本仓只负责「构建产物 → 调用其 GitHub Action 发布」（`release-desktop.yml` 的 `Stage download center assets` + `Publish to download center` 两步）；
  - 负责各平台安装包大文件直连（`/inkpoint/desktop/...`、`/inkpoint/android/...`）、版本清单 API（`/api/inkpoint/releases`）、应用内自动更新检查（`/desktop/updater.json`）；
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
| `pnpm dev:site` | `site` | 本地启动官网 Next.js 开发环境（端口 3000） |

## 下载中心（独立仓库 `wmasfoe/downloads`）

版本列表的事实来源是**发布记录**（D1 的 `releases` / `release_assets`），不再是「扫描 R2 目录」或
「猜 GitHub Release tag」。发版流程分三步：

1. `POST /api/publish/:app/releases` 登记版本并拿到每个文件的 **R2 预签名直传 URL**；
2. CI 直接 `PUT` 到 R2 —— 字节不经过 Worker（Worker 入站请求体上限 100MB，AppImage 已 92MB）；
3. `POST .../complete` 核对对象确实落盘、记录真实大小与 sha256、把版本置为 `published` 并清边缘缓存。

提交发布时，`updater.json` / `install.sh` / `install.ps1` 会被复制到 `${app}/desktop/` 固定地址，
且**只在该版本是当前最新稳定版时**执行——补发旧版本不会把线上更新清单改回去。

### 为什么废弃「脚本拼清单」

2026-10-17 事故：`release-desktop.yml` 的同步步骤没传 `GITHUB_TOKEN` → `api.github.com` 403 →
同步脚本把「拉取失败」当成「历史上只有这些版本」，仍以 `--upload` 覆写 R2 清单 → 下载页只剩
最新一个桌面版本。根因是**清单数据靠运行时猜测拼装**，任何上游抖动都会变成数据损坏。

记录驱动之后这条链路消失：`sync-r2-releases-manifest.mjs`、`update-r2-version-manifest.mjs` 与其
测试已随 Worker 一起迁出并删除；发版失败最坏情况是「这一版没发布」，而不是「历史被清空」。

存量版本（0.21.x 及更早）仍由 Worker 的历史链路兜底：R2 `releases.json` → GitHub Release API →
`wmasfoe/downloads` 仓库内置的 `apps/worker/src/fallback-releases.json`。新版本一律走发布记录，
不要往历史链路里再加启发式规则。

### 出现异常时怎么查

```bash
# 1) 看线上清单是否包含刚发的版本
curl -s https://download.jiaqi.im/api/inkpoint/releases | head -c 400

# 2) 看某个版本的发布记录（需要发布令牌）
curl -s -H "Authorization: Bearer $DOWNLOAD_CENTER_TOKEN" \
  "https://download.jiaqi.im/api/publish/inkpoint/releases/<releaseId>"

# 3) 清单仍在返回旧版本 → 清边缘缓存
curl -s -X POST -H "Authorization: Bearer $DOWNLOAD_CENTER_TOKEN" \
  https://download.jiaqi.im/api/publish/inkpoint/purge
```

需要刷新内置兜底快照时，在 `wmasfoe/downloads` 仓库执行
`node apps/worker/scripts/refresh-fallback.mjs --app inkpoint` 并提交结果。

### 应用内更新 manifest 契约（全平台）

- 唯一生成器：`scripts/release/write-r2-updater-manifest.mjs`。R2 `inkpoint/desktop/updater.json` 与
  tap `md-editor-latest.json`（客户端第二 endpoint）由同一次调用生成，平台条目一致，只是下载地址前缀不同；
  平台匹配规则集中在该脚本的 `UPDATER_PLATFORMS`，新增平台只改这一处。
- 平台键遵循 tauri-plugin-updater 的查找顺序（先 `{os}-{arch}-{installer}`，再 `{os}-{arch}`）：
  - macOS：`darwin-aarch64`（+`-app`），产物 `*.app.tar.gz`；Intel 产物名需带 `x64`/`x86_64` 才会进 `darwin-x86_64`；
  - Windows：`windows-x86_64`（+`-nsis`），产物按 `.nsis.zip` → `*.zip` → `*-x64-setup.exe` 优先级解析；
  - Linux：`linux-{x86_64,aarch64}`（+`-appimage`）指向 AppImage，`linux-{x86_64,aarch64}-deb` 指向 deb。
    **deb 键必须存在**：否则 deb 安装的应用会落到裸键拿到 AppImage 字节，`dpkg -i` 失败。
- 只有「产物 + 同名 `.sig`」齐全的平台才写入清单。Linux job 的 artifact 上传必须包含 `*.AppImage.sig` / `*.deb.sig`
  （签名在 manifest 里内联，不需要上传到 R2）。
- 校验：`curl -s https://download.jiaqi.im/inkpoint/desktop/updater.json | jq '.platforms | keys'`。
- 事故记录（2026-10-17）：旧查找只匹配 `*x64*.nsis.zip|*.zip` → Windows 自 0.12.x 起收不到应用内更新；
  （2026-11-08）Linux 签名早已生成但从未上传、也从未写入清单 → Linux 从未收到过应用内更新。

## CI 拓扑与并行策略

两个入口 workflow 的分工与并行约束（改这里之前先读这一节，否则容易把已验证的工作重新串到关键路径上，
或者把尚未上传产物的构建 job 漏在发布门禁之外）。

### PR：`build-desktop.yml`

- 独立并行 job：`Lint & Format`、`Typecheck`、`Unit Tests`、`Rust Validation (macOS|Linux|Windows)`、`Release Script Tests (macOS)`、`Web Diagram E2E`、`Build Linux AppImage`。
- 桌面端浏览器 E2E 是 PR CI 的最长链路（曾占单 job 12m27s 中的 9m29s），因此拆成 `Browser E2E (1..N/N)` 的 Playwright `--shard` 分片并行 job；
  分片由 `matrix.shard` 列表决定，`--shard=<n>/${{ strategy.job-total }}` 自动跟随，失败时上传 `playwright-report-shard-<n>`（含 trace）。
- **PR CI 只有 2 个 macOS 槽位**：`Release Script Tests (macOS)`（只跑 `llama-runtime-bundle.test.mjs`，因为它依赖 `otool`/`codesign`）与
  `Rust Validation (macOS)`。其余 job 跑在 `ubuntu-latest`（`Build Linux AppImage` 用 `ubuntu-22.04`，
  `Rust Validation (Windows)` 用 `windows-latest`）。
  `ubuntu-24.04-arm` 只出现在 `release-desktop.yml` 的 Linux ARM64 构建里，PR CI 不用。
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
2. **若修改了下载中心（Worker / 发布 API）**：
   - 本仓没有 Worker 代码；改动在独立仓库 `wmasfoe/downloads` 提 PR，合并到 `main` 后由该仓库的
     `Deploy worker` workflow 自动执行 D1 迁移 + `wrangler deploy`；
   - 验证：检查 `https://download.jiaqi.im/` 与 `https://download.jiaqi.im/api/inkpoint/version.json`。
3. **若修改了 `apps/web/` 目录**（Web 在线 Playground）：
   - 执行：`pnpm release:web`
   - 验证：检查 `https://editor.jiaqi.im/playground` 是否正常生效。
4. **若是桌面端客户端版本发布**：
   - 走标准客户端发布命令：`pnpm release:desktop`（由 GitHub Actions 构建多端二进制并自动同步至 R2 与公开 Tap）。
5. **移动端**：不再发版，也没有 CI。需要安装包时在本机执行 `pnpm build:android` / `pnpm build:ios`。

## Linux 双架构分发契约（amd64 / arm64）

- CI 产物命名（`release-desktop.yml`）：AppImage 为 `*_amd64.AppImage` / `*_aarch64.AppImage`，DEB 为 `*_amd64.deb` / `*_arm64.deb`；`x86_64.AppImage` 历史上从未存在，官网与脚本禁止构造该文件名。
- AppImageHub 目录项：AppImage 内必须有 `usr/share/metainfo/*.appdata.xml`（组件 id `dev.md_editor.app`，因为 AppStream 不允许 rDNS 中间段使用连字符；Tauri identifier 仍是 `dev.md-editor.app`。launchable 为 `Inkpoint.desktop`，`project_license` 为 `GPL-3.0-or-later`），不得打包 `libwayland-client.so.0`（由宿主提供），并在 linuxdeploy 打包时写入 `gh-releases-zsync|wmasfoe|md-editor|latest|Inkpoint_*_{amd64|aarch64}.AppImage.zsync`。`release-desktop.yml` 与 `release-beta.yml` 把同名 `.AppImage.zsync` 上传到该仓库的 GitHub Release（AppImageUpdate 的 `latest` 通道读的是这里，不是 R2 或 Homebrew tap）。排除库和 update information 都发生在签名之前；构建后不得再改写 AppImage 字节，否则 Tauri updater 的 minisign `.sig` 会失效。验收读取 ELF `.upd_info` 段和旁边的 `.zsync`，不执行 `--appimage-updateinformation`：CI 设置了 `APPIMAGE_EXTRACT_AND_RUN=1`，type2 runtime 会把该参数交给应用本身。Pull request 的 `Build Linux AppImage` 会跑 `pnpm build:linux`，手动矩阵仍然只在 `workflow_dispatch` 时构建。
- `version.json` 槽位：`linux_appimage` / `linux_deb` 固定为 x64，`linux_appimage_arm64` / `linux_deb_arm64` 固定为 ARM64；下载中心按发布记录里的 `platform` + `arch` 精确匹配写入（架构判定唯一口径是 `@inkpoint/downloads-contract` 的 `classifyAssetFile`）。
- latest 路由：`/desktop/linux/latest` 与 `/desktop/linux-deb/latest` 默认 x64；ARM 用户走 `/desktop/linux-arm64/latest` 与 `/desktop/linux-deb-arm64/latest`。Worker 绝不跨架构回退（同扩展名仅剩异架构包时才兜底）。
- 架构识别必须同时处理 `aarch64` 与 `arm64`（`aarch64` 不含 `arm64` 子串）：唯一口径在独立仓库的 `packages/contract/src/platform.ts`，上传侧与展示侧共用同一份实现。
- 线上数据恢复：存量 `version.json` 的 x64 槽位可能指向 ARM 包，随下一次桌面发版（记录驱动重建清单）自动修复。

## 相关文件索引

- `.github/workflows/build-desktop.yml`: PR 和手动触发的跨平台校验构建入口。
- `.github/workflows/release-desktop.yml`: `v*` / `desktop-v*` tag 触发的桌面端 GitHub Release 和 Homebrew tap 同步入口。
- `.github/workflows/release-web.yml`: `web-v*` tag 触发的 Web 端 GitHub Release 与部署工作流。
- `.github/workflows/release-utools.yml`: uTools PR 构建产物和 `utools-v*` tag GitHub Release 工作流。
- `.github/workflows/release-beta.yml`: `beta` 分支 push 触发的桌面端 beta 预发布构建入口。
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
