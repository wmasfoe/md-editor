import { createHeadingSlugAllocator, slugifyHeading } from "@md-editor/shared";
import { decodeMarkdownEntities } from "@md-editor/shared/html-entities";
import {
  Marked,
  Tokenizer,
  type Links,
  type MarkedExtension,
  type Token,
  type Tokens,
} from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import {
  createFenceIndentTokenizerExtension,
  createReferenceIdentifierTokenizerExtension,
  inlineTokensToPlainText,
  normalizeCodeLang,
} from "./commonmark-compat.ts";
import type {
  BlockToken,
  CalloutToken,
  CompileResult,
  InlineToken,
  ListItemToken,
  StaticToken,
  TableCellToken,
} from "../tokens/types.ts";
import { resolveFrontmatterMetadata } from "@md-editor/markdown-fidelity/frontmatter";
import { defaultCalloutTitle } from "@md-editor/plugin-sdk/callout";
import {
  findTabBlockquoteExtensionStart,
  matchTabBlockquoteFencedExtension,
} from "./commonmark-tab-context.ts";
import { createCommonMarkTabAndLinkExtension } from "./commonmark-tabs-links.ts";
import { createEntityAwareLinkExtension } from "./link-entities.ts";
import { classifyRawHtmlTag, INLINE_HTML_TAGS, isTagfilterBlockedTag } from "../html/raw-html.ts";
import { gfmProtocolAutolinkExtension } from "./gfm-autolink.ts";

const MATH_BLOCK_OPEN_RE = /^\$\$[ \t]*$/;
const MATH_BLOCK_CLOSE_RE = /^\$\$/;
const DIRECTIVE_OPEN_RE = /^:::([a-zA-Z0-9_-]+)(?:[ \t]+([^\r\n]+))?$/;
const DIRECTIVE_CLOSE_RE = /^:::/;

/**
 * Extracts first Heading 1 from Markdown as document title
 */
