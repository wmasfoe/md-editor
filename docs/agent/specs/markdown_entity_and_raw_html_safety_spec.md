# 正文实体与安全行内 HTML（CommonMark §2.5 / GFM §6.11）

用途：改「实体引用」「行内/块级 raw HTML」「生产 HTML 导出安全清洗」之前必读的契约与落点。本文件是**这两条语义的唯一说明**，其他文档引用它，不再复述。

验收锚点：CommonMark 0.31.2 示例 #25–30、#32、#37；GFM 0.29 示例 #657（`cmark-gfm extensions/tagfilter.c`）。

## 1. 实体引用：只在语义层解码一次

### 契约

| 规则 | 依据 | 反例 |
| --- | --- | --- |
| 命名/数字引用**必须分号结尾** | CM §2.5 | `&copy` 是字面文本 |
| 十进制 ≤7 位、十六进制 ≤6 位 | CM #28 | `&#87654321;`、`&#abcdef0;` 保持字面 |
| 未知实体原样保留 | CM #30 | `&MadeUpEntity;` |
| 每个引用**只解一次** | CM §2.5 | `&amp;amp;` → 文本 `&amp;`（不是 `&`） |
| 数值 U+0000 → U+FFFD | CM #26 | `&#0;` → `�` |
| 反斜杠转义**优先于**实体 | CM §2.4 | `\&amp;` 是字面 `&amp;` |
| 代码跨度 / 代码块不解码 | CM #35/#36 | `` `&amp;` `` 输出 `&amp;amp;` |
| 解码结果仍按文本转义 | CM #37 | `&#42;` 不产生 `<em>`；`&lt;b&gt;` 输出 `&lt;b&gt;` |

### 唯一实现

`@md-editor/shared/html-entities`（子入口，`exports` + `publishConfig.exports` 同步注册）：

- `decodeMarkdownEntities(text)` — CommonMark 语义，供编译器 tokenizer 与编辑区投影使用；
- `decodeHtmlAttributeValue(value)` — **浏览器属性语义**（数字引用可不带分号、遗留命名引用也解）。只用于 raw HTML 属性的安全判定，不可用于正文语义。

为什么独立子入口：完整 HTML5 命名实体表（约 26 KB 原始 / 11 KB gzip）不能让只用 `ok`/`err`、`slugifyHeading` 的消费者承担；`shared` 主入口与不引用该子入口的消费者零增量，**但编辑区的实体投影本身需要同步解码器**，所以桌面 boot bundle 会包含实体表（`pnpm test:bundle` 的 boot gzip 基线随之刷新：+21.6 KB），这是有意取舍而非泄漏到无关入口。解码器来自 `entities` 的 `decodeHTMLStrict`（成熟实现），仓库不自行维护实体表。

### 编译器的落点

1. **文本 / 标题文本**（`parser/tokenizer.ts`）：`decodeMarkdownEntities` 后再由 emitter `escapeHtml`。`escape` 令牌（反斜杠转义产物）**不**解码。令牌的 `.text` 字段保持源码拼写（与 `.raw` 同口径，供结构化消费者）；渲染用的解码发生在文本令牌上，标题的 slug / `data-heading-text` 先剥真实 HTML 标签再解实体（`# A &lt;b&gt; B` 的 `<b>` 是文本，不能当标签删掉）。自动链接与 GFM 裸 URL 的文本/目的地是字面 URL（CommonMark §6.5，不识别实体），不走解码，避免可见文本与 href 分叉。
2. **链接目的地与标题**（`parser/link-entities.ts`）：不能对 marked 的 `href`/`title` 再解一次 —— marked 已先去反斜杠转义，二次解码会把 `[x](a\&amp;b)` 错成 `a&b`，并可能把实体拼出的 `javascript&#58;` 变成可执行 scheme。做法是用 marked 的规则正则取回**原文切片**，单趟按「转义 → 实体」扫描；扫描前用「只去转义」的结果与 marked 产物核对，不一致就退回不解码（fail-safe）。引用式定义的查找要**递归**下钻 blockquote / 列表项等嵌套容器（合法定义位置）。

