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

为什么独立子入口：完整 HTML5 命名实体表（约 26 KB 原始 / 11 KB gzip）不能让只用 `ok`/`err`、`slugifyHeading` 的消费者承担。解码器来自 `entities` 的 `decodeHTMLStrict`（成熟实现），仓库不自行维护实体表。

### 编译器的两处落点

1. **文本 / 标题文本**（`parser/tokenizer.ts`）：`decodeMarkdownEntities` 后再由 emitter `escapeHtml`。`escape` 令牌（反斜杠转义产物）**不**解码。
2. **链接目的地与标题**（`parser/link-entities.ts`）：不能对 marked 的 `href`/`title` 再解一次 —— marked 已先去反斜杠转义，二次解码会把 `[x](a\&amp;b)` 错成 `a&b`，并可能把实体拼出的 `javascript&#58;` 变成可执行 scheme。做法是用 marked 的规则正则取回**原文切片**，单趟按「转义 → 实体」扫描；扫描前用「只去转义」的结果与 marked 产物核对，不一致就退回不解码（fail-safe）。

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

`packages/compiler/src/html/raw-html.ts`（纯字符串、**无 DOM**，Node / Worker / Quick Look 同步可跑）：

1. **GFM tagfilter**：`title`/`textarea`/`style`/`xmp`/`iframe`/`noembed`/`noframes`/`script`/`plaintext`（大小写不敏感）只把开头 `<` 换成 `&lt;`，其余字符保留（与 GFM #657 期望输出逐字一致），同时转义 `&` 与后续 `<` 防在文本语境里复活。
2. **白名单**：白名单外标签整标签按文本转义（作者能看到没被放行、也不丢内容）；白名单标签只保留登记且未被拒绝的属性；`href`/`src` 走 `decideSafeUrlAttribute`；`data:image/svg+xml` 类整标签剔除。
3. **注释**（`<!-- … -->`）不进入生产 HTML 的视觉正文；声明/PI 按文本转义。
4. 调用点：emitter 的 `html_block` 与新增的 `inline_html` 令牌（`parser/tokenizer.ts` 在非表格单元格上下文把 marked 的 `html` 令牌映射为 `inline_html`）。代码块/代码跨度不经过本路径。

### 编辑区的落点

`packages/editor/src/wysiwyg/projections/inline-html-projection.ts`：

- 只投影**无属性 + 白名单安全子集**（`br`/`kbd`/`u`/`s`/`del`/`sup`/`sub`/`small`/`mark`/`strong`/`em`/`b`/`i`/`span`）；
- 成对标签按**同一内联容器**内的栈配对，错配 / 未闭合不投影（fail-closed）；`<br>` 三种拼写直接呈现换行；
- 光标/选区触及整对即恢复源码，外层显形带动内层；
- 带属性、白名单外、危险标签**一律保留源码且不执行**；`<a href>`/`<img src>` 不投影（不在可编辑区引入外部资源）；
- 表格单元格规则不变：只有无属性 `<br>` 的三种拼写算换行，其余仍是转义文本（表格 worker 消费同一规则，本模块不碰表格）。

## 3. 改这块之前的检查清单

1. 先确认改动属于「实体语义」「白名单」「tagfilter」中的哪一层；三层各有唯一实现，不要在调用方再写一份。
2. 改白名单必须同步三处断言（shared / editor / compiler），且 `ALLOWED_HTML_ATTRS` 必须覆盖每个标签。
3. 新增实体相关逻辑前先问：这段文本是**CommonMark 语义**还是**浏览器属性语义**？用错解码器会放宽或收紧安全边界。
4. 验证：`pnpm --filter @md-editor/shared test`、`pnpm --filter @md-editor/compiler test`、`pnpm --filter @md-editor/editor test`，以及浏览器用例 `apps/desktop/e2e/markdown-entity-inline-html.spec.ts`（Chromium + WebKit）。
5. 规范样例是硬证据：`packages/compiler/tests/fixtures/commonmark-0.31.2-entities.json` 取自 spec.json 原文，逐字比对，不要「看着像」就通过。