export function extractDocumentTitle(markdown: string): string | null {
  const match = markdown.match(/^#\s+([^\n]+)/m);
  return match ? (match[1]?.trim() ?? null) : null;
}

/**
 * Generates legacy URL-safe heading anchor id with hyphens replacing non-alphanumeric characters
 */
export function generateLegacyHeadingSlug(text: string): string {
  const plainText = text.replace(/<[^>]+>/g, "").trim();
  return plainText
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\w\u4e00-\u9fa5]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Generates URL-safe heading anchor id following GitHub / GFM standard:
 * - Drops Unicode and ASCII punctuation and symbols (：、？“”‘’（）➔ etc.)
 * - Replaces whitespace with single hyphens
 * - Falls back to legacy slug for purely symbolic text
 */
export function generateHeadingSlug(text: string): string {
  // 单一实现：规则来自 `@md-editor/shared`（与大纲、文档内锚点解析共用）。
  const slug = slugifyHeading(text);
  if (slug.length > 0) {
    return slug;
  }
  // 纯符号标题在历史上回退到 legacy 规则；保留该兜底以免行为回归。
  return generateLegacyHeadingSlug(text);
}

/**
 * marked 默认（纯 CommonMark 语义）的 emStrong 实现，用于把 `_` / `__` 交回标准解析。
 */
const defaultEmStrong = Tokenizer.prototype.emStrong;

/**
 * CJK 友好的强调 / 删除线定界符扩展（对应 CommonMark「CJK-friendly amendments」）。
 *
 * `marked-cjk-friendly` 是上游实现，但它把 CJK 字符整体按标点对待，`_` 家族会比规范修订
 * 更宽松（例如 `这是 _斜体_文字` 会被解析成斜体）。规范修订刻意保留 `_` 的词内限制，
 * 编辑器语法树（`@md-editor/editor` 的 `cjkFriendlyEmphasisMarkdownExtension`）
 * 也按该口径解析，因此这里只让扩展接管 `*` / `**` / `~~`，`_` / `__` 交回 marked 默认实现，
 * 保证「编辑器所见 = 静态渲染所得」。
 */
function createCjkFriendlyTokenizerExtension(): MarkedExtension {
  const cjkTokenizer = markedCjkFriendly().tokenizer;
  const cjkEmStrong = cjkTokenizer?.emStrong;
  const cjkDel = cjkTokenizer?.del;
  if (!cjkEmStrong || !cjkDel) {
    throw new Error("marked-cjk-friendly 未提供 emStrong/del 覆盖，无法接入 CJK 友好解析");
  }
  return {
    tokenizer: {
      emStrong(src, maskedSrc, prevChar = "") {
        return src.startsWith("_")
          ? defaultEmStrong.call(this, src, maskedSrc, prevChar)
          : cjkEmStrong.call(this, src, maskedSrc, prevChar);
      },
      del(src, maskedSrc, prevChar = "") {
        return cjkDel.call(this, src, maskedSrc, prevChar);
      },
    },
  };
}

/**
 * Configures a dedicated Marked instance with math, highlight, and directive extensions
 *
 * 同时接入 CJK 友好的强调/删除线定界符判定：中文标点旁的 `**加粗**`、`~~删除~~`
 * 不再退化成字面文本或跳对错配。
 */
function createMarkedLexer(): Marked {
  const marked = new Marked();

  marked.use(createCjkFriendlyTokenizerExtension());
  marked.use(createFenceIndentTokenizerExtension());
  marked.use(createReferenceIdentifierTokenizerExtension());
  // #370 tab 扩展注册顺序：fence/ref (#368) 之后、实体 (#369) 之前。
  marked.use(createCommonMarkTabAndLinkExtension());

  // 链接目的地/标题的实体解码必须在词法层看原文完成（marked 已先去反斜杠转义），
  // 否则会把 `\&amp;` 这类转义输入二次解码。见 `link-entities.ts`。
  marked.use(createEntityAwareLinkExtension());

  // GFM §6.9 裸协议自动链接（`mailto:` / `xmpp:`）：独立挂载点，不改动 marked 的 url tokenizer。
  marked.use(gfmProtocolAutolinkExtension);

  marked.use({
    gfm: true,
    breaks: false,
    extensions: [
      // 1. Math Block: $$ ... $$
      {
        name: "math_block",
        level: "block",
        start(src: string) {
          const tabStart = findTabBlockquoteExtensionStart(
            this.lexer,
            src,
            MATH_BLOCK_OPEN_RE,
            MATH_BLOCK_CLOSE_RE,
          );
          if (tabStart !== null) {
            return tabStart;
          }
          return src.indexOf("$$");
        },
        tokenizer(src: string) {
          const tabMatch = matchTabBlockquoteFencedExtension(
            this.lexer,
            src,
            MATH_BLOCK_OPEN_RE,
            MATH_BLOCK_CLOSE_RE,
          );
          if (tabMatch !== null) {
            if (!tabMatch.matched) {
              return undefined;
            }
            const token = {
              type: "math_block",
              raw: tabMatch.raw,
              text: tabMatch.bodyRawRest.trim(),
            };
            tabMatch.registerPublicRaw(token);
            return token;
          }
          const match = /^\$\$[\r\n]+([\s\S]*?)[\r\n]+\$\$/.exec(src);
          if (match) {
            return {
              type: "math_block",
              raw: match[0],
              text: match[1].trim(),
            };
          }
          return undefined;
        },
      },
      // 2. Math Inline: $...$
      {
        name: "math_inline",
        level: "inline",
        start(src: string) {
          return src.indexOf("$");
        },
        tokenizer(src: string) {
          const match = /^\$([^$\r\n]+?)\$/.exec(src);
          if (match && !/^\s/.test(match[1]) && !/\s$/.test(match[1])) {
            return {
              type: "math_inline",
              raw: match[0],
              text: match[1],
            };
          }
          return undefined;
        },
      },
      // 3. Highlight: ==...==
      {
        name: "highlight",
        level: "inline",
        start(src: string) {
          return src.indexOf("==");
        },
        tokenizer(src: string) {
          const match = /^==((?:[^\s=]|(?:\s+[^\s=]))*?)==/.exec(src);
          if (match && match[1]) {
            return {
              type: "highlight",
              raw: match[0],
              text: match[1],
              tokens: this.lexer.inlineTokens(match[1]),
            };
          }
          return undefined;
        },
      },
      // 4. Container Directive: :::tip [optional title] ... :::
      {
        name: "directive_container",
        level: "block",
        start(src: string) {
          const tabStart = findTabBlockquoteExtensionStart(
            this.lexer,
            src,
            DIRECTIVE_OPEN_RE,
            DIRECTIVE_CLOSE_RE,
          );
          if (tabStart !== null) {
            return tabStart;
          }
          return src.indexOf(":::");
        },
        tokenizer(src: string) {
          const tabMatch = matchTabBlockquoteFencedExtension(
            this.lexer,
            src,
            DIRECTIVE_OPEN_RE,
            DIRECTIVE_CLOSE_RE,
          );
          if (tabMatch !== null) {
            if (!tabMatch.matched) {
              return undefined;
            }
            const directiveType = tabMatch.openMatch[1]!.toLowerCase();
            const customTitle = (tabMatch.openMatch[2] || "").trim();
            const body = tabMatch.bodyRawRest;
            const token = {
              type: "directive_container",
              raw: tabMatch.raw,
              directiveType,
              title: customTitle,
              body,
              tokens: tabMatch.runBody((bodyExpanded) => this.lexer.blockTokens(bodyExpanded)),
            };
            tabMatch.registerPublicRaw(token);
            return token;
          }
          const match = /^:::([a-zA-Z0-9_-]+)(?:[ \t]+([^\r\n]+))?[\r\n]+([\s\S]*?)[\r\n]+:::/.exec(
            src,
          );
          if (match) {
            const directiveType = match[1].toLowerCase();
            const customTitle = (match[2] || "").trim();
            const body = match[3] || "";
            return {
              type: "directive_container",
              raw: match[0],
              directiveType,
              title: customTitle,
              body,
              tokens: this.lexer.blockTokens(body),
            };
          }
          return undefined;
        },
      },
    ],
  });

  return marked;
}

const markedLexer = createMarkedLexer();

/**
 * 用**文档同一张链接引用表**解析一段内联内容。
 *
 * `markedLexer.lexer()` 每次都会新建 Lexer，`links` 从空开始；callout 正文如果
 * 单独重新 lex，既看不到文档其它位置的定义，自己内部的定义也无法回传给文档。
 * 这里复用文档的 `links` 对象（marked 的 `TokensList.links`），让链接引用定义按
 * 文档顺序首次胜出，前后引用都能解析。
 */
function lexInlineWithLinks(markdown: string, links: Links): Token[] {
  const lexer = new markedLexer.Lexer(markedLexer.defaults);
  lexer.tokens.links = links;
  return lexer.inlineTokens(markdown);
}

/** GFM Alert / callout 标记行：`[!TYPE]` 加可选同行标题。只允许出现在引用块首块。 */
const CALLOUT_MARKER =
  /^[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|DANGER)\](?:[ \t]+([^\r\n]+))?(?:\r?\n([\s\S]*))?$/i;

