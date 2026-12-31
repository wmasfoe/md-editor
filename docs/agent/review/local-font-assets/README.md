# KaTeX 本地资源与离线导出验收

| 示例 | 操作 | 预期 |
| --- | --- | --- |
| [demo-00](./demo-00.md) | 在空缓存、外网不可用时，在 Desktop、Web、uTools 加载并切换到所见即所得 | 中文、AMS 黑板粗体、哥特体、矩阵、根号与两个 Mermaid 图表可读。公式请求命中随包 WOFF2。 |
| [demo-00](./demo-00.md) | 在 Desktop 源码模式直接导出 HTML，随后用新浏览器上下文断网打开独立文件 | 公式使用嵌入的 KaTeX 字体，中文、公式与两个图表完整显示。文件不依赖原窗口或同目录字体文件。 |
| [demo-00](./demo-00.md) | 保持源码模式直接导出 PDF，然后用离线阅读器打开 | 打印前字体就绪，中文、嵌套分式、上标、矩阵与两个图表可读。macOS 上另验原生对话框和 WKWebView/PDFKit 输出。 |
| [demo-no-math](./demo-no-math.md) | 保持源码模式直接导出 HTML/PDF | 中文和代码围栏正常显示，代码样例里的美元符保持文字，不读取或嵌入 KaTeX 字体。 |

比较前后生产构建时，分别为同一提交基线与候选版本构建 Desktop、Web、uTools，把三个 `dist` 目录保存在同一个父目录下，子目录命名为 `desktop`、`web`、`utools`。取当前标准 `pnpm --filter @md-editor/<app> build` 产物，用已有 Playwright Chromium 执行以下命令。复验入口为 [verify.mjs](./verify.mjs)。

```sh
flock -w 7200 /tmp/inkpoint-perf-97644764.lock node docs/agent/review/local-font-assets/verify.mjs /path/to/baseline baseline
flock -w 7200 /tmp/inkpoint-perf-97644764.lock node docs/agent/review/local-font-assets/verify.mjs /path/to/optimized optimized
```

脚本在断网的新浏览器上下文中拦截请求，只提供指定构建目录里的文件。Desktop 启动和保存对话框使用测试 IPC 接口，运行的是标准生产构建。它分别采集文件数与 raw/gzip 体积、公式节点实际用到的字体、丢失或失败请求、另页 HTML 渲染与浏览器打印 iframe 的字体状态。设置 `CHROMIUM_EXECUTABLE` 可使用本机已有的兼容 Chrome/Chromium。设置 `CAPTURE_PDF=/path/to/qa.pdf` 可保留一份 Chromium 输出用于 `pdffonts`、`pdftotext` 核验。该 PDF 来自另页打印 HTML，原生 macOS PDF 仍需真机复核。测试结束后删除本次构建和 QA 副本。

## 核对范围

- Desktop、Web、uTools 共用构建侧字体规则。保留 KaTeX 的 20 个字体变体的 WOFF2 与 WOFF 原文件。基线的第 20 个 WOFF2 是 CSS 内联的 Size3。FreeType 验证三格式字体族、样式、字符覆盖和版权/OFL 元数据相同。生产产物随附 KaTeX CSS 的 MIT 文本。
- Desktop 独立 HTML 和 PDF 使用同一份自包含 HTML。导出时只从应用跟随 Vite 构建的既有资源读取 WOFF2，源文档不参与字体 URL 解析。非公式文档直接使用原有 HTML。原生 PDF 和浏览器打印均在 KaTeX 字体加载完成后启动，失败返回错误。
- d3-sankey 需要 d3-array 1–2 与 d3-shape 1.x，d3-shape 1.x 和 3.x 分别需要 d3-path 1.x 和 3.x。两种 Cytoscape 布局的 cose-base 与 layout-base 也分别跨 1.x、2.x。保留这些主要版本分界。

## 生产产物大小

基线为 `976447640634a2181efd49769f9ddcbc3b9fa38d`。体积单位均为 B，gzip 为逐文件压缩后求和。

| 生产前端目录 | 基线 raw → 本版 | 基线 gzip → 本版 |
| --- | ---: | ---: |
| Desktop | 10,162,368 → 9,674,706（−487,662） | 3,842,790 → 3,540,632（−302,158） |
| Web | 7,849,194 → 7,333,942（−515,252） | 2,914,895 → 2,607,065（−307,830） |
| uTools | 7,826,407 → 7,311,478（−514,929） | 2,946,719 → 2,638,987（−307,732） |

每端独立字体文件从 59 个减至 40 个，合计 raw 从 1,072,948 降至 562,908，gzip 从 866,478 降至 562,755。Desktop 的导出样式与授权作为按需加载的 JS 资源计算在前端净减中。安装包压缩由平台打包器决定，表中只统计生产前端目录。

在隔离副本中，将两个 MDX 父包的 `micromark-factory-space@2.0.1` 指向锁文件已有的 `2.1.0`，两者均声明 `^2.0.0`。三端各多生成一个 JS chunk，整个目录 raw 分别增加 57、75、40 B，gzip 分别变化 −25、+153、+6 B。保留原解析版本和锁文件。

## 离线生产实测

使用 Linux 上已有的 Chrome 159.0.8154.112。每端从新上下文断网打开生产资源并渲染 demo-00，前后均加载 10 个 KaTeX 字体文件，出现两张 Mermaid 图。Chrome 确认 AMS、Fraktur 使用 KaTeX，中文使用 Noto Sans CJK SC。正常路径无本地资源丢失或失败。炭焙的 Desktop 故意拒绝了 10 个 WOFF2 请求，10 个 WOFF 请求均成功，公式仍使用 KaTeX。宣纸与炭焙的编辑页面均无横向溢出。

保持源码模式直接触发导出。导出开始前没有 KaTeX 字体请求，本版按需读取 20 个本地 WOFF2。独立 HTML 在新断网上下文通过 `file://` 打开，能显示中文、两张图和复杂数学公式。首条含根号的公式内容盒宽度由基线的 8,045.17 px 收至 788 px。两版各有两条既有的可选中文主题样式请求被断网拦截，中文正常使用系统字体。

| 导出结果 | 基线 → 本版 |
| --- | ---: |
| 含公式独立 HTML raw | 55,665 → 425,676 B |
| 含公式独立 HTML gzip | 12,009 → 278,164 B |
| 无公式独立 HTML raw / gzip | 24,576 / 7,128 B，两版相同 |
| 含公式 Chromium PDF | 111,549 → 149,167 B |
| 无公式 Chromium PDF | 63,927 B，两版相同 |

生产前端通过原生 PDF IPC 交付自包含 HTML。模拟原生打印不可用后，浏览器打印回退在调用打印前确认 20 个 KaTeX 字体就绪。从该 HTML 生成的 Chromium PDF 通过 `pdffonts` 核对 KaTeX 字体嵌入，并通过 `pdftotext` 核对中文。Mac 真机的 WKWebView 和 PDFKit、实际系统打印窗口、原生 uTools 宿主及本地安装包实测未运行。

按项目固定的 Node 24.15.0 依次通过 `pnpm lint`、`pnpm test`、`pnpm typecheck`。原预算容差为 3%，桌面启动 JS gzip 为 803,761 / 826,495 B，总 JS gzip 为 2,704,985 / 2,779,800 B。
