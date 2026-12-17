/**
 * @file raw-html.ts
 * @description 生产 HTML 的 raw HTML 重写器（行内 + 块级同一策略，纯字符串、**无 DOM**）。
 *
 * 编译器的静态导出要能在 Node.js、WebKit/JSCore（macOS Quick Look）与 Worker 里同步运行，
 * 不能依赖 `sanitize-html` 之外再引入 DOM，也不能把编辑器的模块加载器拖进来；但安全策略
 * 必须与编辑区**同规**。因此这里只消费 `@md-editor/shared/html-safety` 的白名单/协议判定，
 * 对 raw HTML 做一次严格的令牌化重写：
 *
 * 1. **GFM tagfilter（GFM 0.29 §6.11，例 657 / cmark-gfm `extensions/tagfilter.c`）**：
 *    9 个 raw-text 危险标签（title/textarea/style/xmp/iframe/noembed/noframes/script/plaintext，
 *    大小写不敏感）把开头的 `<` 换成 `&lt;`，其余字符按文本转义（保留 `>` 以与 GFM 例 657
 *    的输出逐字一致，同时转义 `&`/`<` 防止在文本语境里再被解析成标签或实体）。
 * 2. **安全清洗（与编辑区 D5 白名单同源）**：
 *    - 白名单外的标签 → 整标签按文本转义（作者能看到自己的标签没被放行，且不丢内容）；
 *    - 白名单标签只保留 `ALLOWED_HTML_ATTRS` 里登记且不在拒绝清单的属性（`class`/`id`/
 *      `style`/`data-*`/`on*` 等恒拒，未登记属性 fail-closed 剥离）；
 *    - `href`/`src` 走 `decideSafeUrlAttribute`（浏览器口径解码实体 → 去控制字符 →
 *      scheme 白名单 → 拒协议相对；`data:image/svg+xml` 类整标签剔除）；
 *    - 属性值按浏览器口径解码后重新转义输出（`&ouml;` → `ö`，`"` → `&quot;`）。
 * 3. **注释**（`<!-- … -->`）：不进入生产 HTML（视觉正文里不可见，也避免注释内容走私标签）；
 *    声明/PI/CDATA 按文本转义（可见但无害）。
 * 4. **代码语境不受影响**：调用方只在 marked 的 `html_block` / 行内 `html` 令牌上调用本模块；
 *    代码块与代码跨度走各自的转义路径，实体也同样不解码（CommonMark §2.5）。
 */

import { decodeHtmlAttributeValue } from "@md-editor/shared/html-entities";
import {
  allowedHtmlAttrsFor,
  decideSafeUrlAttribute,
  isAllowedHtmlTag,
  isDeniedHtmlAttr,
} from "@md-editor/shared/html-safety";
import { escapeHtml } from "../emitter/highlight-code.ts";

/**
 * 行内 raw HTML 允许的安全子集（D5 白名单 ∩ 行内短语语义）。
 *
 * 块级结构标签（`p`/`div`/`h1`-`h6`/`blockquote`/`pre`/`ul`/`ol`/`li`/`hr`）只在 `html_block`
 * 路径放行：写进段落里的 `</div>`、`<pre>` 会关掉导出模板的容器或把余下文档吞进预格式块，
 * 必须在行内上下文降级成文本（与编辑区 `INLINE_PROJECTION_TAGS` 同一边界，另加 `a`/`img`/`code`）。
 */
