import type { BlockToken, InlineToken, ListItemToken, StaticToken } from "../tokens/types.ts";
import { escapeHtml, highlightCode } from "./highlight-code.ts";
import { renderMathToString } from "./math-render.ts";
import { getCalloutSvg } from "@md-editor/plugin-sdk/callout";
import type { StaticCustomRenderer } from "./custom-renderer.ts";
import { generateLegacyHeadingSlug } from "../parser/tokenizer.ts";
import { rewriteRawHtml, rewriteRawHtmlWithState } from "../html/raw-html.ts";
import { isSafeMarkdownImageSrc, isSafeMarkdownLinkHref } from "./markdown-url.ts";

const defaultThematicBreak = () => "<hr />\n";

/** GFM 删除线的开头波浪号 run（`~` 或 `~~`），用于回显与源码一致的 marker 文本。 */
const STRIKETHROUGH_MARKER = /^~+/u;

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

  /**
   * 块级 raw HTML 跨 token 的开标签栈。
   *
   * 只在**文档级顺序渲染**里有效：渲染是惰性回调，但 `tokens.map(renderToken)` 按文档顺序
   * 逐块调用，因此相邻 `html_block` 之间能正确延续。它不跨文档、也不跨 `emitHtml` 调用。
   */
  let blockHtmlOpenStack: readonly string[] = Object.freeze([]);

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
            // GFM 删除线同时接受 `~x~` 与 `~~x~~`（#491）：marker 必须取源码里真实的波浪号
            // run，写死 `~~` 会把 `~there~` 回显成 `~~there~~`，与用户输入不符。
            const marker = STRIKETHROUGH_MARKER.exec(token.raw)?.[0] ?? "~~";
            return `<span class="cm-md-marker cm-md-marker--strikethrough">${marker}</span><del class="cm-md-inline cm-md-strikethrough">${inner}</del><span class="cm-md-marker cm-md-marker--strikethrough">${marker}</span>`;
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

      case "br":
        // 硬换行是段内的真实换行（CommonMark §6.7），导出为 `<br />`；
        // 它没有可见文本，也不参与 `includeMarkers` 的语法标记包装。
        return "<br />";

      case "inline_html":
        // 行内 raw HTML：GFM tagfilter + 白名单清洗（与块级 html_block 同一策略）。
        // 白名单标签（br / kbd / u / span / strong / em / sup / sub / del …）按 HTML 输出，
        // 其余降级为字面文本，注释不进入正文。**不得**再 escape 一次结果。
        return rewriteRawHtml(token.raw, "inline");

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
          // Markdown 链接保留 CommonMark/GFM 允许的标准 href（xmpp/ftp/tel/相对路径/协议相对…），
          // 只挡脚本与 data: scheme：实体解码能把 `&#106;avascript:` 变成可点击的危险链接。
          const hrefAttr = isSafeMarkdownLinkHref(token.href)
            ? ` href="${escapeHtml(token.href)}"`
            : "";
          return `<a${hrefAttr}${titleAttr}>${inner}</a>`;
        };
        return custom?.link ? custom.link(token, next) : next();
      }

      case "image": {
        const next = () => {
          // CommonMark §6.4：`alt` 始终存在；空描述输出显式 `alt=""`。
          const altAttr = ` alt="${escapeHtml(token.alt ?? "")}"`;
          const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : "";
          // Markdown 图片保留相对/POSIX/Windows 盘符路径与常规协议（供导出解析器内联），
          // 只挡 `javascript:`/`vbscript:` 与非图片 `data:`（含 svg）。
          const srcAttr = isSafeMarkdownImageSrc(token.href)
            ? ` src="${escapeHtml(token.href)}"`
            : "";
          return `<img${srcAttr}${altAttr}${titleAttr} />`;
        };
        return custom?.image ? custom.image(token, next) : next();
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
          // `data-heading-text` 与 id / legacy alias 同口径（源码拼写、剥掉真实 HTML 标签）：
          // 三者必须同源，否则模板里的锚点兜底匹配会与 id 分叉。实体解码只发生在可见文本。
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
          // CommonMark §5.3：只有有序列表且起点不为 1 时输出 `start`；起点 0 必须保留。
          const startAttr =
            token.ordered && typeof token.start === "number" && token.start !== 1
              ? ` start="${token.start}"`
              : "";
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
        // 块级 raw HTML 不再直通：与行内同一条重写路径（tagfilter + 白名单清洗 + 注释剔除），
        // 否则 `<script>`/`<iframe>` 块会原样执行，`<div class=… onclick=…>` 也会原样放行。
        //
        // **跨 token 状态**：CommonMark #190 里 `<table>` / `<tr>` / `<td>` 是各自独立的
        // html_block（空行分隔），合法的容器会横跨多个 token。因此文档级串起相邻 html_block
        // 的开标签栈，让表格结构能正确闭合；非表格的可省略元素仍在段末就地补齐。
        const next = () => {
          const state = rewriteRawHtmlWithState(token.text, "block", blockHtmlOpenStack);
          blockHtmlOpenStack = state.openStack;
          return state.html;
        };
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