/**
 * 把引用块转换成 callout / GFM Alert，不是 callout 时返回 undefined。
 *
 * 正文取自**已解析的引用块子树**：定义已在文档 lex 阶段按顺序登记到 `links`，
 * 因此 callout 内外的引用互相可见。标记行与正文同一段时（中间没有空行/其它块），
 * 该段剩余文本用共享 `links` 做内联解析，保持「段落续行」语义（不会被误判成代码块）。
 */
function convertBlockquoteToCallout(
  bq: Tokens.Blockquote,
  allocateSlug: (source: string) => string,
  links: Links,
): CalloutToken | undefined {
  const tokens = bq.tokens;
  if (!tokens || tokens.length === 0) return undefined;

  // 引用块开头的空行 token（`>\n> [!NOTE]`）此前被 `text.trim()` 忽略，这里同样跳过。
  const markerIndex = tokens.findIndex((token) => token.type !== "space");
  const first = markerIndex === -1 ? undefined : tokens[markerIndex];
  if (!first || first.type !== "paragraph") return undefined;

  const paragraph = first as Tokens.Paragraph;
  // 检测 / 标题 / 公开 AST 字段 `bodyText` 保持旧口径（基于整个引用块去掉 `>` 后的文本，
  // 多块正文如 `> [!NOTE] T\n>\n> para` 的 bodyText 仍是 `para`）；
  // 正文子树则取自已解析 token（见下）。
  const match = CALLOUT_MARKER.exec(bq.text.trim());
  if (!match) return undefined;

  const calloutType = match[1]?.toLowerCase() ?? "info";
  const customTitle = match[2]?.trim();
  const bodyText = (match[3] ?? "").trim();

  const bodyTokens: Token[] = [];
  // 只有标记行与正文同一段时，该段剩余文本需要用共享 links 的内联解析单独产出一个
  // 段落 token；标记行后另起段落 / 列表等块已原样在 tokens.slice(markerIndex + 1) 中。
  const remainder = CALLOUT_MARKER.exec(paragraph.text)?.[3];
  if (remainder && remainder.trim().length > 0) {
    bodyTokens.push({
      type: "paragraph",
      raw: remainder,
      text: remainder,
      tokens: lexInlineWithLinks(remainder, links),
    } as Token);
  }
  bodyTokens.push(...tokens.slice(markerIndex + 1));

  return {
    type: "callout",
    raw: bq.raw,
    calloutType,
    title: customTitle || defaultCalloutTitle(calloutType),
    bodyText,
    tokens: convertBlockTokens(bodyTokens, allocateSlug, links),
  };
}

