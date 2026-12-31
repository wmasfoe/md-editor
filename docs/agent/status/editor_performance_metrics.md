# 编辑器性能指标采样工具与记录

用途：沉淀一套**可复用、机器可读、可对比直接上游**的编辑器性能测量工具与实测记录。工具只做测量、测试与文档，不修改产品逻辑，不修改既有检查/阈值，不引入网络、下载、安装或插件管理。

- 工具目录：`scripts/performance/`
- 命令行入口：`node scripts/performance/measure.mjs`（根脚本：`pnpm perf:metrics`）
- 工具单测：`node --test scripts/performance/*.test.mjs`（根脚本：`pnpm test:performance`，已串入 `pnpm test`）

## 1. 测量口径

所有数值以最终 JSON 为准；终端摘要只用于快速浏览。

| 维度 | 字段 | 口径 |
| --- | --- | --- |
| 固定工具链 | `toolchain` | 记录 Node、pnpm（声明与执行）、Playwright、Chromium、Vite、TypeScript、React、CodeMirror/Lezer、Rust、`pnpm-lock.yaml` SHA-256；对比两份结果时校验这些字段并写入 `comparison.sameToolchain`。 |
| 直接上游 | `target.git` | 当前提交、分支、脏工作区、`origin/main` 提交（可改 `--upstream-ref`）与相对上游的改动文件列表。 |
| 静态启动 JS（Web） | `static.web.startupJs` | `index.html` 的 module script / modulepreload 种子，加上其文件内的静态相对 `import`/`export ... from`（排除动态 `import()`）；输出文件列表、原始字节、gzip 字节。 |
| 静态启动 JS（桌面端） | `static.desktop.bundleProbe.report.bootJavaScriptGzipBytes` | 调用既有 `apps/desktop/scripts/code-language-bundle-probe.mjs`，沿用其 Rollup 启动图口径与既有 3% headroom 预算判定；本工具只记录结果，不改基线/阈值。 |
| 全量 JS / CSS / 字体 / 图片等 | `static.{web,desktop}.dist.categories` | 递归扫描生产 dist 的全部文件，按 `js` / `css` / `fonts` / `images` / `html` / `other` 汇总文件数、原始字节与默认 gzip 字节。 |
| 字体 CSS | `static.*.dist.fontCss` | 包含 `@font-face` 的 CSS 文件列表、规则数、字节/gzip，以及字体资源文件数与原始字节。 |
| 真实冷启动到可编辑 | `browser.startup.conditions.*.samples[].editableAtMs` | 生产构建在真实 Chromium 中，从导航开始（页面 `performance.now()` 原点）到 `.cm-content[contenteditable=true]` 出现的页面内探针时间；同时记录 Navigation Timing 与 paint。 |
| 冷 / 暖 / 延迟注入（启动） | `browser.startup.conditions.{cold,warm,cold-latency,warm-latency}` | `cold` 为全新浏览器上下文；`warm` 为同上下文热缓存重载（先预热一次不计入）；`*-latency` 用 CDP `Network.emulateNetworkConditions` 注入 `--latency-ms`（默认 150ms）。测量静态服务器对文本资源启用 gzip、`index.html` no-cache、hashed assets immutable。 |
| 去重请求 | `browser.startup...requests` | 同时保留 Playwright 网络事件的总请求数、按完整 URL 去重后的唯一请求数、重复请求数与重复 URL 列表、按资源类型计数、请求/响应字节，以及 Resource Timing 的去重资源数、transfer/encoded/decoded 字节与 initiator 分类。 |
| 真实输入 p50/p95 | `browser.interaction.fixtures.<doc>.conditions.<cond>.positions.<pos>.eventToFrameMs` | 生产浏览器中真实键盘输入（可打印 ASCII 用 `keyboard.type`，CJK/emoji 用 `keyboard.insertText` 模拟 IME 提交）：`input` 事件 `timeStamp` 到其后第一个 `requestAnimationFrame` 回调实际执行时刻的延迟，nearest-rank p50/p95；同时记录同步处理耗时 `handlerMs`。 |
| 首 / 中 / 尾位置 | `positions.{start,middle,end}` | 首：`Ctrl/Cmd+Home` 后到首行行尾（首个块内容内）；中：滚动 `.cm-scroller` 到一半后点击视口中部可见的非空内容行；尾：`Ctrl/Cmd+End`。每个位置记录选中行文本/类名、滚动位置等证据。 |
| 文档规模 | `browser.interaction.fixtures.*` | `short` 短文；`mixed-3k` 约 3,140 行的混合中英日文/emoji/列表/代码块/表格文档；`mixed-long` 约 6,280 行（长于 3k）。每次由固定生成器重建，确定性无随机。 |
| 慢帧 | `positions.*.frames.slowFrameCount` 等 | 输入窗口内相邻 rAF 回调间隔统计（p50/p95/max）与 >50ms 的慢帧数量；另记录 `longtask` 数量与耗时。阈值只用于统计标记，不是门禁。 |
| 冷 / 暖 / 延迟注入（输入） | `conditions.{warm,cold,cpu4x}` | `warm`：加载后等待 `--settle-ms` 再测首/中/尾；`cold`：可编辑信号出现后立即在开头输入（不等待预热）；`cpu4x`：CDP `Emulation.setCPUThrottlingRate(4)` 模拟慢设备后测首/中/尾（交互侧延迟注入）。 |
| 滚动帧 | `conditions.*.scroll.frames` | 每个文档按既有 S6 方式滚动 30 次并采集 rAF 间隔与慢帧（附带证据）。 |
| 原生安装包与安装目录 | `native.results[]` | 按 `<platform>/<arch>=<path>` 传入的安装包文件实际字节；安装目录递归统计普通文件字节、实际占用块、文件/目录/符号链接数（不跟随符号链接）。未传入或路径不存在的目标在 `native.missingTargets` 与 `status: missing/partial` 中显式标记，不当作 0。 |
| 差值 | `comparison.deltas` | `--compare <baseline.json>` 时对两份结果的标量数值输出 `current` / `baseline` / `delta` / `percent` / `status`；数组样本不逐项求差。 |

