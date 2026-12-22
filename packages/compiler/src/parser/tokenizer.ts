import { createHeadingSlugAllocator, slugifyHeading } from "@md-editor/shared";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { Marked, type Token, type Tokens } from "marked";
import type {
  BlockToken,
  CompileResult,
  InlineToken,
  ListItemToken,
  StaticToken,
  TableCellToken,
} from "../tokens/types.ts";
import { defaultCalloutTitle } from "@md-editor/plugin-sdk/callout";
import { decodeCharacterReferences } from "./character-references.ts";
import { buildContinuationView, type ContinuationView } from "./continuation.ts";
import {
  findContainerLeakLine,
  findNestedBlockquoteLeak,
  insertOuterBlockquoteBlank,
} from "./container-boundary.ts";
import { relexHardBreakBeforeLineBreakTag, hasLazyLineBreakTagLine } from "./hard-break-repair.ts";
import { isAutolinkToken, toPlainText } from "./inline-text.ts";
import { buildListItemTokens, relaxedTaskListTokenizer } from "./task-list.ts";
import { createCjkFriendlyTokenizerExtension } from "./cjk-emphasis-tokenizer.ts";
import { linkSyntaxTokenizer, readRawLinkSource } from "./link-syntax.ts";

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
 * Configures a dedicated Marked instance with math, highlight, and directive extensions
 *
 * 同时接入 CJK 友好的强调/删除线定界符判定：中文标点旁的 `**加粗**`、`~~删除~~`
 * 不再退化成字面文本或跳对错配。
 */