/**
 * 内联 token 的上下文。
 *
 * `inTableCell`：当前内联内容属于**表格单元格**（GFM 表格里唯一允许的换行是内联 `<br>`）。
 * 该上下文在单元格入口带入，并在强调 / 删除线 / 高亮 / 链接等内联容器内**继续传递** ——
 * 只作用于表格单元格等于整棵内联子树，而不是只看顶层 token。
 */
interface InlineContext {
  readonly inTableCell?: boolean;
  /**
   * 是否对文本令牌做实体解码（默认 true）。自动链接 / GFM 裸 URL 的可见文本是**字面 URL**
   * （CommonMark §6.5：autolink 内不识别实体），必须关闭解码，否则可见文本与 href 会分叉。
   */
  readonly decodeEntities?: boolean;
}

/**
 * 表格单元格里唯一算「换行」的内联 HTML：无属性 `<br>` 的三种合法拼写。
 *
 * 必须**按解析出的 HTML token** 判定（不是对原始字符串做全局替换）：
 * `` `a<br>b` `` 是代码 span、`[l](<br>)` 是链接目的地、`a\<br>b` 是被转义的文本、
 * `&lt;br&gt;` 是字面实体 —— 它们都不是内联 HTML，也就不可能命中这里。
 * 带属性（`<br class="x">`）的标签同样不算：它不是「无属性 br」，不得被放行成换行。
 */
const TABLE_CELL_LINE_BREAK_TAG = /^<br\s*\/?>$/iu;

/**
 * 行内格式标签（`strong`/`em`/`b`/`i`）：源串未闭合时**保留为 HTML 元素**，并在所属内联
 * 容器末尾按栈逆序**补上显式结束标签**（封边）。
 *
 * 为什么不能「让浏览器在块边界自己闭合」：HTML 的格式化元素会进入 active formatting
 * elements 列表，跨块时浏览器会**重建**它们，未闭合的 `<strong>` 会把样式带到下一段 /
 * 列表项 / 引用里（实测 Chromium & WebKit：`<ul><li>A<strong>B</li><li>next</li></ul>` 的
 * 第二个 `li` 被套上 `<strong>`）。因此必须在容器边界封边，而不是依赖浏览器行为。
 *
 * GFM 例 657（`<strong> <title> <style> <em>`）用的正是这两个标签：它们保留为 HTML 元素
 * 并与 tagfilter 共存，唯一的差异是容器末尾多了 `</em></strong>`（见规范文档的「序列化差异」）。
 * 其余行内标签（`a`/`u`/`kbd`/`del`/`span`…）未闭合时**降级成字面文本**，绝不封边放行。
 */
const INLINE_FORMAT_TAGS: ReadonlySet<string> = new Set(["strong", "em", "b", "i"]);

/** 容器末尾为未闭合格式标尺补上的结束标签令牌（逆序：内层先闭）。 */
function closingTagToken(name: string): InlineToken {
  return { type: "inline_html", raw: `</${name}>` };
}

/** 表格单元格内联上下文（共享同一个只读对象，避免每格分配）。 */
const TABLE_CELL_CONTEXT: InlineContext = Object.freeze({ inTableCell: true });

/**
 * Converts Marked inline tokens to StaticToken[]
 */
