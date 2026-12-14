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
export function rewriteRawHtml(raw: string, mode: RawHtmlMode = "block"): string {
  const allowedTags = mode === "inline" ? INLINE_HTML_TAGS : null;
  const openStack: string[] = [];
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
  const allowedByMode = context.allowedTags ? context.allowedTags.has(token.name) : true;
  if (!allowedByMode || !isAllowedHtmlTag(token.name)) {
    return escapeHtml(token.raw);
  }
  if (token.kind === "end") {
    // 块级上下文里只放行「本块内已输出过对应开标签」的闭标签：游离的 `</div>` 会关掉导出
    // 模板容器或提前结束外层元素。行内上下文的配对由 tokenizer 的平衡栈保证。
    if (context.mode === "block") {
      if (context.openStack.at(-1) !== token.name) {
        return escapeHtml(token.raw);
      }
      context.openStack.pop();
    }
    return `</${token.name}>`;
  }
  const attributes = renderAllowedAttributes(token.name, token.attributes);
  if (attributes === null) {
    // 协议兜底（与编辑区 exclusiveFilter 同规）：整标签剔除，按文本展示原文。
    return escapeHtml(token.raw);
  }
  if (!token.selfClosing && !VOID_HTML_TAGS.has(token.name)) {
    context.openStack.push(token.name);
  }
  return `<${token.name}${attributes}${token.selfClosing ? " /" : ""}>`;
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
    if (!allowed.includes(attribute.name)) continue;
    if (attribute.value === null) continue;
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
