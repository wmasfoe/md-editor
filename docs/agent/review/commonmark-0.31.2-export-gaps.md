# CommonMark 0.31.2 / GFM 0.29 导出差异复测记录

用途：记录 `@md-editor/compiler` 静态导出对 CommonMark 0.31.2 全量 652 条示例的差异测量口径、本轮改善、剩余差异分组（含跨 lane / 独立解析器事项）与 Tabs 示例 #1–#11 逐例分类。

## 测量口径

- 规范源：`https://spec.commonmark.org/0.31.2/spec.txt`（652 条示例）。示例中的 `→` 必须按规范约定替换为真正的 `\t`（本轮修正了测量脚本此前未解码 `→` 的问题，因此 Tabs 示例的真实失败数与早先不同）。
- 入口：`renderStaticHtml(markdown, { includeMarkers: false })`。
- 结构比较器忽略的仅为产品扩展与 HTML 等价写法：标题 `id` / `data-heading-text`、legacy 标题别名锚点、`class` 属性（`<code>` 的 `language-*` 仅在规范期望有语言类时比较）、高亮 span（`<pre><code>` 内，保留文本；`<pre><code>` 内空白按源码精确比较，仅忽略 `</code>` 前一个尾随换行）、`<br />` vs `<br>`、标签间空白折叠、文本节点 `&#39;` / `&quot;` 等转义等价。
- 基线为 `origin/beta` = `34b161b1cc549943b2fea24754089769c752d974`；本轮改动前后使用同一比较器。

## 本轮结果（compiler 导出）

基线测量在 `origin/beta`（`34b161b1`）的独立 worktree 上完成；逐例数据与生成时的 source head 记录在 [commonmark-tabs-1-11-report.json](./commonmark-tabs-1-11-report.json)，本文件不再重复粘贴会随分支移动而漂移的 head SHA：

| 规范 | 基线 | 本轮后 | 净改善 |
| --- | --- | --- | --- |
| CommonMark 0.31.2 | 512 / 652 | **590 / 652** | +78，0 回退 |
| GFM 0.29 | 519 / 672 | **598 / 672** | +79，0 回退 |

已由本轮修复的示例（78 条）：
- 链接引用定义不再输出为正文（`#23, 192–218` 中 19 条，含定义位于引用块 / 列表内、重复定义首个胜出、围栏 / 缩进代码块内不注册）；
- callout 正文改用已解析引用块子树并共享文档 links 表；
- 列表起点 `0.` → `start="0"`（`#267`）与列表包围的 `#317`；
- 图片 `alt` 取结构化 inline token 纯文本、空描述 `alt=""`（`#573–577, 581–593` 共 20 条，含嵌套图片 / 链接 / 强调 / 定义组合）；
- 围栏缩进补偿与 info string 首词语言（`#133, #143, #146`）；
- 引用标签 Unicode 规范化（`#540` 及 `#527, 529–535, 537, 539, 541–571` 共 38 条中此前失败的引用链接示例）；
- Frontmatter 语义判定保留 CM #96（`#96`）。

## 剩余差异（62 条）分组

| 分组 | 示例编号 | 数量 | 归属 / 说明 |
| --- | --- | --- | --- |
| Tab 核心块解析 | `#2, #6` | 2 | 真实空白 / 代码内容差异；见下节逐例分类。marked 无通用 4 列制表位展开，修复需块感知解析，本 PR 不做全局预处理。 |
| 行内原始 HTML / HTML 块透传与转义 | `#148, 168, 187, 201, 344, 475, 476, 477, 613–617, 623, 625–631, 642, 643` | 23 | 独立行内 HTML / 实体 lane：raw HTML 被转义成文本或未按规范处理标签 / 注释 / CDATA 边界。 |
| 实体与数字字符引用 | `#25, 26, 27, 32, 33, 34, 37, 38, 39, 40, 41` | 11 | 独立行内实体 lane。 |
| URL 目的地 / autolink 编码与尖括号目的地 | `#20, 195, 202, 206, 346, 489, 491, 494, 502, 503, 504, 506, 507, 603` | 14 | GFM URL / 编码 lane：百分号编码（空格、反斜杠、非 ASCII、引号、反引号）、实体 decode、尖括号目的地与标题转义。 |
| 行内链接 / 引用定界符与嵌套括号 | `#512, 520, 524, 526, 528, 536, 538, 602, 608` | 9 | **独立解析器事项**：marked `_inlineLabel` 只支持单层嵌套括号（`[link [foo [bar]]](/uri)`、`![foo ![bar](/u)](/u2)`、`[link [foo [bar]]][ref]` 均失败）；其余为 autolink / raw HTML 与链接标签扫描交互。按协调结论，本 PR 不新增第二套 link/reflink 扫描器。 |
| GFM 裸 URL autolink 扩展 | `#611, #612` | 2 | 有意扩展：本引擎启用 `gfm: true`，裸 `https://…` / 邮箱自动链接是 GFM 0.29 扩展；纯 CommonMark 规范期望纯文本。不计为缺陷。 |
| 代码块尾随空行表示 | `#318` | 1 | marked 围栏 tokenizer 丢弃最后一个换行，代码内容带多个尾随空行时少一行（`b\n\n\n` → `b\n\n`）。比较器已忽略一个尾随换行；改变代码块尾随换行约定会触及既有导出快照（`hard-line-break-export` 等固定无尾随换行），留作约定决策。 |