function convertInlineTokens(
  tokens?: Token[],
  context: InlineContext = {},
): InlineToken[] | undefined {
  if (!tokens || tokens.length === 0) return undefined;

  const result: InlineToken[] = [];

  for (const t of tokens) {
    switch (t.type) {
      case "text": {
        // CommonMark §2.5：实体引用在**语义层**解码一次（渲染文本输出时仍照常转义）。
        // marked 的文本令牌保留实体原文（`&amp;`），直接 escape 会变成 `&amp;amp;`；
        // 代码跨度/块不走这条路径，反斜杠转义（`\&`）也已由 marked 拆成 escape 令牌，不受影响。
        // 自动链接 / GFM 裸 URL 的文本是字面 URL：不解析实体（与 href 保持一致）。
        const text = (t as Tokens.Text).text;
        result.push({
          type: "text",
          raw: t.raw,
          text: context.decodeEntities === false ? text : decodeMarkdownEntities(text),
        });
        break;
      }
      case "strong":
        result.push({
          type: "bold",
          raw: t.raw,
          text: (t as Tokens.Strong).text,
          tokens: convertInlineTokens((t as Tokens.Strong).tokens, context),
        });
        break;
      case "em":
        result.push({
          type: "italic",
          raw: t.raw,
          text: (t as Tokens.Em).text,
          tokens: convertInlineTokens((t as Tokens.Em).tokens, context),
        });
        break;
      case "del":
        result.push({
          type: "strikethrough",
          raw: t.raw,
          text: (t as Tokens.Del).text,
          tokens: convertInlineTokens((t as Tokens.Del).tokens, context),
        });
        break;
      case "highlight": {
        const hToken = t as Token & { text: string; tokens?: Token[] };
        result.push({
          type: "highlight",
          raw: hToken.raw,
          text: hToken.text,
          tokens: convertInlineTokens(hToken.tokens, context),
        });
        break;
      }
      case "codespan":
        result.push({
          type: "inline_code",
          raw: t.raw,
          code: (t as Tokens.Codespan).text,
        });
        break;
      case "math_inline": {
        const mToken = t as Token & { text: string };
        result.push({
          type: "math_inline",
          raw: mToken.raw,
          math: mToken.text,
        });
        break;
      }
      case "link": {
        const link = t as Tokens.Link;
        // 自动链接（`<https://…>`）与 GFM 裸 URL 的原文不含 `[`：它们的文本是字面 URL，
        // 不参与实体解码（CommonMark §6.5；否则可见文本解码、href 不解码会分叉）。
        const literalLink = !link.raw.includes("[");
        const linkContext: InlineContext = literalLink
          ? { ...context, decodeEntities: false }
          : context;
        result.push({
          type: "link",
          raw: link.raw,
          href: link.href,
          title: link.title ?? undefined,
          text: link.text,
          tokens: convertInlineTokens(link.tokens, linkContext),
        });
        break;
      }
      case "image": {
        const img = t as Tokens.Image;
        result.push({
          type: "image",
          raw: img.raw,
          href: img.href,
          title: img.title ?? undefined,
          // CommonMark §6.4：alt 取已解析描述 token 的纯文本，空描述为 ""。
          alt: inlineTokensToPlainText(img.tokens, img.text),
        });
        break;
      }
      case "html": {
        // 表格单元格里的无属性 `<br>` 是**换行本身**（GFM 表格不承载源码换行），
        // 转成 `br` token 后由 HTML 发射器输出 `<br />`。
        // 表格单元格内其它任何内联 HTML（带属性 br、kbd、span、任意标签）保持既有表格约定：
        // 降级成转义文本，由表格 worker 在其投影里消费同一规则。
        if (context.inTableCell === true) {
          if (TABLE_CELL_LINE_BREAK_TAG.test(t.raw)) {
            result.push({ type: "br", raw: t.raw });
            break;
          }
          result.push({
            type: "text",
            raw: t.raw,
            text: (t as { text?: string }).text ?? t.raw,
          });
          break;
        }
        // 正文内联 raw HTML：保留原文交给发射器按 GFM tagfilter + 白名单清洗
        // （与块级 html_block 同一入口，见 `html/raw-html.ts`）。注释在发射时被剔除，
        // 因此不产生可见正文。
        result.push({ type: "inline_html", raw: t.raw });
        break;
      }
      case "escape":
        // 反斜杠转义（`\*`、`\&`…）：marked 已给出被转义的那个字面字符。
        // 它不参与实体识别（`\&amp;` 是字面 `&amp;`），因此**不得**再解实体。
        result.push({
          type: "text",
          raw: t.raw,
          text: (t as { text?: string }).text ?? t.raw,
        });
        break;
      case "br":
        // CommonMark §6.7 硬换行（`\` + 换行 / 行尾两个以上空格 + 换行）。
        // **必须显式保留 token 身份**：一旦落到下面的 default 分支，`raw`（`"\\\n"` /
        // `"  \n"`）会被当成普通文本转义输出 —— 导出的 `<p>` 里只剩字面反斜杠与行尾空格，
        // `<br>` 丢失，段内换行在浏览器里塌成空格（实测基线即如此）。
        result.push({ type: "br", raw: t.raw });
        break;
      default:
        result.push({
          type: "text",
          raw: t.raw,
          text: (t as { text?: string }).text ?? t.raw,
        });
        break;
    }
  }

  balanceInlineHtmlTokens(result);
  return result;
}