export const INLINE_HTML_TAGS: ReadonlySet<string> = new Set([
  "a",
  "b",
  "br",
  "code",
  "del",
  "em",
  "i",
  "img",
  "kbd",
  "mark",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);

/** HTML 空元素（无闭合标签；平衡栈不压入）。 */
const VOID_HTML_TAGS: ReadonlySet<string> = new Set(["br", "hr", "img"]);

/**
 * 省略结束标签的规则（HTML 标准 §13.1.2.4 "Optional tags"）。
 *
 * 这些元素**本来就可以不写结束标签**，浏览器按固定规则自动闭合。只收录本仓库 D5 白名单里
 * 会出现、且规则明确、可以无歧义判定的两个（`li` / `p`）——`dt`/`dd`/`option` 虽然同属
 * 「可省略结束标签」，但它们的容器（`dl`/`select`）不在白名单里，永远到不了这里。
 *
 * - `li`：下一个 `<li>` 开始、或父元素（`ul`/`ol`）结束时闭合；
 * - `p`：遇到**任何**块级元素的开始标签、或父元素结束时闭合（HTML 的 "close a p element"）。
 *
 * `closesOn` 返回 true 表示「遇到该开始标签时，栈顶这个元素应当先被闭合」。
 */
const OPTIONAL_END_TAGS: Readonly<
  Record<string, { readonly closesOn: (next: string) => boolean }>
> = {
  li: { closesOn: (next) => next === "li" },
  // HTML 的 "close a p element" 对几乎所有块级开始标签生效；这里用白名单内的块级集合近似，
  // 加上 `p` 自身（`<p>a<p>b` 是两段，不是嵌套）。
  p: { closesOn: (next) => BLOCK_LEVEL_HTML_TAGS.has(next) },
};

/** 白名单内的块级容器标签（用于「遇到块级开始标签时自动闭合 p」）。 */
const BLOCK_LEVEL_HTML_TAGS: ReadonlySet<string> = new Set([
  "blockquote",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "ul",
]);

/**
 * 父元素结束时必须一并闭合的后代（HTML 的 "generate implied end tags" 子集）。
 *
 * `<div><p>x</div>` 里 `</div>` 出现时，`p` 本来就已经被隐式闭合；若只在栈里精确匹配
 * `div`，就会把这个合法的写法判成「游离闭标签」并转义，丢掉正确的容器结构。
 */
const IMPLIED_END_TAGS: ReadonlySet<string> = new Set([
  "li",
  "p",
  // 表格结构里 td/th/tr/thead/tbody/tfoot 的结束标签同样可省略：
  // `<tr><td>a<td>b</tr>`、以及省略掉的 `<tfoot>` 必须能随 `</table>` 一起闭合。
  "td",
  "th",
  "tr",
  "thead",
  "tbody",
  "tfoot",
]);

/**
 * 静态导出的表格结构标签（**只**在块级 raw HTML 上下文放行）。
 *
 * 背景：beta 的导出把 `html_block` 原样直通，因此 CommonMark 示例 #149 / #160 与日常
 * `<table><thead>…` 的静态表格能正常渲染；本 PR 收紧为白名单清洗后，表格标签不在 D5 白名单里
 * （编辑区把它们当「不支持的结构」整块占位），于是被整体转义成源码 —— 用户可见回归。
 *
 * 这里的取舍**只影响生产 HTML 导出**：
 * - 不加入 `@md-editor/shared/html-safety` 的 `ALLOWED_HTML_TAGS`，因此编辑区白名单、
 *   表格单元格策略、行内上下文一概不变（行内仍把 `<table>` 转义成文本）；
 * - 只列结构与表格语义必需的标签，不含 `form`/`fieldset`/`input`/`button`/`select` 等表单系，
 *   也不含 `iframe`/`object`/`embed`/`script`/`style`；
 * - 属性策略维持默认（除 `a`/`img` 外只有 `title`），额外只允许 `td`/`th` 上**可验证的整数**
 *   `colspan`/`rowspan`（见 `renderAllowedAttributes`）。
 */
const STATIC_TABLE_TAGS: ReadonlySet<string> = new Set([
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
]);

/**
 * **开始标签触发**的表格隐式结束规则（HTML §13.1.2.4「可选结束标签」）。
 *
 * 键是当前栈顶元素，值列出「遇到这些开始标签时先闭合栈顶」。
 *
 * ⚠️ 这里**刻意不含 `table`**：作者可以在单元格内嵌一张表（`<td><table>…</table>…</td>`），
 * 浏览器把新 `<table>` 放进当前 `td` 里而不是关闭它。若把 `table` 当成触发词，嵌套表会被
 * 拆成外层单元格提前闭合、内层表掉到 `<tr>` 外面 —— 结构直接错位。
 *
 * `table` 只在**父表格结束**时补齐（`</table>` 闭合 td/th/tr/thead/tbody/tfoot，见
 * `IMPLIED_END_TAGS` + `renderBlockEndTag`），两条规则刻意分开。
 */
const TABLE_OPTIONAL_END_TAGS: Readonly<Record<string, readonly string[]>> = {
  td: ["td", "th", "tr", "tbody", "tfoot", "thead"],
  th: ["td", "th", "tr", "tbody", "tfoot", "thead"],
  tr: ["tr", "tbody", "tfoot", "thead"],
  thead: ["tbody", "tfoot"],
  tbody: ["tbody", "tfoot"],
  tfoot: [],
};

/** 重写上下文：行内单标签与块级整块共享同一规则，但允许的标签集合不同。 */
export type RawHtmlMode = "inline" | "block";

/** 行内 HTML 令牌的分类（供 tokenizer 做开闭配对，与重写器共用同一份解析）。 */
export interface RawHtmlTagClassification {
  readonly kind: "open" | "end" | "selfClosing" | "comment" | "declaration";
  readonly name: string;
}

/** GFM tagfilter 黑名单（与 cmark-gfm `extensions/tagfilter.c` 逐项一致）。 */
const TAGFILTER_BLOCKED_TAGS: ReadonlySet<string> = new Set([
  "title",
  "textarea",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "script",
  "plaintext",
]);

/** 是否命中 GFM tagfilter 黑名单（行内/块级共用；tokenizer 需据此把标签原样交给发射器改写）。 */
export function isTagfilterBlockedTag(name: string): boolean {
  return TAGFILTER_BLOCKED_TAGS.has(name.toLowerCase());
}

interface RawHtmlAttribute {
  readonly name: string;
  readonly value: string | null;
}

interface RawHtmlToken {
  readonly kind: "start" | "end" | "comment" | "declaration";
  readonly name: string;
  readonly raw: string;
  readonly attributes: readonly RawHtmlAttribute[];
  readonly selfClosing: boolean;
  readonly end: number;
}

const TAG_NAME_PATTERN = /[A-Za-z][A-Za-z0-9:-]*/uy;
const WHITESPACE_PATTERN = /\s/u;

/**
 * 重写一段 raw HTML（单个行内标签，或整块 HTML block 的源码）为安全 HTML 字符串。
 *
 * 文本节点（HTML 块里标签之间的内容）按原样输出——那是 HTML 源码文本，实体与空白由浏览器
 * 处理；只有无法识别为标签的 `<` 会被转义成 `&lt;`（fail-closed）。
 */
export function rewriteRawHtml(
  raw: string,
  mode: RawHtmlMode = "block",
  /**
   * 跨 token 延续的块级开标签栈（同一文档里相邻 `html_block` 之间的合法容器，
   * 例如 CommonMark #190 的 `<table>` / `<tr>` / `<td>` 各自独立成块）。
   */
  carriedStack?: readonly string[],
): string {
  return rewriteRawHtmlWithState(raw, mode, carriedStack).html;
}

/**
 * 带跨 token 状态的块级重写（发射器在文档级串起相邻 `html_block` 时使用）。
 *
 * 返回本段输出与**仍未闭合**的块级标签栈：表格结构标签允许跨块延续，其余可省略结束标签
 * 在本段末尾就地补齐（`<p>a<p>b`、`<ul>` 的最后一个 `li`）。
 */
export function rewriteRawHtmlWithState(
  raw: string,
  mode: RawHtmlMode = "block",
  carriedStack?: readonly string[],
): { readonly html: string; readonly openStack: readonly string[] } {
  const allowedTags = mode === "inline" ? INLINE_HTML_TAGS : null;
  const openStack: string[] = carriedStack ? [...carriedStack] : [];
  let output = "";
  let cursor = 0;
  while (cursor < raw.length) {
    const next = raw.indexOf("<", cursor);
    if (next === -1) {
      output += raw.slice(cursor);
      break;
    }
    output += raw.slice(cursor, next);
    const token = readHtmlToken(raw, next);
    if (!token) {
      output += "&lt;";
      cursor = next + 1;
      continue;
    }
    output += renderHtmlToken(token, { mode, allowedTags, openStack });
    cursor = token.end;
  }
  // 块级整块结束时：**表格结构标签跨 token 延续**（CommonMark #190 里 `<table>`/`<tr>`/`<td>`
  // 是各自独立的 html_block），因此保留在栈上交给下一段；其余可省略元素就地补齐
  // （`<p>a<p>b` 的末段、`<ul>` 里最后一个 `li`）。
  if (mode === "block") {
    output += closeImpliedEndTagsAtEnd(openStack);
  }
  return { html: output, openStack: Object.freeze([...openStack]) };
}

/** 整块结束：只补齐可省略结束标签的元素，其余保持原样。 */
function closeImpliedEndTagsAtEnd(openStack: string[]): string {
  let output = "";
  while (openStack.length > 0) {
    const top = openStack.at(-1)!;
    // 表格结构标签允许跨 token 延续（CommonMark #190/#191），不在段末补齐。
    if (STATIC_TABLE_TAGS.has(top)) break;
    if (!(top in OPTIONAL_END_TAGS)) break;
    openStack.pop();
    output += `</${top}>`;
  }
  return output;
}

/**
 * 对单个行内 HTML 令牌做分类（tokenizer 用它做开闭配对；与重写器共享同一解析）。
 * 不是标签（无法识别 / 未闭合）时返回 null。
 */
export function classifyRawHtmlTag(raw: string): RawHtmlTagClassification | null {
  const token = readHtmlToken(raw, 0);
  if (!token || token.end !== raw.length) return null;
  if (token.kind === "comment") return { kind: "comment", name: "" };
  if (token.kind === "declaration") return { kind: "declaration", name: "" };
  if (token.kind === "end") return { kind: "end", name: token.name };
  if (token.selfClosing || VOID_HTML_TAGS.has(token.name)) {
    return { kind: "selfClosing", name: token.name };
  }
  return { kind: "open", name: token.name };
}

/** 识别 `start` 处开始的 HTML 令牌；不是标签时返回 null（调用方转义该 `<`）。 */
function readHtmlToken(source: string, start: number): RawHtmlToken | null {
  if (source.startsWith("<!--", start)) {
    // 未闭合的 `<!--` 不是注释令牌：交回调用方把 `<` 转义，绝不吞掉块内余下内容。
    const close = source.indexOf("-->", start + 4);
    if (close === -1) return null;
    const end = close + 3;
    return {
      kind: "comment",
      name: "",
      raw: source.slice(start, end),
      attributes: [],
      selfClosing: false,
      end,
    };
  }
  if (source.startsWith("<![CDATA[", start)) {
    const close = source.indexOf("]]>", start + 9);
    if (close === -1) return null;
    return declarationToken(source, start, close + 3);
  }
  if (source.startsWith("<!", start) || source.startsWith("<?", start)) {
    const close = source.indexOf(">", start + 2);
    if (close === -1) return null;
    return declarationToken(source, start, close + 1);
  }
  const afterBracket = start + 1;
  if (source[afterBracket] === "/") {
    const name = matchTagName(source, afterBracket + 1);
    if (!name) return null;
    const close = source.indexOf(">", name.end);
    if (close === -1) return null;
    return {
      kind: "end",
      name: name.name.toLowerCase(),
      raw: source.slice(start, close + 1),
      attributes: [],
      selfClosing: false,
      end: close + 1,
    };
  }
  const name = matchTagName(source, afterBracket);
  if (!name) return null;
  const tagEnd = findStartTagEnd(source, name.end);
  if (tagEnd === -1) return null;
  const attributeSource = source.slice(name.end, tagEnd);
  const selfClosing = attributeSource.trimEnd().endsWith("/");
  return {
    kind: "start",
    name: name.name.toLowerCase(),
    raw: source.slice(start, tagEnd + 1),
    attributes: parseAttributes(attributeSource),
    selfClosing,
    end: tagEnd + 1,
  };
}

function declarationToken(source: string, start: number, end: number): RawHtmlToken {
  return {
    kind: "declaration",
    name: "",
    raw: source.slice(start, end),
    attributes: [],
    selfClosing: false,
    end,
  };
}

function matchTagName(source: string, index: number): { name: string; end: number } | null {
  TAG_NAME_PATTERN.lastIndex = index;
  const match = TAG_NAME_PATTERN.exec(source);
  if (!match) return null;
  return { name: match[0], end: index + match[0].length };
}

/** 从标签名之后找到结束的 `>`（跳过引号内的字符）；未闭合返回 -1。 */
function findStartTagEnd(source: string, from: number): number {
  let quote: string | null = null;
  for (let index = from; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ">") return index;
  }
  return -1;
}