## 2. 运行方式

### 2.1 本机/通用流程（不新增下载）

```sh
# 使用仓库锁定的 Node 24.15.0 与 pnpm 11.6.0；依赖已在本地 store 时用 --offline
export PATH=/tmp/pnpm11-bin:/home/ikun/.nvm/versions/node/v24.15.0/bin:$PATH

# 生产构建（沿用现有脚本；桌面端只做 Vite 构建，不触发 macOS QuickLook）
env -u SENTRY_AUTH_TOKEN pnpm build:web
env -u SENTRY_AUTH_TOKEN pnpm --filter @md-editor/desktop exec vite build

# 测量当前分支（显式指定本机已有 Chromium，避免下载）
node scripts/performance/measure.mjs \
  --out scratch/performance/current.json \
  --chromium-executable /home/ikun/.hermes/tools/chromium-1254/chrome-linux64/chrome

# 如需原生安装包/安装目录（路径由调用方传入；缺失会显式标记）
node scripts/performance/measure.mjs \
  --native-installer linux/x64=/path/to/Inkpoint.AppImage \
  --native-install-dir linux/x64=/path/to/extracted-install \
  --out scratch/performance/current-native.json
```

浏览器测量要求当前机器有可用的 Chromium/Chrome：工具默认使用 Playwright 自带的 Chromium，也可用 `--chromium-executable` 或环境变量 `PERF_CHROMIUM_EXECUTABLE` 指定已有二进制；**不会自动下载或安装浏览器**。

### 2.2 对比直接上游（同一固定工具链）