/**
 * 行内 HTML 开闭配对（**只在一个内联令牌数组内**，按源顺序栈匹配）：
 * - 白名单行内子集之外（含块级 `div`/`pre`/`p`…）、错配、未闭合的开/闭标签一律降级成文本令牌
 *   （发射时转义显示），绝不把游离的 `</div>` 或未闭合的 `<pre>` 放给生产 HTML；
 * - 注释 / 声明不参与配对（注释在发射时剔除，声明按文本转义）。
 *
 * **跨块泄漏是这里的核心不变量**：未闭合的行内标签若原样输出，浏览器会把后续内容吞进该
 * 元素（格式与链接延伸到下一段 / 列表项 / 引用）。令牌数组天然按内联容器（段落 / 标题 /
 * 表格单元格 / 列表项文本）切分，因此「在数组结束时仍未闭合」就等于「跨块」：
 * - 行内格式标签（`strong`/`em`/`b`/`i`）保留为 HTML 元素，并在**容器末尾补上显式结束标签**
 *  （按栈逆序，内层先闭）—— 不能指望浏览器在块边界自行闭合，格式化元素会被跨块重建；
 * - 其余标签（`a`/`u`/`kbd`/`del`/`span`…）一律降级成字面文本，绝不封边放行。
 */
function balanceInlineHtmlTokens(tokens: InlineToken[]): void {
  const openStack: Array<{ name: string; index: number }> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.type !== "inline_html") continue;
    const classification = classifyRawHtmlTag(token.raw);
    if (!classification) {
      tokens[index] = { type: "text", raw: token.raw, text: token.raw };
      continue;
    }
    if (classification.kind === "comment" || classification.kind === "declaration") {
      continue;
    }
    // GFM tagfilter 黑名单交给发射器按“只把开头 < 换成 &lt;”精确改写（GFM 例 657）。
    if (isTagfilterBlockedTag(classification.name)) continue;
    if (!INLINE_HTML_TAGS.has(classification.name)) {
      tokens[index] = { type: "text", raw: token.raw, text: token.raw };
      continue;
    }
    if (classification.kind === "open") {
      openStack.push({ name: classification.name, index });
      continue;
    }
    if (classification.kind === "selfClosing") continue;
    const top = openStack.at(-1);
    if (!top || top.name !== classification.name) {
      tokens[index] = { type: "text", raw: token.raw, text: token.raw };
      continue;
    }
    openStack.pop();
  }
  // 数组结束仍未闭合 → 跨块（或本段内根本没闭合）。两类处理：
  // 1）行内格式标签保留为 HTML 元素，并在容器末尾按栈**逆序**补上显式结束标签（封边）；
  // 2）其余标签降级成字面文本，绝不延伸到下一块。
  // 注意：这里不特判任何官方样例 —— GFM 例 657 的 `<strong>`/`<em>` 走的正是这条通用规则。
  const pendingClosers: string[] = [];
  for (const unclosed of openStack) {
    if (INLINE_FORMAT_TAGS.has(unclosed.name)) {
      pendingClosers.push(unclosed.name);
      continue;
    }
    const token = tokens[unclosed.index];
    if (token) tokens[unclosed.index] = { type: "text", raw: token.raw, text: token.raw };
  }
  for (const name of pendingClosers.toReversed()) {
    tokens.push(closingTagToken(name));
  }
}

/**
 * Converts Marked list item tokens to StaticToken[]
 */
function convertListItemTokens(
  tokens: Token[],
  loose: boolean | undefined,
  /**
   * 文档级 slug 分配器。
   *
   * **必须由调用方传入**：列表项里的 `# 标题` 是文档级标题，若不共享文档分配器，
   * `convertBlockTokens` 会用默认参数新建一个 —— 它与文档其余部分互不知情，
   * 于是 `# A` + `- # A` 产出两个相同的 `id="a"`（实测）。
   */
  allocateSlug: (source: string) => string = createHeadingSlugAllocator(),
  links: Links = Object.create(null),
): StaticToken[] {
  const result: StaticToken[] = [];

  for (const t of tokens) {
    // 1. 任务列表复选框标记符：已由 ListItemToken 的 task/checked 属性全权托管，此处跳过以避免被降级为额外段落文本
    if (t.type === "checkbox") {
      continue;
    }
    // 2. 纯空白节点跳过
    if (t.type === "space") {
      continue;
    }
    // 3. 紧凑列表文本行：marked 在紧凑模式下会将行内标记包装于 Tokens.Text 中
    if (t.type === "text") {
      const txt = t as Tokens.Text;
      const inlines = convertInlineTokens(txt.tokens);
      if (inlines && inlines.length > 0) {
        result.push(...inlines);
      } else {
        result.push({
          type: "text",
          raw: txt.raw,
          text: txt.text,
        });
      }
      continue;
    }
    // 4. 其他块级节点（如 paragraph, list, code, blockquote, table 等）走常规块转换
    const blocks = convertBlockTokens([t], allocateSlug, links);
    // 若当前列表项为紧凑模式且块仅为单个普通段落，将其展开为纯内联 token，防止在 <li> 中产生多余 <p> 标签引发换行和边距
    if (!loose && blocks.length === 1 && blocks[0].type === "paragraph") {
      const p = blocks[0];
      if (p.tokens && p.tokens.length > 0) {
        result.push(...p.tokens);
      } else {
        result.push({
          type: "text",
          raw: p.raw,
          text: p.text,
        });
      }
    } else {
      result.push(...blocks);
    }
  }

  return result;
}

