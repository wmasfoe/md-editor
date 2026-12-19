import type { BlockToken, InlineToken, ListItemToken, StaticToken } from "../tokens/types.ts";
import { escapeHtml, highlightCode } from "./highlight-code.ts";
import { renderMathToString } from "./math-render.ts";
import { getCalloutSvg } from "@md-editor/plugin-sdk/callout";
import type { StaticCustomRenderer } from "./custom-renderer.ts";
import { generateLegacyHeadingSlug } from "../parser/tokenizer.ts";
import { isLineBreakHtmlTag } from "@md-editor/shared";

const defaultThematicBreak = () => "<hr />\n";

/** 受控换行元素：与 CommonMark 规范硬换行输出（`<br />\n`）保持一致。 */
const CONTROLLED_LINE_BREAK = "<br />\n";

/**
 * 仅当 HTML 块的内容全部由「纯合法 `<br>` 标签行」组成时，返回受控换行输出；
 * 其余 HTML 块返回 null，保持原有块级原始 HTML 透传策略，不误判其它 HTML。
 */
function renderLineBreakOnlyHtmlBlock(raw: string): string | null {
  let html = "";
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!isLineBreakHtmlTag(trimmed)) return null;
    html += CONTROLLED_LINE_BREAK;
  }
  return html.length > 0 ? html : null;
}

export interface EmitHtmlOptions {
  /**
   * Include CodeMirror syntax markers (.cm-md-marker)
   * Set to true to visually match Inkpoint CodeMirrorEditor's live syntax decoration
   * Default: true
   */
  includeMarkers?: boolean;
  /**
   * Custom renderer to intercept and customize output
   */
  customRenderer?: StaticCustomRenderer;
}

function isBlockToken(token: StaticToken): token is BlockToken {
  return (
    "level" in token ||
    "items" in token ||
    token.type === "code_block" ||
    token.type === "paragraph" ||
    token.type === "blockquote" ||
    token.type === "callout" ||
    token.type === "table" ||
    token.type === "thematic_break" ||
    token.type === "math_block" ||
    token.type === "html_block"
  );
}

/**
 * Emits semantic, style-aware HTML from structured tokens
 */
/**
 * 递归收集文档内**所有**标题的真实 id（含列表项、引用块、callout 内的嵌套标题）。
 *
 * 不能只遍历顶层 token：嵌套标题同样会输出 `<hN id>`，若别名收集漏掉它们，
 * 别名就会与某个嵌套标题的 id 撞车 —— 实测 `# テスト手順` + `> # 手順`
 * 产出两个 `id="手順"`（顶层标题的 legacy 别名 + 嵌套标题的真实 id）。
 *
 * 判定只看 `type === "heading"` 与 `tokens` 是否存在，因此对新增的块类型
 * （callout、list_item、blockquote……）天然生效，不需要逐个登记。
 */
function collectHeadingIds(
  nodes: readonly unknown[],
  out: Set<string>,
  seen: WeakSet<object> = new WeakSet(),
): void {
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    // 防御性去环：AST 由解析器产出，正常无环，但下面的遍历是宽口径。
    if (seen.has(node)) continue;
    seen.add(node);

    const token = node as Record<string, unknown>;
    if (token.type === "heading" && typeof token.id === "string" && token.id.length > 0) {
      out.add(token.id);
    }
    // **遍历 token 上所有数组字段，不能只看 `tokens`。** 容器的子节点字段
    // 并不统一：段落/引用块用 `tokens`，列表却把子节点放在 `items[].tokens`
    // （`list` 自身没有 `tokens` 字段）。只跟 `tokens` 会漏掉列表项里的标题，
    // 于是 `# テスト手順` + `- # 手順` 仍产出两个 `id="手順"`（实测）。
    // 走全字段后，将来新增任何容器字段都天然生效。
    for (const value of Object.values(token)) {
      if (Array.isArray(value)) {
        collectHeadingIds(value, out, seen);
      }
    }
  }
}