```sh
# 1) 在临时目录检出直接上游 origin/main 并离线安装依赖（不改当前分支）
git worktree add --detach /tmp/md-editor-upstream-perf origin/main
(cd /tmp/md-editor-upstream-perf && pnpm install --offline --frozen-lockfile \
  && env -u SENTRY_AUTH_TOKEN pnpm build:web \
  && env -u SENTRY_AUTH_TOKEN pnpm --filter @md-editor/desktop exec vite build \
  && env -u SENTRY_AUTH_TOKEN node apps/desktop/scripts/code-language-bundle-probe.mjs \
       > /tmp/md-editor-upstream-bundle.out)

# 2) 用同一份测量脚本与同一 Chromium 测上游（--repo-root 指定被测 checkout）
node scripts/performance/measure.mjs \
  --repo-root /tmp/md-editor-upstream-perf \
  --dist-web apps/web/dist \
  --dist-desktop apps/desktop/dist \
  --bundle-probe-output /tmp/md-editor-upstream-bundle.out \
  --label upstream \
  --out scratch/performance/upstream.json \
  --chromium-executable /home/ikun/.hermes/tools/chromium-1254/chrome-linux64/chrome

# 3) 测当前分支并与上游结果计算差值
node scripts/performance/measure.mjs \
  --label current \
  --compare scratch/performance/upstream.json \
  --out scratch/performance/current-vs-upstream.json \
  --chromium-executable /home/ikun/.hermes/tools/chromium-1254/chrome-linux64/chrome

# 4) 清理临时上游 worktree（经核实无残留）
git worktree remove --force /tmp/md-editor-upstream-perf
rm -f /tmp/md-editor-upstream-bundle.out
```

采样前需与并行任务（例如译文任务）错开 CPU 负载；本机实测建议先看 `uptime` 的 load average 与其它高 CPU 进程，避免把共享机器负载误记成编辑器性能。采样期间工具启动的 Chromium 与本地静态服务器都在 `finally` 中关闭；上游临时 worktree、临时安装目录与构建产物在测量后清理，不触碰正式版用户数据（`~/.local/share/md-editor/`）或其它任务仍在使用的副本。

### 2.3 macOS 复测命令（本机未执行，标为待验收）

```sh
# 在 Mac 上、当前分支的独立 worktree 中执行；不触碰 /Applications 正式版与用户数据
# 依赖：Node 24.15.0、pnpm 11.6.0、Playwright Chromium 已安装，或改用已有 Chrome 路径
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
env -u SENTRY_AUTH_TOKEN pnpm build:web
env -u SENTRY_AUTH_TOKEN pnpm --filter @md-editor/desktop exec vite build

node scripts/performance/measure.mjs \
  --label current-mac \
  --chromium-executable "$CHROME" \
  --startup-conditions cold,warm,cold-latency \
  --startup-samples 3 \
  --interaction-conditions warm,cold,cpu4x \
  --native-installer "darwin/arm64=/path/to/Inkpoint_<version>_aarch64.dmg" \
  --native-install-dir "darwin/arm64=/path/to/Inkpoint.app" \
  --out scratch/performance/mac-current.json

# 上游对比：按 2.2 的流程 checkout origin/main 到临时 worktree，构建并用
# --repo-root 指向临时 worktree、--compare scratch/performance/mac-upstream.json 重新测量当前分支。
```

## 3. 本机实测结果（Ubuntu）

> 采样说明：以下数值来自同一固定工具链、同一台 Ubuntu 主机上对「当前分支」与「直接上游 `origin/main`」分别构建后的正式采样；采样时上游为提交 `976447640634a2181efd49769f9ddcbc3b9fa38d`，当前分支只有测量工具、测试、文档和脚本入口改动，产品代码与上游一致。采样结束后 #446（仅 CI 工作流与 docs-only 分类脚本）合入 `main`（`aa52a017`），分支已同步该提交，产品构建与浏览器测量结果不受影响。JSON 中 `target.git.dirty=true` 是因为采样时工具改动尚未提交；提交后分支相对 `main` 的差异仅为这些非产品文件。

### 3.1 环境与采样窗口