/**
 * Converts Marked block tokens to StaticToken[]
 */
function convertBlockTokens(
  tokens: Token[],
  allocateSlug: (source: string) => string = createHeadingSlugAllocator(),
  links: Links = Object.create(null),
): BlockToken[] {
  const result: BlockToken[] = [];

  for (const t of tokens) {
    switch (t.type) {
      case "heading": {
        const h = t as Tokens.Heading;
        // 锚点分配**必须与已发布版本逐字一致**：CommonMark 不规定标题 id，beta 已发出的
        // 深链（`#aampb`、`#a-amp-b`）不能因为本 PR 解码实体而失效。因此 slug 仍按**源码
        // 拼写**（剥掉真实 HTML 标签后）计算，实体解码只作用于渲染出的可见文本
        // （`tokens` 里的文本令牌）—— 两者互不影响，也不新增任何 slug 规则。
        const plain = h.text.replace(/<[^>]+>/g, "").trim();
        result.push({
          type: "heading",
          raw: h.raw,
          level: h.depth as 1 | 2 | 3 | 4 | 5 | 6,
          text: h.text,
          id: allocateSlug(plain),
          tokens: convertInlineTokens(h.tokens),
        });
        break;
      }
      case "paragraph": {
        const p = t as Tokens.Paragraph;
        result.push({
          type: "paragraph",
          raw: p.raw,
          text: p.text,
          tokens: convertInlineTokens(p.tokens),
        });
        break;
      }
      case "code": {
        const c = t as Tokens.Code;
        result.push({
          type: "code_block",
          raw: c.raw,
          code: c.text,
          lang: normalizeCodeLang(c.lang),
        });
        break;
      }
      case "blockquote": {
        const bq = t as Tokens.Blockquote;
        const callout = convertBlockquoteToCallout(bq, allocateSlug, links);
        if (callout) {
          result.push(callout);
        } else {
          result.push({
            type: "blockquote",
            raw: bq.raw,
            text: bq.text,
            tokens: bq.tokens ? convertBlockTokens(bq.tokens, allocateSlug, links) : undefined,
          });
        }
        break;
      }
      case "directive_container": {
        const dc = t as Token & {
          directiveType: string;
          title: string;
          body: string;
          tokens?: Token[];
        };
        const title = dc.title || defaultCalloutTitle(dc.directiveType);
        result.push({
          type: "callout",
          raw: dc.raw,
          calloutType: dc.directiveType,
          title,
          bodyText: dc.body,
          tokens: dc.tokens ? convertBlockTokens(dc.tokens, allocateSlug, links) : undefined,
        });
        break;
      }
      case "def":
        // CommonMark §4.7：链接引用定义是文档级元数据，不是可见块，不输出任何内容。
        // marked 已在 blockTokens 阶段按文档顺序把定义登记进 `tokens.links`
        //（首次定义胜出），这里只需丢弃 token；直接使用它的正文解析会得到错误链接。
        break;
      case "math_block": {
        const mb = t as Token & { text: string };
        result.push({
          type: "math_block",
          raw: mb.raw,
          math: mb.text,
        });
        break;
      }
      case "table": {
        const tb = t as Tokens.Table;
        const header: TableCellToken[] = tb.header.map((cell) => ({
          text: cell.text,
          tokens: convertInlineTokens(cell.tokens, TABLE_CELL_CONTEXT),
          align: tb.align[headerAlignIndex(tb, cell)] ?? null,
        }));
        const rows: TableCellToken[][] = tb.rows.map((row) =>
          row.map((cell, colIdx) => ({
            text: cell.text,
            tokens: convertInlineTokens(cell.tokens, TABLE_CELL_CONTEXT),
            align: tb.align[colIdx] ?? null,
          })),
        );
        result.push({
          type: "table",
          raw: tb.raw,
          header,
          rows,
        });
        break;
      }
      case "list": {
        const lst = t as Tokens.List;
        const items: ListItemToken[] = lst.items.map((item) => ({
          type: "list_item",
          raw: item.raw,
          task: item.task,
          checked: item.checked,
          loose: item.loose,
          text: item.text,
          tokens: item.tokens
            ? convertListItemTokens(item.tokens, item.loose, allocateSlug, links)
            : undefined,
        }));
        result.push({
          type: "list",
          raw: lst.raw,
          ordered: lst.ordered,
          // CommonMark §5.3：有序列表起始编号必须保留 —— `0.` 的 0 不是「缺省」，
          // 旧写法 `lst.start ? ... : undefined` 会把 0 当 falsy 丢掉（CM #267）。
          start: lst.ordered && typeof lst.start === "number" ? lst.start : undefined,
          items,
        });
        break;
      }
      case "hr":
        result.push({
          type: "thematic_break",
          raw: t.raw,
        });
        break;
      case "html":
        result.push({
          type: "html_block",
          raw: t.raw,
          text: (t as Tokens.HTML).text,
        });
        break;
      case "space":
        // Skip purely whitespace spacing tokens in AST output
        break;
      default:
        result.push({
          type: "paragraph",
          raw: t.raw,
          text: (t as { text?: string }).text ?? t.raw,
        });
        break;
    }
  }

  return result;
}