说明：GFM 0.29 规范（672 条示例，同一比较器）的剩余差异分布同构：裸 URL autolink 属扩展；表格扩展 2 条与 GFM 表格解析相关，不在本轮 lane。

## Tabs 示例 #1–#11 逐例分类

规范约定 `→` = `\t`。`已通过` 的判定使用同一结构比较器（高亮 span 属产品装饰，不计差异）；`实测` 列为关闭 `includeMarkers` 的导出 HTML（压缩展示高亮 span 时保留文本）。

| # | 输入（`\t` 展开） | 规范期望 | 实测 | Marked token | 分类 |
| --- | --- | --- | --- | --- | --- |
| 1 | `\tfoo\tbaz\t\tbim\n` | `<pre><code>foo\tbaz\t\tbim\n</code></pre>` | 同期望（hljs 自动高亮 span 为装饰） | `code{text:"foo\tbaz\t\tbim\n"}` | 通过 |
| 2 | `  \tfoo\tbaz\t\tbim\n` | `<pre><code>foo\tbaz\t\tbim\n</code></pre>` | `<pre><code>\tfoo\tbaz\t\tbim\n</code></pre>`（高亮 span 外文本多一个前导 `\t`） | `code{text:"\tfoo\tbaz\t\tbim\n"}` | **失败：真实内容空白差异**。`  \t` 应展开到第 4 列并整 4 列作为缩进剥掉；marked 的 `codeRemoveIndent` 先匹配 ` {1,4}` 只剥了 2 个空格，留下 `\t`。块结构同为缩进代码，不是装饰差异。 |
| 3 | `    a\ta\n    ὐ\ta\n` | `<pre><code>a\ta\nὐ\ta\n</code></pre>` | 同期望（hljs span 为装饰；行内 `\t` 保留） | `code{text:"a\ta\nὐ\ta\n"}` | 通过 |
| 4 | `  - foo\n\n\tbar\n` | 列表项内 `<p>foo</p><p>bar</p>` | 同期望（列表项内 `<li><p>` 换行等价） | `list(items:[list_item(paragraph(foo), space, paragraph(bar))])` | 通过 |
| 5 | `- foo\n\n\t\tbar\n` | 列表项内 `<pre><code>  bar\n</code></pre>` | 同期望（hljs span 为装饰，文本 `  bar` 一致） | `list(items:[list_item(paragraph(foo), space, code{text:"  bar"})])` | 通过 |
| 6 | `>\t\tfoo\n` | `<blockquote><pre><code>  foo\n</code></pre></blockquote>` | `<blockquote><pre><code>foo</code></pre></blockquote>`（hljs span 外文本缺失 `  ` 与尾随换行） | `blockquote{text:"\tfoo", children:[code{text:"foo"}]}` | **失败：真实内容空白差异**。`>` 后两个 tab 按制表位展开（`>` 占 1 列，首 tab 到第 4 列、次 tab 到第 8 列），引用块内容为 4 空格缩进代码内容 `  foo`；marked 仅保留一个 `\t` 后当作缩进剥掉，content 变 `foo`。块类型同为 blockquote > code，非块结构差异，也不是 HTML 装饰。 |
| 7 | `-\t\tfoo\n` | `<ul><li><pre><code>  foo\n</code></pre></li></ul>` | 同期望（hljs span 为装饰，文本 `  foo` 一致） | `list(items:[list_item(code{text:"  foo"})])` | 通过（marked 列表首行调用了 `expandTabs`） |
| 8 | `    foo\n\tbar\n` | `<pre><code>foo\nbar\n</code></pre>` | 同期望（hljs span 为装饰） | `code{text:"foo\nbar\n"}` | 通过 |
| 9 | ` - foo\n   - bar\n\t - baz\n` | 三层嵌套列表 | 同期望（块间空白折叠等价） | 三层 `list(list(list(...)))`（marked 已把 `\t ` 折算为列表缩进） | 通过 |
| 10 | `#\tFoo\n` | `<h1>Foo</h1>` | 同期望（额外标题 `id` 属产品扩展） | `heading{depth:1, text:"Foo"}` | 通过 |
| 11 | `*\t*\t*\t\n` | `<hr />` | 同期望 | `hr` | 通过 |

结构化逐例数据（input / expected / actual / markedTokens / compilerTokens / classification）见 [commonmark-tabs-1-11-report.json](./commonmark-tabs-1-11-report.json)。

结论：解码规范 `→` 后 11 条中 9 条已通过（装饰差异已按口径排除），仅 `#2`、`#6` 为真实制表位缩进内容差异（不是块结构差异，也不是 HTML 装饰）；与早先已确认的 `#2 / #6` 一致。marked 18 只在列表首行局部调用 `expandTabs`，没有块感知的通用制表位展开；全局按行展开前导 tab 会改写围栏 / 缩进代码的正文（用户可见回归），因此本 PR 不做全局预处理，Tab 核心解析归独立事项。