| 项 | 值 |
| --- | --- |
| 主机 | Ubuntu Linux 7.3.0-15-generic，x64，Intel Core i5-8300H（8 逻辑核），16 GiB 内存 |
| 固定工具链 | Node v24.15.0、pnpm 11.6.0、Playwright 1.65.0、Chromium 158.0.8127.88（本机已有 `/home/ikun/.hermes/tools/chromium-1254/chrome-linux64/chrome`）、Vite 6.4.3、TypeScript 5.9.3、React 19.2.7、`@codemirror/state` 6.7.6、`@codemirror/view` 6.43.15、`@lezer/markdown` 1.8.0、rustc/cargo 1.99.1；lockfile SHA-256 `7467f5e76b4a5310f5b2c7a8888245f6a6bae96a83d6a160bdeca93bc2c8bd08` |
| 互斥与负载 | 通过 `/tmp/inkpoint-perf-97644764.lock` 独占窗口；最终采样于 13:20:27 获得锁（load1=0.93，CPU idle 96%–98%）；上游采样 13:20:37–13:22:35（load1 0.86→1.95），当前分支采样 13:22:35–13:24:57（load1 1.95→1.75）；两段均正常完成，无需异常重测并已立即释放锁 |
| 构建 | 两端均在同一锁内依次构建 `pnpm build:web` 与 `pnpm --filter @md-editor/desktop exec vite build`；上游额外运行既有 `node apps/desktop/scripts/code-language-bundle-probe.mjs`（输出经 `--bundle-probe-output` 传入测量工具） |
| 重测记录 | 修复工具对缓存响应负数 `responseBodySize` 的钳制后，重新完成上述两端全量采样；此前高负载/旧版本冒烟值全部弃用，不进入本表 |
| 清理 | 上游临时 worktree、生成的 Linux deb、解包目录、target 构建产物与本地静态服务器/Chromium 均在结束后清理并核实无残留；未触碰 `~/.local/share/md-editor/` 正式版与用户数据 |

### 3.2 静态启动 JS 与全量资源

Web 生产构建（`apps/web/dist`，base `/playground/`）：

| 指标 | 文件数 | 原始字节 | gzip 字节 |
| --- | ---: | ---: | ---: |
| 静态启动 JS（module script + modulepreload + 静态 import） | 2 | 197,475 | 62,118 |
| 全量 JS（含懒加载 chunk） | 95 | 6,690,609 | 2,043,123 |
| 全量 CSS | 3 | 83,486 | 18,890 |
| 字体资源 | 59 | 1,072,948 | 869,213 |
| 图片 / HTML | 1 / 2 | 194 / 1,957 | 168 / 913 |
| 合计 | 160 | 7,849,194 | 2,932,307 |

- 字体 CSS：`assets/styles-BAiUSBWH.css`（82,284 B / 18,322 B gzip），含 20 条 `@font-face`；对应字体资源 59 个 / 1,072,948 B。
- 静态启动 JS 两份文件为入口 `assets/main-*.js`（822 B / 480 B gzip）与 `assets/styles-*.js`（196,653 B / 61,638 B gzip）；Web 入口用动态 `import()` 加载应用块，因此真实冷启动请求包含更多按需 chunk，见 §3.3。

桌面端 Vite 生产构建（`apps/desktop/dist`）：

| 指标 | 文件数 | 原始字节 | gzip 字节 |
| --- | ---: | ---: | ---: |
| 既有探针启动 JS（`bootJavaScriptGzipBytes`） | — | — | 802,716 |
| 既有探针全量 JS（`totalJavaScriptGzipBytes`，chunkCount=161） | 161 | — | 2,699,242 |
| dist 通用静态启动 JS（仅 index.html 入口静态图） | 1 | 218,927 | 68,106 |
| dist 全量 JS | 162 | 8,730,575 | 2,723,674 |
| 全量 CSS | 3 | 112,737 | 24,138 |
| 字体资源 | 59 | 1,072,948 | 869,213 |
| 图片 / HTML | 3 / 1 | 245,654 / 454 | 245,744 / 291 |
| 合计 | 228 | 10,162,368 | 3,863,060 |

- 字体 CSS：`assets/index-BNPQqT5U.css`（108,342 B / 22,856 B gzip），20 条 `@font-face`，字体资源同 Web 为 59 个 / 1,072,948 B。
- 既有桌面 bundle 预算检查保持不变并通过：`bootJavaScriptGzipBytes` 802,716 / limit 826,495（基线 802,422），`totalJavaScriptGzipBytes` 2,699,242 / limit 2,779,800（基线 2,699,835），`excludedModuleCount=0`。本工具只记录，不修改该检查或阈值。

### 3.3 真实冷启动到可编辑、去重请求与冷/暖/延迟注入

固定条件：Chromium headless，1280×720，`zh-CN`，静态服务器对文本资源 gzip，`index.html` no-cache、hashed assets immutable；每个条件 3 次采样；`cold` 为全新上下文，`warm` 为同上下文预热后重载，`cold-latency` 为 CDP 网络延迟注入 150ms。