function headerAlignIndex(table: Tokens.Table, cell: Tokens.TableCell): number {
  return table.header.indexOf(cell);
}

/**
 * 仅当语义判定为有效 YAML 元数据时剥离文首块，返回原文写法（不改写 CRLF）的
 * frontmatterRaw 与正文。语义判定坐标基于归一化换行，这里按**原文行数**重新定位
 * 围栏行，避免 CRLF 文档剥错偏移；关闭围栏在 EOF（无尾随换行）同样合法。
 */
function stripFrontmatterMetadata(content: string): { raw: string; body: string } | null {
  const resolution = resolveFrontmatterMetadata(content);
  if (resolution.status !== "metadata" || !resolution.range) return null;
  const range = resolution.range;
  if (range.status !== "closed") return null;
  const normalizedLineCount = (range.raw.match(/\n/g)?.length ?? 0) + 1;
  const lineStarts: number[] = [0];
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (char === "\n") {
      lineStarts.push(index + 1);
    } else if (char === "\r") {
      if (content[index + 1] === "\n") index += 1;
      lineStarts.push(index + 1);
    }
  }
  const contentStart = lineStarts[1];
  const closingLineStart = lineStarts[normalizedLineCount - 1];
  if (contentStart === undefined || closingLineStart === undefined) return null;
  const bodyStart = lineStarts[normalizedLineCount] ?? content.length;
  return {
    raw: content.slice(contentStart, closingLineStart).replace(/(?:\r\n|\r|\n)$/u, ""),
    body: content.slice(bodyStart),
  };
}

export interface TokenizeOptions {
  /** Document title override */
  title?: string;
  /** Max bytes to process before truncating (default: 2MB) */
  maxBytes?: number;
}

/**
 * Parses Markdown source into structured tokens (AST), extracting frontmatter and title.
 */
export function tokenizeMarkdown(markdown: string, options: TokenizeOptions = {}): CompileResult {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  let content = markdown;
  let isTruncated = false;

  if (typeof TextEncoder !== "undefined" && typeof TextDecoder !== "undefined") {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(content);
    if (bytes.length > maxBytes) {
      const truncatedBytes = bytes.slice(0, maxBytes);
      content = new TextDecoder("utf-8", { fatal: false }).decode(truncatedBytes);
      isTruncated = true;
    }
  } else if (content.length > maxBytes) {
    content = content.slice(0, maxBytes);
    isTruncated = true;
  }

  // 仅「闭合、YAML 无错、顶层映射且有非空键」的元数据 frontmatter 才作为静态元数据剥离；
  // 文首分隔线 / Setext 标题 / 普通正文 / 无效或未闭合 YAML 都按 Markdown 原文留下。
  let frontmatterRaw: string | undefined;
  const frontmatter = stripFrontmatterMetadata(content);
  if (frontmatter) {
    frontmatterRaw = frontmatter.raw;
    content = frontmatter.body;
  }

  if (isTruncated) {
    content +=
      "\n\n---\n\n> ⚠️ *文档体积较大（超过 2MB），仅展示前 2MB 内容。完整编辑与查阅请在 Inkpoint 中打开。*";
  }

  const title = options.title || extractDocumentTitle(content) || "Untitled";

  if (!content.trim()) {
    return {
      tokens: [],
      title,
      frontmatterRaw,
    };
  }

  const markedTokens = markedLexer.lexer(content);
  const staticTokens = convertBlockTokens(
    markedTokens,
    createHeadingSlugAllocator(),
    markedTokens.links,
  );

  return {
    tokens: staticTokens,
    title,
    frontmatterRaw,
  };
}