/** 解析起始标签的属性区（名称小写；引号/无引号取值）。 */
function parseAttributes(source: string): readonly RawHtmlAttribute[] {
  const attributes: RawHtmlAttribute[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    while (
      cursor < source.length &&
      (WHITESPACE_PATTERN.test(source[cursor]!) || source[cursor] === "/")
    ) {
      cursor += 1;
    }
    if (cursor >= source.length) break;
    const nameStart = cursor;
    while (
      cursor < source.length &&
      !WHITESPACE_PATTERN.test(source[cursor]!) &&
      source[cursor] !== "=" &&
      source[cursor] !== ">"
    ) {
      cursor += 1;
    }
    const name = source.slice(nameStart, cursor).toLowerCase();
    while (cursor < source.length && WHITESPACE_PATTERN.test(source[cursor]!)) {
      cursor += 1;
    }
    let value: string | null = null;
    if (source[cursor] === "=") {
      cursor += 1;
      while (cursor < source.length && WHITESPACE_PATTERN.test(source[cursor]!)) {
        cursor += 1;
      }
      const quote = source[cursor];
      if (quote === '"' || quote === "'") {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < source.length && source[cursor] !== quote) {
          cursor += 1;
        }
        value = source.slice(valueStart, cursor);
        if (source[cursor] === quote) cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < source.length && !WHITESPACE_PATTERN.test(source[cursor]!)) {
          cursor += 1;
        }
        value = source.slice(valueStart, cursor);
      }
    }
    if (name.length > 0) {
      attributes.push({ name, value });
    }
  }
  return attributes;
}