### 标题锚点：与已发布版本逐字一致（不要「顺带修」）

CommonMark **不规定**标题 id。实体解码只作用于渲染出的可见文本，`id` / legacy alias /
`data-heading-text` 一律继续按**源码拼写**（剥掉真实 HTML 标签后）计算：

| 输入 | id | legacy alias | 可见文本 |
| --- | --- | --- | --- |
| `# A&amp;B` | `aampb` | `a-amp-b` | `A&B` |
| `# A &amp; B` | `a-amp-b` | （无） | `A & B` |
| `# A&amp;B` ×2 | `aampb`、`aampb-1` | 首个标题的 `a-amp-b` | 两段都显示 `A&B` |

因此 beta 已发出的深链（`#aampb`、`#a-amp-b`）继续有效。**不要**改成「先解实体再算 slug」：
那会让 `id` 变成 `ab`、旧链接 404，而且等于新增了一条 CommonMark 没有规定的 slug 规则。
`data-heading-text` 必须与 id 同源，否则导出模板里的锚点兜底匹配（`templates/document.ts`）
会与真实 id 分叉。

legacy alias 的既有去重规则不变：与任何标题的真实 id 冲突、或已被前一个标题用掉时不输出。

### 编辑区的落点

`packages/editor/src/wysiwyg/projections/entity-projection.ts`：

- 非激活态：整段实体源码替换为解码后的字符（`Decoration.replace` + widget）；
- 光标/选区**触及**即恢复源码（可查看、可改写），文档字节与源偏移完全不变；
- 未知实体、解出空串 → 不投影（不制造「消失的字符」）；
- 只在 `inline-styles` 特性开启的 wysiwyg 模式生效，源码模式照常显示字节。

## 2. raw HTML：GFM tagfilter + D5 白名单，行内与块级同一策略

### 唯一实现

`@md-editor/shared/html-safety` 是 D5 白名单的**唯一**事实来源（原 `packages/editor/src/markdown/html-whitelist.ts` 已删除，无 re-export）。`@md-editor/compiler`（headless，不得依赖编辑器）与 `@md-editor/editor` 都只消费这一份。

不变量（`packages/shared/tests/html-safety.test.ts` + `packages/editor/tests/markdown/html-sanitize.test.ts` + `packages/compiler/tests/raw-html-safety.test.ts` 三侧锁定）：

- `ALLOWED_HTML_ATTRS` 覆盖 `ALLOWED_HTML_TAGS` 的每个标签（sanitize-html 对未登记标签会放行全部属性）；
- 危险标签（`script`/`style`/`iframe`/`object`/`embed`/`xmp`/table 系/form 系/`svg`/`math`/`input`/`button`）永不入表；
- 危险属性（`class`/`id`/`style`/`srcdoc`/`width`/`height` 与 `data-`/`on` 前缀）恒拒；
- 协议：`href` 白名单 `http/https/mailto`；`src` 白名单 `http/https/asset`，`data:` 仅 `data:image/*` 且非 svg；
- 判定前按**浏览器口径**解码实体、去控制字符与 HTML 注释，再判 scheme；协议相对 URL 拒绝（与编辑区 `allowProtocolRelative: false` 一致）。

### 生产 HTML 的落点

`packages/compiler/src/html/raw-html.ts`（纯字符串、**无 DOM**，Node / Worker / Quick Look 同步可跑；行内与块级共用重写器，但允许的标签集合不同）：