export function emitHtml(tokens: StaticToken[], options: EmitHtmlOptions = {}): string {
  const includeMarkers = options.includeMarkers ?? true;
  const custom = options.customRenderer;

  /**
   * 文档内所有标题的**真实** id。
   *
   * 用于 A-6「legacy 别名不得遮蔽新 id」：别名是给旧链接兜底的 `<a id>`，
   * 一旦它与另一个标题的 `<hN id>` 同名，`#fragment` 会解析到别名所在的那个标题，
   * 用户跳到错误的位置（实测 `## テスト手順` + `## 手順` 会产生两个 `id="手順"`）。
   */
  const realHeadingIds = new Set<string>();
  collectHeadingIds(tokens, realHeadingIds);

  /**
   * 已输出的 legacy 别名。
   *
   * 两个不同标题的别名可以撞车（`## テスト手順` 与 `## ガイド手順` 的别名都是
   * `手順`）。别名只是给旧链接兜底的 `<a id>`，同名时第二个永远跳不到 ——
   * 因此每个别名在**全文档内只输出一次**，后来的直接跳过（不报错，标题本身不受影响）。
   */
  const emittedAliases = new Set<string>();

  function renderInline(token: InlineToken): string {
    switch (token.type) {
      case "text":
        return custom?.text
          ? custom.text(token, () => escapeHtml(token.text))
          : escapeHtml(token.text);

      case "bold": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          if (includeMarkers) {
            return `<span class="cm-md-marker cm-md-marker--bold">**</span><strong class="cm-md-inline cm-md-bold">${inner}</strong><span class="cm-md-marker cm-md-marker--bold">**</span>`;
          }
          return `<strong>${inner}</strong>`;
        };
        return custom?.bold ? custom.bold(token, next) : next();
      }

      case "italic": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          if (includeMarkers) {
            return `<span class="cm-md-marker cm-md-marker--italic">*</span><em class="cm-md-inline cm-md-italic">${inner}</em><span class="cm-md-marker cm-md-marker--italic">*</span>`;
          }
          return `<em>${inner}</em>`;
        };
        return custom?.italic ? custom.italic(token, next) : next();
      }

      case "strikethrough": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          if (includeMarkers) {
            return `<span class="cm-md-marker cm-md-marker--strikethrough">~~</span><del class="cm-md-inline cm-md-strikethrough">${inner}</del><span class="cm-md-marker cm-md-marker--strikethrough">~~</span>`;
          }
          return `<del>${inner}</del>`;
        };
        return custom?.strikethrough ? custom.strikethrough(token, next) : next();
      }

      case "highlight": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          if (includeMarkers) {
            return `<span class="cm-md-marker cm-md-marker--highlight">==</span><mark class="cm-md-inline cm-md-highlight">${inner}</mark><span class="cm-md-marker cm-md-marker--highlight">==</span>`;
          }
          return `<mark>${inner}</mark>`;
        };
        return custom?.highlight ? custom.highlight(token, next) : next();
      }

      case "inline_code": {
        const next = () => {
          const escaped = escapeHtml(token.code);
          if (includeMarkers) {
            return `<span class="cm-md-marker cm-md-marker--inline-code">\`</span><code class="cm-md-inline cm-md-inline-code">${escaped}</code><span class="cm-md-marker cm-md-marker--inline-code">\`</span>`;
          }
          return `<code>${escaped}</code>`;
        };
        return custom?.inlineCode ? custom.inlineCode(token, next) : next();
      }

      case "math_inline": {
        const next = () => {
          const rendered = renderMathToString(token.math, { displayMode: false });
          return `<span class="cm-md-math-inline math-inline">${rendered}</span>`;
        };
        return custom?.mathInline ? custom.mathInline(token, next) : next();
      }

      case "link": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : "";
          return `<a href="${escapeHtml(token.href)}"${titleAttr}>${inner}</a>`;
        };
        return custom?.link ? custom.link(token, next) : next();
      }

      case "image": {
        const next = () => {
          const altAttr = token.alt ? ` alt="${escapeHtml(token.alt)}"` : "";
          const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : "";
          return `<img src="${escapeHtml(token.href)}"${altAttr}${titleAttr} />`;
        };
        return custom?.image ? custom.image(token, next) : next();
      }

      case "br": {
        // 硬换行只发射受控换行元素：不保留原始标签写法，也不透传任何属性
        const next = () => CONTROLLED_LINE_BREAK;
        return custom?.br ? custom.br(token, next) : next();
      }

      default:
        return escapeHtml((token as { raw?: string }).raw ?? "");
    }
  }

  function renderBlock(token: BlockToken): string {
    switch (token.type) {
      case "heading": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          const plainText = token.text.replace(/<[^>]+>/g, "").trim();
          const idAttr = token.id ? ` id="${escapeHtml(token.id)}"` : "";
          const legacySlug = generateLegacyHeadingSlug(plainText);
          // 只在「与自身 id 不同」「不与任何标题的真实 id 冲突」「尚未输出过同名别名」
          // 三个条件都成立时输出别名。
          const aliasUsable =
            Boolean(legacySlug) &&
            legacySlug !== token.id &&
            !realHeadingIds.has(legacySlug as string) &&
            !emittedAliases.has(legacySlug as string);
          if (aliasUsable && legacySlug) emittedAliases.add(legacySlug);
          const aliasTag = aliasUsable
            ? `<a id="${escapeHtml(legacySlug as string)}" class="heading-anchor-alias" aria-hidden="true"></a>`
            : "";
          return `<h${token.level}${idAttr} data-heading-text="${escapeHtml(plainText)}">${aliasTag}${inner}</h${token.level}>\n`;
        };
        return custom?.heading ? custom.heading(token, next) : next();
      }

      case "paragraph": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map(renderInline).join("")
            : escapeHtml(token.text);
          return `<p>${inner}</p>\n`;
        };
        return custom?.paragraph ? custom.paragraph(token, next) : next();
      }

      case "code_block": {
        const next = () => {
          const { highlighted, language } = highlightCode(token.code, token.lang);
          const langClass = language ? ` language-${escapeHtml(language)}` : "";
          return `<pre><code class="hljs${langClass}">${highlighted}</code></pre>\n`;
        };
        return custom?.codeBlock ? custom.codeBlock(token, next) : next();
      }

      case "math_block": {
        const next = () => {
          const rendered = renderMathToString(token.math, { displayMode: true });
          return `<div class="cm-md-math-block math-display">${rendered}</div>\n`;
        };
        return custom?.mathBlock ? custom.mathBlock(token, next) : next();
      }

      case "blockquote": {
        const next = () => {
          const inner = token.tokens
            ? token.tokens.map((t) => renderBlock(t as BlockToken)).join("")
            : escapeHtml(token.text);
          return `<blockquote>\n${inner}</blockquote>\n`;
        };
        return custom?.blockquote ? custom.blockquote(token, next) : next();
      }

      case "callout": {
        const next = () => {
          const iconSvg = getCalloutSvg(token.calloutType);
          const innerHtml = token.tokens
            ? token.tokens.map((t) => renderBlock(t as BlockToken)).join("")
            : escapeHtml(token.bodyText);

          return `<div class="cm-callout cm-callout--${escapeHtml(token.calloutType)}">
  <div class="cm-callout__header">
    <span class="cm-callout__icon">${iconSvg}</span>
    <strong class="cm-callout__title">${escapeHtml(token.title)}</strong>
  </div>
  ${innerHtml ? `<div class="cm-callout__body">${innerHtml}</div>` : ""}
</div>\n`;
        };
        return custom?.callout ? custom.callout(token, next) : next();
      }

      case "table": {
        const next = () => {
          let html = "<table>\n<thead>\n<tr>\n";
          for (const cell of token.header) {
            const alignAttr = cell.align ? ` style="text-align: ${cell.align}"` : "";
            const inner = cell.tokens
              ? cell.tokens.map(renderInline).join("")
              : escapeHtml(cell.text);
            html += `  <th${alignAttr}>${inner}</th>\n`;
          }
          html += "</tr>\n</thead>\n<tbody>\n";
          for (const row of token.rows) {
            html += "<tr>\n";
            for (const cell of row) {
              const alignAttr = cell.align ? ` style="text-align: ${cell.align}"` : "";
              const inner = cell.tokens
                ? cell.tokens.map(renderInline).join("")
                : escapeHtml(cell.text);
              html += `  <td${alignAttr}>${inner}</td>\n`;
            }
            html += "</tr>\n";
          }
          html += "</tbody>\n</table>\n";
          return html;
        };
        return custom?.table ? custom.table(token, next) : next();
      }

      case "list": {
        const next = () => {
          const tag = token.ordered ? "ol" : "ul";
          const startAttr =
            token.ordered && token.start && token.start !== 1 ? ` start="${token.start}"` : "";
          const isTaskList = token.items.some((item) => item.task);
          const classAttr = isTaskList ? ' class="contains-task-list"' : "";
          const itemsHtml = token.items.map((item) => renderListItem(item)).join("");
          return `<${tag}${classAttr}${startAttr}>\n${itemsHtml}</${tag}>\n`;
        };
        return custom?.list ? custom.list(token, next) : next();
      }

      case "thematic_break":
        return custom?.thematicBreak
          ? custom.thematicBreak(token, defaultThematicBreak)
          : defaultThematicBreak();

      case "html_block": {
        const next = () => renderLineBreakOnlyHtmlBlock(token.text) ?? token.text;
        return custom?.htmlBlock ? custom.htmlBlock(token, next) : next();
      }

      default:
        return "";
    }
  }

  function renderToken(token: StaticToken): string {
    if (isBlockToken(token)) {
      return renderBlock(token);
    }
    return renderInline(token as InlineToken);
  }

  function renderListItem(item: ListItemToken): string {
    const next = () => {
      const inner =
        item.tokens && item.tokens.length > 0
          ? item.tokens.map(renderToken).join("")
          : escapeHtml(item.text);

      if (item.task) {
        const checkedAttr = item.checked ? ' checked="" disabled=""' : ' disabled=""';
        return `<li class="task-list-item"><input type="checkbox"${checkedAttr}> ${inner}</li>\n`;
      }
      return `<li>${inner}</li>\n`;
    };
    return custom?.listItem ? custom.listItem(item, next) : next();
  }

  return tokens.map(renderToken).join("");
}