function createMarkedLexer(): Marked {
  const marked = new Marked();

  marked.use(createCjkFriendlyTokenizerExtension());

  marked.use({
    gfm: true,
    breaks: false,
    // 任务列表项：空项与嵌套空项的识别修复（见 task-list.ts）。
    tokenizer: { ...relaxedTaskListTokenizer, ...linkSyntaxTokenizer },
    extensions: [
      // 1. Math Block: $$ ... $$
      {
        name: "math_block",
        level: "block",
        start(src: string) {
          return src.indexOf("$$");
        },
        tokenizer(src: string) {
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
          return src.indexOf(":::");
        },
        tokenizer(src: string) {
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

/** 还原容器字段的原始 raw/text；无续行视图时保持原值。 */
const restoreContainerField = (
  view: ContinuationView | null,
  raw: string,
  token: Token,
  field: "raw" | "text",
): string => (view ? view.restoreRaw(raw, token, field) : raw);

/**
 * Converts Marked inline tokens to StaticToken[]
 */
function convertInlineTokens(tokens?: Token[], decodeEntities = true): InlineToken[] | undefined {
  if (!tokens || tokens.length === 0) return undefined;

  const result: InlineToken[] = [];
  // CommonMark 6.7：硬换行后下一行行首空白被忽略。仅对真实词法硬换行 `br`
  //（行尾两空格以上 / 反斜杠 + LF）生效；HTML 的 `<br>` 是 `html` token，不在此列。
  let afterHardBreak = false;

  for (const t of tokens) {
    switch (t.type) {
      case "checkbox":
        // 宽松列表：marked 把任务复选框作为首段 paragraph 的首个 inline 子节点，
        // 该复选框已由 ListItemToken 的 task/checked 渲染为受控 input。
        // 这里只跳过这一个真实 checkbox token，后续正文（含第二个合法 `[x]`、行内代码、链接）原样保留；
        // 不做字面前缀剥离，避免误删正文。
        continue;
      case "text": {
        const rawText = (t as Tokens.Text).text;
        // 解码前只剪源码行首 ASCII 空格/Tab：`&#32;`、`&nbsp;` 是正文，`raw` 不动。
        const text = afterHardBreak ? rawText.replace(/^[ \t]+/, "") : rawText;
        result.push({
          type: "text",
          raw: t.raw,
          // 普通文本是字符引用的语法角色：按语义解码一次（代码、转义、原生 HTML 不走这里）；
          // 自动链接的子 text 是地址字面量，decodeEntities=false 时不解码。
          text: decodeEntities ? decodeCharacterReferences(text) : text,
        });
        break;
      }
      case "strong":
        result.push({
          type: "bold",
          raw: t.raw,
          text: (t as Tokens.Strong).text,
          tokens: convertInlineTokens((t as Tokens.Strong).tokens, decodeEntities),
        });
        break;
      case "em":
        result.push({
          type: "italic",
          raw: t.raw,
          text: (t as Tokens.Em).text,
          tokens: convertInlineTokens((t as Tokens.Em).tokens, decodeEntities),
        });
        break;
      case "del":
        result.push({
          type: "strikethrough",
          raw: t.raw,
          text: (t as Tokens.Del).text,
          tokens: convertInlineTokens((t as Tokens.Del).tokens, decodeEntities),
        });
        break;
      case "highlight": {
        const hToken = t as Token & { text: string; tokens?: Token[] };
        result.push({
          type: "highlight",
          raw: hToken.raw,
          text: hToken.text,
          tokens: convertInlineTokens(hToken.tokens, decodeEntities),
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
        // marked 的自动链接（尖括号、裸 URL、www.、裸 email）源码就是地址，
        // 标签文字与目的地都保持字面语义，子 text 同样不解码字符引用。
        const decodeLinkEntities = !isAutolinkToken(link);
        const rawSource = readRawLinkSource(link);
        result.push({
          type: "link",
          raw: link.raw,
          href: link.href,
          title: link.title ?? undefined,
          rawHref: rawSource?.rawHref,
          rawTitle: rawSource?.rawTitle,
          text: link.text,
          tokens: convertInlineTokens(link.tokens, decodeLinkEntities),
          decodeEntities: decodeLinkEntities,
        });
        break;
      }
      case "image": {
        const img = t as Tokens.Image;
        const rawSource = readRawLinkSource(img);
        result.push({
          type: "image",
          raw: img.raw,
          href: img.href,
          title: img.title ?? undefined,
          rawHref: rawSource?.rawHref,
          rawTitle: rawSource?.rawTitle,
          // alt 是纯文本语义：折叠行内标记，只保留文字（嵌套图片取内层描述）
          alt: img.tokens && img.tokens.length > 0 ? toPlainText(img.tokens) : img.text,
          // 图片语法的目的地总是 Markdown 语义，需要解码字符引用（示例 32、503 同口径）
          decodeEntities: true,
        });
        break;
      }
      case "br":
        // marked 词法 `br`（行尾反斜杠 / 两个及以上空格）：语义硬换行，不得退化为文本
        result.push({
          type: "br",
          raw: t.raw,
        });
        break;
      case "html": {
        const htmlToken = t as Tokens.HTML;
        // 仅当整个 token 恰好是一个合法 `<br>` 标签时才视为硬换行（属性不透传）；
        // 其它行内 HTML 维持原有的转义文本行为，不启用任意 HTML。
        if (isLineBreakHtmlTag(htmlToken.raw)) {
          result.push({
            type: "br",
            raw: htmlToken.raw,
          });
        } else {
          result.push({
            type: "text",
            raw: htmlToken.raw,
            text: (htmlToken as { text?: string }).text ?? htmlToken.raw,
          });
        }
        break;
      }
      case "escape":
        // 反斜杠转义是字面量文本，不解码字符引用
        result.push({
          type: "text",
          raw: t.raw,
          text: (t as { text?: string }).text ?? t.raw,
        });
        break;
      default: {
        const text = (t as { text?: string }).text ?? t.raw;
        result.push({
          type: "text",
          raw: t.raw,
          text: decodeEntities ? decodeCharacterReferences(text) : text,
        });
        break;
      }
    }
    afterHardBreak = t.type === "br";
  }

  return result;
}

/**
 * Converts Marked list item tokens to StaticToken[]
 */
function convertListItemTokens(
  tokens: Token[],
  loose?: boolean,
  /**
   * 文档级 slug 分配器。
   *
   * **必须由调用方传入**：列表项里的 `# 标题` 是文档级标题，若不共享文档分配器，
   * `convertBlockTokens` 会用默认参数新建一个 —— 它与文档其余部分互不知情，
   * 于是 `# A` + `- # A` 产出两个相同的 `id="a"`（实测）。
   */
  allocateSlug: (source: string) => string = createHeadingSlugAllocator(),
  allowLineBreakTagRepair = true,
  view: ContinuationView | null = null,
): StaticToken[] {
  const result: StaticToken[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] as Token;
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
      const repaired = allowLineBreakTagRepair
        ? relexHardBreakBeforeLineBreakTag(txt.raw, txt.text, tokens[i + 1], markedLexer.defaults)
        : null;
      if (repaired) {
        result.push(...(convertInlineTokens(repaired) ?? []));
        i += 1;
        continue;
      }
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
    // 4. 宽松列表的段内硬换行 + 独立 `<br>` 行同样被拆成 paragraph + html 块（\n仅补进 raw）
    if (t.type === "paragraph") {
      const para = t as Tokens.Paragraph;
      const repaired = allowLineBreakTagRepair
        ? relexHardBreakBeforeLineBreakTag(para.raw, para.text, tokens[i + 1], markedLexer.defaults)
        : null;
      if (repaired) {
        result.push({
          type: "paragraph",
          raw: para.raw,
          text: para.text,
          tokens: convertInlineTokens(repaired),
        });
        i += 1;
        continue;
      }
    }
    // 5. 其他块级节点（如 paragraph, list, code, blockquote, table 等）走常规块转换
    const blocks = convertBlockTokens([t], allocateSlug, allowLineBreakTagRepair, view);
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
 * 若容器 raw 的尾部混入了缺必要前缀的外部行，按第一个边界记录拆分位置。
 */
function splitContainerLeak(
  raw: string,
  kind: "blockquote" | "list",
): { readonly lines: string[]; readonly at: number } | null {
  const leak = findContainerLeakLine(raw, kind);
  if (leak <= 0) return null;
  return { lines: raw.split("\n"), at: leak };
}

/**
 * Converts Marked block tokens to StaticToken[]
 */
function convertBlockTokens(
  tokens: Token[],
  allocateSlug: (source: string) => string = createHeadingSlugAllocator(),
  allowLineBreakTagRepair = true,
  view: ContinuationView | null = null,
): BlockToken[] {
  const result: BlockToken[] = [];

  for (const t of tokens) {
    switch (t.type) {
      case "heading": {
        const h = t as Tokens.Heading;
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
          lang: c.lang || undefined,
        });
        break;
      }
      case "blockquote": {
        const bq = t as Tokens.Blockquote;
        const leakedQuote = splitContainerLeak(bq.raw, "blockquote");
        if (leakedQuote) {
          result.push(
            ...convertBlockTokens(
              view
                ? view.lexRawLines(markedLexer, bq, leakedQuote.lines, 0, leakedQuote.at)
                : markedLexer.lexer(leakedQuote.lines.slice(0, leakedQuote.at).join("\n")),
              allocateSlug,
              allowLineBreakTagRepair,
              view,
            ),
            ...convertBlockTokens(
              view
                ? view.lexRawLines(
                    markedLexer,
                    bq,
                    leakedQuote.lines,
                    leakedQuote.at,
                    leakedQuote.lines.length,
                  )
                : markedLexer.lexer(leakedQuote.lines.slice(leakedQuote.at).join("\n")),
              allocateSlug,
              allowLineBreakTagRepair,
              view,
            ),
          );
          break;
        }
        const trimmed = bq.text.trim();
        const calloutMatch = trimmed.match(
          /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|DANGER)\](?:[ \t]+([^\r\n]+))?(?:\r?\n([\s\S]*))?$/i,
        );
        if (calloutMatch) {
          const rawType = calloutMatch[1]?.toLowerCase() ?? "info";
          const customTitle = calloutMatch[2]?.trim();
          const title = customTitle || defaultCalloutTitle(rawType);
          const bodyText = (calloutMatch[3] ?? "").trim();
          const innerTokens = bodyText ? markedLexer.lexer(bodyText) : [];

          result.push({
            type: "callout",
            raw: restoreContainerField(view, bq.raw, bq, "raw"),
            calloutType: rawType,
            title,
            bodyText,
            tokens: convertBlockTokens(innerTokens, allocateSlug, allowLineBreakTagRepair),
          });
        } else {
          const nestedLeak = findNestedBlockquoteLeak(bq.raw);
          const fixedQuote =
            nestedLeak > 0
              ? ((view
                  ? view.lexRawWithInsertedLine(
                      markedLexer,
                      bq,
                      insertOuterBlockquoteBlank(bq.raw, nestedLeak),
                      nestedLeak,
                    )
                  : markedLexer.lexer(insertOuterBlockquoteBlank(bq.raw, nestedLeak))
                ).find((token) => token.type === "blockquote") as Tokens.Blockquote | undefined)
              : undefined;
          if (fixedQuote) {
            result.push({
              type: "blockquote",
              raw: restoreContainerField(view, bq.raw, bq, "raw"),
              text: restoreContainerField(view, bq.text, bq, "text"),
              tokens: convertBlockTokens(
                fixedQuote.tokens,
                allocateSlug,
                allowLineBreakTagRepair && !hasLazyLineBreakTagLine(bq.raw),
                view,
              ),
            });
          } else {
            result.push({
              type: "blockquote",
              raw: restoreContainerField(view, bq.raw, bq, "raw"),
              text: restoreContainerField(view, bq.text, bq, "text"),
              tokens: bq.tokens
                ? convertBlockTokens(
                    bq.tokens,
                    allocateSlug,
                    allowLineBreakTagRepair && !hasLazyLineBreakTagLine(bq.raw),
                    view,
                  )
                : undefined,
            });
          }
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
          raw: restoreContainerField(view, dc.raw, dc, "raw"),
          calloutType: dc.directiveType,
          title,
          bodyText: dc.body,
          tokens: dc.tokens
            ? convertBlockTokens(dc.tokens, allocateSlug, allowLineBreakTagRepair, view)
            : undefined,
        });
        break;
      }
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
          tokens: convertInlineTokens(cell.tokens),
          align: tb.align[headerAlignIndex(tb, cell)] ?? null,
        }));
        const rows: TableCellToken[][] = tb.rows.map((row) =>
          row.map((cell, colIdx) => ({
            text: cell.text,
            tokens: convertInlineTokens(cell.tokens),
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
        const leakedList = splitContainerLeak(lst.raw, "list");
        if (leakedList) {
          result.push(
            ...convertBlockTokens(
              view
                ? view.lexRawLines(markedLexer, lst, leakedList.lines, 0, leakedList.at)
                : markedLexer.lexer(leakedList.lines.slice(0, leakedList.at).join("\n")),
              allocateSlug,
              allowLineBreakTagRepair,
              view,
            ),
            ...convertBlockTokens(
              view
                ? view.lexRawLines(
                    markedLexer,
                    lst,
                    leakedList.lines,
                    leakedList.at,
                    leakedList.lines.length,
                  )
                : markedLexer.lexer(leakedList.lines.slice(leakedList.at).join("\n")),
              allocateSlug,
              allowLineBreakTagRepair,
              view,
            ),
          );
          break;
        }
        const items: ListItemToken[] = lst.items.map((item) => ({
          type: "list_item",
          raw: restoreContainerField(view, item.raw, item, "raw"),
          task: item.task,
          checked: item.checked,
          loose: item.loose,
          text: restoreContainerField(view, item.text, item, "text"),
          // 空任务项去掉标记后无可见正文：渲染层只输出受控 checkbox（见 task-list.ts）。
          tokens: buildListItemTokens(item, (childTokens) =>
            childTokens
              ? convertListItemTokens(
                  childTokens,
                  item.loose,
                  allocateSlug,
                  allowLineBreakTagRepair,
                  view,
                )
              : undefined,
          ),
        }));
        result.push({
          type: "list",
          raw: restoreContainerField(view, lst.raw, lst, "raw"),
          ordered: lst.ordered,
          // marked 对有序列表把起始编号放在 `start`，无序列表则是空字符串。
          // 这里显式判类型而不是真值判断：`0` 是合法起始编号（CommonMark 示例 267）。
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
      case "def":
        // 链接引用定义（`[label]: dest "title"`）是语法声明，不是可见内容：
        // 已由 marked 登记进 `tokens.links` 供引用式链接/图片解析使用，这里只跳过输出。
        // 未定义引用、非法定义与代码块里的同形文本都不是 `def` token，仍按原文显示。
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

  // Extract frontmatter if present
  let frontmatterRaw: string | undefined;
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (fmMatch) {
    frontmatterRaw = fmMatch[1];
    content = content.slice(fmMatch[0].length);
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

  const view = buildContinuationView(content);
  const markedTokens = view.lex(markedLexer);
  const staticTokens = convertBlockTokens(markedTokens, createHeadingSlugAllocator(), true, view);

  return {
    tokens: staticTokens,
    title,
    frontmatterRaw,
  };
}