| 条件 | 当前 p50 / p95 (ms) | 上游 p50 / p95 (ms) | 差值 p50 / p95 | 总请求 / 去重 URL / 重复 | 响应体字节 | Resource Timing 传输 / 解码字节 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| cold | 362.8 / 492.8 | 361.1 / 490.1 | +1.7 / +2.7 | 25 / 25 / 0 | 983,315 | 989,942 / 3,089,371 |
| warm | 335.2 / 346.7 | 327.6 / 330.1 | +7.6 / +16.6 | 25 / 25 / 0 | 162 | 0 / 3,089,371 |
| cold-latency（150ms） | 859.3 / 871.3 | 864.6 / 867.9 | -5.3 / +3.4 | 25 / 25 / 0 | 983,315 | 989,942 / 3,089,371 |

- 三个条件下两端请求数、去重 URL 数、重复请求数、响应体与传输字节完全一致（差值为 0）。
- `warm` 的 25 次请求事件来自 Playwright 网络事件（包含缓存命中的请求对象），去重后 25 个 URL、无重复 URL；Resource Timing 传输字节为 0 表明命中缓存；162 B 响应体来自离线环境下外部 CDN 字体的 404 响应。
- 请求分类（cold，两端一致）：document 1、script 19、stylesheet 2、font 2、other 1；无重复 URL（`duplicateUrls=[]`）。其中 2 个 `font` 请求为既有默认主题按需引用的外部 `cdn.jsdelivr.net` 字体，在本机离线/受限网络中失败并计入真实请求；`pageErrors` 均为空。
- 上游与当前分支的 Navigation Timing / paint 原始字段随运行波动，不作为产品差异；上表仅列可比较的中位数分位。

### 3.4 生产浏览器真实输入 p50/p95 与慢帧

> 位置证据：短文 `start` 命中首行标题，`middle` 命中第二段，`end` 经虚拟尾行落到文末；`mixed-3k`（59,372 字符 / 3,140 行）`start` 命中 `Section 0000`、`middle` 滚动到 42,167px 命中 `list item 0249`（约中点）、`end` 滚动到文末 84,532px；`mixed-long`（118,752 字符 / 6,280 行）`start` 命中 `Section 0000`、`middle` 滚动到 84,461px 命中 `list item 0499`、`end` 到 169,120px。每个位置 24 个真实输入事件全部捕获（`capturedEvents=24`）。数值为 `eventToFrameMs` p50/p95（ms），括号内为 >50ms 慢帧数；慢帧阈值只统计不设门禁。

| 文档 | 条件 | start | middle | end | 滚动 p95 / 慢帧 |
| --- | --- | --- | --- | --- | --- |
| 短文（114 字符 / 7 行） | warm | 10.2 / 18.2 (0) | 10.2 / 17.0 (0) | 9.3 / 20.4 (0) | 16.9 / 0 |
| 短文 | cold（就绪即输入） | 11.0 / 20.3 (0) | — | — | — |
| 短文 | cpu4x | 27.2 / 74.1 (2) | 19.6 / 55.5 (1) | 18.4 / 35.6 (0) | 17.5 / 0 |
| mixed-3k（59,372 字符 / 3,140 行） | warm | 41.2 / 107.9 (6) | 40.2 / 90.5 (5) | 40.6 / 87.8 (6) | 51.0 / 2 |
| mixed-3k | cold（就绪即输入） | 52.1 / 138.8 (6) | — | — | — |
| mixed-3k | cpu4x | 185.3 / 278.7 (22) | 167.2 / 280.8 (22) | 155.1 / 192.3 (23) | 121.9 / 29 |
| mixed-long（118,752 字符 / 6,280 行） | warm | 83.3 / 178.5 (19) | 73.4 / 157.0 (15) | 73.1 / 152.7 (16) | 42.2 / 1 |
| mixed-long | cold（就绪即输入） | 84.7 / 188.3 (17) | — | — | — |
| mixed-long | cpu4x | 344.2 / 539.6 (22) | 321.6 / 546.0 (22) | 313.0 / 586.5 (22) | 149.6 / 29 |