1. **GFM tagfilter**：`title`/`textarea`/`style`/`xmp`/`iframe`/`noembed`/`noframes`/`script`/`plaintext`（大小写不敏感）只把开头 `<` 换成 `&lt;`，其余字符保留（与 GFM #657 期望输出逐字一致），同时转义 `&` 与后续 `<` 防在文本语境里复活。
   - **行内上下文只放行行内子集**（`INLINE_HTML_TAGS`：`a b br code del em i img kbd mark s small span strong sub sup u`），块级结构标签（`div`/`p`/`pre`/`h1`-`h6`/`blockquote`/`ul`/`ol`/`li`/`hr`）只在 `html_block` 路径放行；`</div>`、`<pre>` 写进段落必须降级为文本，否则会提前关掉导出模板容器或把余下文档吞进预格式块；
   - **行内配对**：由 tokenizer 的平衡栈校验。错配闭标签降级为文本；**未闭合的开标签也降级为文本**（跨块不变量，见下节），只有 GFM #657 允许省略结束标签的格式标签（`strong`/`em`/`b`/`i`）保持原始序列；
   - **块级配对按 HTML 可选结束标签规则**（HTML 标准 §13.1.2.4）：`li` 遇到下一个 `li`、`p` 遇到块级开始标签时先补 `</li>`/`</p>`；块结束时补齐仍在栈上的可省略元素；闭标签出现时若栈顶是可省略元素（`p`/`li`）且目标在更内层，先补齐这些隐式闭合元素再闭合目标（`<div><p>x</div>` 输出 `<div><p>x</p></div>`）。中间隔着**不可省略**元素（`span`/`div`）时仍按文本转义，不伪造结构（`<div><span>x</div>` 的 `</div>` 仍是 `&lt;/div&gt;`）。
2. **白名单**：白名单外标签整标签按文本转义（作者能看到没被放行、也不丢内容）；白名单标签只保留登记且未被拒绝的属性；`href`/`src` 走 `decideSafeUrlAttribute`；`data:image/svg+xml` 类整标签剔除。
3. **注释**（`<!-- … -->`）不进入生产 HTML 的视觉正文（只有找到 `-->` 才按注释吞并；未闭合的 `<!--` 按文本转义，绝不吞掉块内余下内容）；声明/PI 按文本转义。
4. 调用点：emitter 的 `html_block` 与新增的 `inline_html` 令牌（`parser/tokenizer.ts` 在非表格单元格上下文把 marked 的 `html` 令牌映射为 `inline_html`）。代码块/代码跨度不经过本路径。

### 编辑区的落点

`packages/editor/src/wysiwyg/projections/inline-html-projection.ts`：

- 只投影**无属性 + 白名单安全子集**（`br`/`kbd`/`u`/`s`/`del`/`sup`/`sub`/`small`/`mark`/`strong`/`em`/`b`/`i`/`span`）；
- 成对标签按**同一内联容器**内的栈配对，错配 / 未闭合不投影（fail-closed）；`<br>` 三种拼写直接呈现换行；
- 配对**以整个内联容器（父节点）为单位收集**，不按可见区裁剪：一对标签跨出视口时，只露开标签或闭标签一侧也保持完整投影（否则会露出 `</u>` 源码并丢样式）；
- 光标/选区触及整对即恢复源码，外层显形带动内层；外层未闭合时内层（含 `<br>`）不投影；
- 带属性、白名单外、危险标签**一律保留源码且不执行**；`<a href>`/`<img src>` 不投影（不在可编辑区引入外部资源）；
- 表格单元格规则不变：只有无属性 `<br>` 的三种拼写算换行，其余仍是转义文本（表格 worker 消费同一规则，本模块不碰表格）。

### 静态导出的表格结构（仅块级导出路径）

beta 的导出把 `html_block` **原样直通**，所以 CommonMark #149 / #160 与日常
`<table><thead>…` 的静态表格能渲染；收紧为白名单清洗后它们被整体转义成源码 —— 这是用户可见
回归，必须修回来。做法是**只在块级静态导出**放行表格结构：