interface RenderContext {
  readonly mode: RawHtmlMode;
  readonly allowedTags: ReadonlySet<string> | null;
  readonly openStack: string[];
}

function renderHtmlToken(token: RawHtmlToken, context: RenderContext): string {
  if (token.kind === "comment") {
    // 注释是作者笔记，不是可渲染内容：不进入生产 HTML 的视觉正文。
    return "";
  }
  if (token.kind === "declaration") {
    return escapeHtml(token.raw);
  }
  if (TAGFILTER_BLOCKED_TAGS.has(token.name)) {
    return escapeTagFilteredTag(token.raw);
  }
  const allowedByMode = context.allowedTags
    ? context.allowedTags.has(token.name)
    : STATIC_TABLE_TAGS.has(token.name) || isAllowedHtmlTag(token.name);
  if (!allowedByMode || !isAllowedHtmlTag(token.name)) {
    // 块级：表格结构标签不在 D5 白名单里（编辑区把它们当不支持结构），但生产导出必须能渲染
    // 以前能渲染的安全静态表格，因此单独放行 STATIC_TABLE_TAGS。
    if (!(context.mode === "block" && STATIC_TABLE_TAGS.has(token.name))) {
      return escapeHtml(token.raw);
    }
  }
  if (token.kind === "end") {
    // 块级上下文里只放行「本块内确实开过、且中间没有尚未闭合的更内层元素」的闭标签：
    // 游离的 `</div>` 会关掉导出模板容器或提前结束外层元素。
    if (context.mode === "block") {
      return renderBlockEndTag(token, context);
    }
    return `</${token.name}>`;
  }
  // 省略结束标签的元素（`<li>a<li>b`、`<p>x<p>y`）在遇到下一个兄弟/块级开始标签时
  // 先按 HTML 规则补齐结束标签，保证输出的是正确嵌套的容器结构，而不是把它们当嵌套。
  const impliedClosers = context.mode === "block" ? closeImpliedEndTags(token.name, context) : "";
  const attributes = renderAllowedAttributes(token.name, token.attributes);
  if (attributes === null) {
    // 协议兜底（与编辑区 exclusiveFilter 同规）：整标签剔除，按文本展示原文。
    // 注意：被剔除的标签不压栈，因此也不产生对应的结束标签。
    return impliedClosers + escapeHtml(token.raw);
  }
  if (!token.selfClosing && !VOID_HTML_TAGS.has(token.name)) {
    context.openStack.push(token.name);
  }
  return `${impliedClosers}<${token.name}${attributes}${token.selfClosing ? " /" : ""}>`;
}