- `cold` 为可编辑信号出现后立即输入开头位置（不等待 settle）；`warm` 为加载后等待 600ms 再测；`cpu4x` 为 CDP `Emulation.setCPUThrottlingRate(4)` 模拟慢设备（交互侧延迟注入）。同步处理耗时 `handlerMs`、逐样本 `samples` 与每份结果完整字段见交付 JSON。
- 当前分支与上游的差异：静态资源、既有 bundle 预算、启动请求数与字节全部为 0 差异；810 个可比较标量中 404 个为时序/派生噪声（同机重复采样波动，例如 mixed-long cpu4x end p95 586.5 vs 494.1ms，mixed-3k cpu4x start p95 278.7 vs 371.7ms），没有静态/请求/预算指标变化。当前分支产品代码与上游完全相同，这些波动不作为性能回归或改进结论。上游同条件数值可在交付目录 `upstream.json` 与 `current-vs-upstream.json` 中逐项查看。

### 3.5 原生安装包与安装目录实际大小

| 平台/架构 | 安装包 | 大小 | 安装/解包目录 | 大小 | 状态 |
| --- | --- | ---: | --- | ---: | --- |
| linux/x64 | `Inkpoint_0.33.0_amd64.deb`（由本分支 Tauri 构建，仅 Linux x64 deb，离线 Cargo，`CARGO_BUILD_JOBS=2`） | 9,880,956 B（占用 9,883,648 B） | `dpkg-deb -x` 解包到隔离临时目录（仅解包数据，不执行 postinst、不安装系统依赖、不写系统目录、不用 sudo、不构建 AppImage） | 25,593,913 B（占用 25,608,192 B；5 个普通文件、12 个目录、0 符号链接） | measured |
| linux/arm64 | 未传入/未构建 | — | — | — | missing |
| darwin/arm64 | 未传入/未构建 | — | — | — | missing（Mac 验收未运行） |
| windows/x64 | 未传入/未构建 | — | — | — | missing |
| windows/arm64 | 未传入/未构建 | — | — | — | missing |

- 原生测量在浏览器采样结束后另行排队执行（独立锁窗口，未与采样重叠）；生成了 deb、解包目录与 `apps/desktop/src-tauri/target` 后已在结束前全部删除并核实不存在（`target_absent=yes extract_absent=yes`）。JSON 中的安装包/目录路径是测量时的历史路径。
- 未复用本机正式版 `/home/ikun/.local/share/md-editor/Inkpoint.AppImage`（版本/来源不属于当前分支且要求保留正式版）；跨平台包不下载、不安装。接口的缺测与目录/文件测量已由 `scripts/performance/native-metrics.test.mjs` 使用临时夹具验证（30 条工具单测全绿）。

## 4. 限制与未测项

- 本机只在 Linux x64 上完成实测；**macOS（Apple Silicon）验收未运行**，必须由 Mac 侧按 §2.3 复测后确认；Windows 与 Linux arm64 也未在本机测量。
- 原生安装包与安装目录只记录调用方传入路径的实际大小：未传入/不存在的平台架构在 JSON 中显式标记 `missing` 或 `partial`；本机只构建并测量了 Linux x64 `.deb` 与 `dpkg-deb -x` 解包目录，解包口径不包含安装脚本执行、系统依赖安装或 AppImage；不下载跨平台安装包，也不安装/卸载正式版。
- 生产浏览器测量针对 `apps/web` 生产构建（当前唯一可在普通浏览器直接运行的生产表面）；桌面端原生 Tauri/WebKit 的冷启动与输入延迟不在本工具范围，Linux 上未运行桌面原生验收。
- 请求字节与耗时取决于本机静态服务器（对文本资源启用 gzip）与 Chromium；headless Chromium 的帧调度不等同于真实显示器/WebKit，数值只用于同环境横向对比，不应当作跨机器硬门槛。
- 生产默认主题会按需请求外部 CDN 字体（`cdn.jsdelivr.net`）；本机离线/受限网络中这些请求失败并计入真实请求列表，这是既有产品行为，本工具不修改网络、下载或字体策略。
- 输入延迟的 `eventToFrameMs` 是 input 事件到下一个 rAF 回调执行时刻的页面内延迟，不是显示器像素上屏延迟；`handlerMs` 包含编辑器同步事务、投影与 DOM 同步。样本数有限（默认每位置 24 字符），p50/p95 为 nearest-rank 统计。
- 既有桌面 bundle 预算检查、3% headroom 与其它仓库门禁保持不变；本工具不新增硬阈值，失败/慢值只记录 JSON，不触发性能门禁失败。