| 项 | 规则 |
| --- | --- |
| 标签 | `table` / `caption` / `thead` / `tbody` / `tfoot` / `tr` / `th` / `td`（**不含** `colgroup`/`col`：无有效用例，且会引入列宽属性面） |
| 归属 | 常量 `STATIC_TABLE_TAGS` 在 `packages/compiler/src/html/raw-html.ts`；**不进入** `@md-editor/shared/html-safety` 的 `ALLOWED_HTML_TAGS` |
| 影响面 | 仅 `mode === "block"`。行内上下文、编辑区白名单、表格单元格策略、其它标签/属性一概不变（`A<table>B` 仍是 `A&lt;table&gt;B`） |
| 属性 | 维持默认策略（除 `a`/`img` 外只有 `title`）；额外只允许 `td`/`th` 上**可验证正整数**的 `colspan`/`rowspan`（`^[1-9][0-9]{0,3}$`，`0`/负数/小数/超长一律丢弃，表格以外不接受） |
| 不放宽 | 表单系、`iframe`/`object`/`embed`、事件属性、`class`/`id`/`style` 仍按原策略拒绝；`script` 仍走 GFM tagfilter |

**跨 token 状态**：CommonMark #190 的 `<table>` / `<tr>` / `<td>` 是各自独立的 `html_block`
（空行分隔），合法的容器横跨多个 token。因此 `emitHtml` 在文档级顺序渲染时串起块级开标签栈
（`rewriteRawHtmlWithState` 返回 `openStack`），让 `</tr>`/`</table>` 不被当成游离闭标签；
表格结构标签**不在段末补齐**（允许跨块延续），非表格的可省略元素仍就地补齐。
`#191` 与 beta 行为一致：marked 把缩进的 `<td>` 解析成**缩进代码块**，所以它本来就是代码，
不是被本 PR 转义的。

**两条隐式结束规则必须分开**（否则会拆散嵌套表）：

| 规则 | 触发 | 内容 |
| --- | --- | --- |
| 开始标签触发 | 遇到新的开始标签 | `TABLE_OPTIONAL_END_TAGS`：`td`/`th` 遇 `td`/`th`/`tr`/`tbody`/`thead`/`tfoot` 闭合；`tr` 遇 `tr`/`tbody`/`thead`/`tfoot` 闭合……**刻意不含 `table`** |
| 父表格结束补齐 | 遇到 `</table>` | `IMPLIED_END_TAGS`（含 `td`/`th`/`tr`/`thead`/`tbody`/`tfoot`）先补齐这些可省略元素，再闭合表 |

`<table>` 开始标签**不关闭**当前 `td`/`th`/`tr`：作者可以在单元格里嵌一张表
（`<td><table>…</table>outer</td>`），嵌套表留在原单元格，外层后续单元格与段落留在原位。
省略 `</tfoot>` 时，`</table>` 能把它一起闭合（`tfoot` 也在 `IMPLIED_END_TAGS` 里）。

### 跨块不变量：未闭合 / 错配的行内标签不得吸收下一块

行内 HTML 令牌天然按**内联容器**（段落 / 标题 / 表格单元格 / 列表项文本）切分。因此
「令牌数组结束时仍未闭合」就等于「跨块」—— 一律降级成字面文本（`A<u>B` → `A&lt;u&gt;B`），
否则浏览器会把后续整个文档吞进该元素，格式与链接延伸到下一段。

| 输入 | 输出 | 理由 |
| --- | --- | --- |
| `A<u>B` | `A&lt;u&gt;B` | 未闭合且不可省略结束标签 |
| `A<a href="x">B` | `A&lt;a href=&quot;x&quot;&gt;B` | 同上（链接会延伸成整篇） |
| `A<kbd>B` | `A&lt;kbd&gt;B` | 同上 |
| `A<u>B</kbd>C` | `A&lt;u&gt;B&lt;/kbd&gt;C` | 错配嵌套：两侧都降级 |
| `A<strong>B` | `A<strong>B</strong>` | 容器末尾补闭标签封边（格式标签不降级，按栈逆序补闭） |
| `A<strong><em>B` | `A<strong><em>B</em></strong>` | 嵌套未闭合：内层先闭 |