/**
 * 块级闭标签：按 HTML 的隐式闭合语义处理。
 *
 * - 栈顶正好是该标签 → 正常闭合；
 * - 栈顶是**可省略结束标签**的元素（`p`/`li`/`dt`/`dd`）且该闭标签在更内层能找到 →
 *   先把这些隐式闭合的元素补齐 `</p>` 等再闭合目标（`<div><p>x</div>` 是合法 HTML）；
 * - 其它情况（游离闭标签、跨越未闭合的 `span`/`div` 等）→ 转义成文本，不伪造结构。
 */
function renderBlockEndTag(token: RawHtmlToken, context: RenderContext): string {
  const stack = context.openStack;
  if (stack.at(-1) === token.name) {
    stack.pop();
    return `</${token.name}>`;
  }
  // 只有在「中间的每一层都可省略结束标签」时才允许补齐，避免把 `</div>` 穿过
  // 未闭合的 `<span>` 当成有效闭标签（那会伪造出作者没写的结构）。
  let implied = 0;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const name = stack[index]!;
    if (name === token.name) break;
    if (!IMPLIED_END_TAGS.has(name)) return escapeHtml(token.raw);
    implied += 1;
  }
  if (stack.length - implied - 1 < 0 || stack[stack.length - implied - 1] !== token.name) {
    return escapeHtml(token.raw);
  }
  let output = "";
  for (let count = 0; count < implied; count += 1) {
    output += `</${stack.pop()}>`;
  }
  stack.pop();
  return `${output}</${token.name}>`;
}