`strong`/`em`/`b`/`i` 是唯一例外（`INLINE_FORMAT_TAGS`）：它们**不能**用「结束标签可省略」
当理由放任未闭合 —— HTML 的 active formatting elements 会跨块**重建**，未闭合的 `<strong>`
会把样式带进下一段 / 列表项 / 引用（实测 Chromium & WebKit：
`<ul><li>A<strong>B</li><li>next</li></ul>` 的第二个 `li` 被套上 `<strong>`）。
因此它们在**所属内联容器末尾按栈逆序补上显式结束标签**（封边）：
`<strong><em>B` → `<strong><em>B</em></strong>`；下一段 / 标题 / 列表 / 引用不受影响。

> **GFM 例 657 的序列化差异**（有意，通用规则，不特判样例）：GFM 的期望输出是
> `<p><strong> &lt;title> &lt;style> <em></p>`（省略 strong/em 的结束标签）；本仓库输出
> `<p><strong> &lt;title> &lt;style> <em></em></strong></p>` —— 多了 `</em></strong>`。
> tagfilter 语义（`&lt;title>` / `&lt;style>` / `&lt;xmp>` 只换开头 `<`）与可视结果完全一致，
> 只是序列化更严格、不会跨块泄漏。

编辑区的行内投影口径一致：只对**同一个内联容器**内可验证配对的标签出投影，错配/未闭合/外层
未闭合一律保留源码不投影（`inline-html-projection.ts`），因此不存在「编辑区显示格式、导出却
吞掉下一段」的分叉。

### Markdown 链接 / 图片：只挡脚本与危险 data（与 raw HTML 策略不同）

Markdown 语法是文档作者自己的 URL，CommonMark / GFM 允许任意标准 scheme，导出必须保留（`xmpp:`、`ftp:`、`mailto:`、`tel:`、`sms:`、协议相对 `//cdn`、相对路径、POSIX 绝对路径，以及 Windows 盘符路径 `C:/...` / `C:\...` —— 后者必须保留才能进入 `resolveImageDataUrl` 内联成图）。
`emitter/markdown-url.ts` 只在浏览器口径归一化（去控制字符/HTML 注释）后挡 `javascript:` / `vbscript:`，链接再挡 `data:`，图片 `data:` 仅放行 `data:image/*` 且非 svg；因此实体拼出的 `&#106;avascript:` 不会变成可点击/可加载的危险 scheme，而 GFM 自动链接（含 xmpp）与常见协议不受影响。
**raw HTML 的 D5 allowlist（`decideSafeUrlAttribute`，拒协议相对、只放行 http/https/mailto/asset…）保持原样，编辑区的打开协议策略也不动。**

## 3. 改这块之前的检查清单

1. 先确认改动属于「实体语义」「白名单」「tagfilter」中的哪一层；三层各有唯一实现，不要在调用方再写一份。
2. 改白名单必须同步三处断言（shared / editor / compiler），且 `ALLOWED_HTML_ATTRS` 必须覆盖每个标签。
3. 新增实体相关逻辑前先问：这段文本是**CommonMark 语义**还是**浏览器属性语义**？用错解码器会放宽或收紧安全边界。
4. 验证：`pnpm --filter @md-editor/shared test`、`pnpm --filter @md-editor/compiler test`、`pnpm --filter @md-editor/editor test`，以及浏览器用例 `apps/desktop/e2e/markdown-entity-inline-html.spec.ts`（Chromium + WebKit）。
5. 规范样例是硬证据：`packages/compiler/tests/fixtures/commonmark-0.31.2-entities.json` 取自 spec.json 原文，逐字比对，不要「看着像」就通过。