/**
 * 遇到开始标签时，把栈顶可省略结束标签的元素按 HTML 规则补齐并弹出。
 * 返回需要在**本开始标签之前**输出的结束标签串。
 */
function closeImpliedEndTags(nextTagName: string, context: RenderContext): string {
  let output = "";
  for (;;) {
    const top = context.openStack.at(-1);
    if (!top) return output;
    const closesOnTable = TABLE_OPTIONAL_END_TAGS[top]?.includes(nextTagName) ?? false;
    const rule = OPTIONAL_END_TAGS[top];
    if (!closesOnTable && (!rule || !rule.closesOn(nextTagName))) return output;
    context.openStack.pop();
    output += `</${top}>`;
  }
}

/**
 * GFM tagfilter 的精确改写：只把开头的 `<` 换成 `&lt;`（保留 `>` 等字符以匹配 GFM 例 657
 * 的输出），同时转义 `&` 与后续 `<`，确保这段在文本语境里不会再被解析成实体或标签。
 */
function escapeTagFilteredTag(rawTag: string): string {
  const rest = rawTag.slice(1).replace(/&/gu, "&amp;").replace(/</gu, "&lt;");
  return `&lt;${rest}`;
}

/**
 * 只输出白名单登记且未被协议判定拒绝的属性；`null` 表示需要整标签剔除。
 */
/**
 * 表格单元格上的整数跨度属性（`colspan`/`rowspan`）。
 *
 * 只允许**可验证的正整数**（`1`–`1000`，与 HTML 规范的上限量级一致）；`0`、负数、小数、
 * 非数字、超长值一律丢弃。表格以外的标签不接受这两个属性。
 */
const TABLE_SPAN_ATTRS: ReadonlySet<string> = new Set(["colspan", "rowspan"]);
const TABLE_SPAN_TAGS: ReadonlySet<string> = new Set(["td", "th"]);
const TABLE_SPAN_PATTERN = /^[1-9][0-9]{0,3}$/u;

/** 该标签 + 属性是否属于「表格跨度」这一受控扩展（不进入通用白名单）。 */
function isAllowedTableSpan(tagName: string, attributeName: string): boolean {
  return TABLE_SPAN_TAGS.has(tagName) && TABLE_SPAN_ATTRS.has(attributeName);
}

function renderAllowedAttributes(
  tagName: string,
  attributes: readonly RawHtmlAttribute[],
): string | null {
  const allowed = allowedHtmlAttrsFor(tagName);
  const emitted = new Set<string>();
  let output = "";
  for (const attribute of attributes) {
    if (emitted.has(attribute.name)) continue;
    if (isDeniedHtmlAttr(attribute.name)) continue;
    const tableSpan = isAllowedTableSpan(tagName, attribute.name);
    if (!allowed.includes(attribute.name) && !tableSpan) continue;
    if (attribute.value === null) continue;
    if (tableSpan) {
      const value = decodeHtmlAttributeValue(attribute.value).trim();
      if (!TABLE_SPAN_PATTERN.test(value)) continue;
      emitted.add(attribute.name);
      output += ` ${attribute.name}="${value}"`;
      continue;
    }
    const decision = decideSafeUrlAttribute(
      attribute.name,
      attribute.value,
      decodeHtmlAttributeValue,
    );
    if (decision === "drop-tag") return null;
    if (decision === "drop") continue;
    emitted.add(attribute.name);
    const value = escapeHtml(decodeHtmlAttributeValue(attribute.value));
    output += ` ${attribute.name}="${value}"`;
  }
  return output;
}
