/**
 * @file mdx-void-break.ts
 * @description 为 MDX 整文解析的**有界重试**提供「合法非自闭合换行标签」的等长中和文本。
 *
 * 背景：`mdx-parse.ts` 用 micromark 的 MDX 扩展整文解析源码。CommonMark 允许
 * `<br>` 这类 void HTML 标签不带自闭合斜杠，但 MDX 的 JSX 文法要求标签必须闭合，
 * 于是「甲<br>乙」会让整篇解析抛错，连同一文档里本来合法的 `<Callout/>` 也一起
 * 退化成源码。真正需要被容忍的只有**已被确认为换行**的 void 标签，其余语法错误
 * 仍然必须 fail-closed。
 *
 * 本模块只做两件纯函数的事，不写文档、不改投影、不碰导出：
 * 1. 从真实 Lezer 语法树的 `HTMLTag` / `HTMLBlock` 记录里收集**确认是换行**的
 *    void 标签范围（复用 `@md-editor/shared/internals` 的合法 `<br>` 判定与既有的
 *    跨行标签识别，不新造扫描器）；
 * 2. 把命中范围等长中和成占位字符，保留全部 UTF-16 偏移与 CR/LF，供重试解析使用。
 *
 * 明确不处理（保持原有 fail-closed）：`</br>` 闭合写法、`<brx>` 等更长标签名、
 * `<br foo=>` / `<br =x>` 这类畸形属性、被当作组件配对使用的 `<Br>…</Br>`
 * 开标签、以及属性值内部出现的 `<br>` 字样（Lezer 不为其产出独立节点）。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { M1_MARKDOWN_EXTENSIONS } from "./extensions.ts";
import { matchLineBreakLedHtmlBlock } from "./line-break-html-block.ts";
import { isMultilineBreakTagText } from "./line-break-plain.ts";

/** 与编辑器其余语法判定共用同一份 Lezer 配置，避免出现第二套 Markdown 文法。 */
const voidBreakParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

/** 闭合标签原文（`</Br>`）：只用于配对，不参与中和。 */
const CLOSING_TAG = /^<\/([A-Za-z][A-Za-z0-9:-]*)\s*>$/u;
/** 开标签名（`<Br …>` → `Br`）。 */
const OPENING_TAG_NAME = /^<([A-Za-z][A-Za-z0-9:-]*)/u;
/** 中和用的占位字符：普通字母，既不是 Markdown 语法字符也不构成 JSX 语法。 */
const PLACEHOLDER = "x";

interface HtmlTagSite {
  readonly kind: "HTMLTag" | "HTMLBlock";
  readonly from: number;
  readonly to: number;
  readonly raw: string;
}

/** 收集语法树里所有 `HTMLTag` / `HTMLBlock` 节点（含跨行与容器内写法）。 */
function collectHtmlTagSites(source: string): HtmlTagSite[] {
  const sites: HtmlTagSite[] = [];
  const walk = (node: SyntaxNode): void => {
    if (node.name === "HTMLTag" || node.name === "HTMLBlock") {
      sites.push({
        kind: node.name,
        from: node.from,
        to: node.to,
        raw: source.slice(node.from, node.to),
      });
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
  };
  walk(voidBreakParser.parse(source).topNode);
  return sites;
}

/**
 * 收集**已确认是换行**的 void 标签范围（原始源码坐标）。
 *
 * 只接受两类证据：
 * - 语法树 `HTMLTag` 节点，其原文是合法 `<br …>`（单行或按容器前缀剥离后的跨行写法）；
 * - 语法树 `HTMLBlock` 节点，其前导标签经 `matchLineBreakLedHtmlBlock` 确认为换行标签。
 *
 * 配对排除：`<Br>正文</Br>` 的开标签是**组件**而不是换行，必须原样保留。用「最近未配对
 * 开标签」栈做配对，因此「未闭合 void br + 成对 Br」同文出现时，只有前者被中和。
 *
 * 嵌套排除：落在另一个 HTML 标签内部的范围不参与中和（防御属性值等边界情形）。
 */
export function collectVoidLineBreakRanges(source: string): SourceRange[] {
  const sites = collectHtmlTagSites(source);
  const openBreaks: { from: number; to: number; name: string }[] = [];
  const pairedOpens = new Set<number>();

  for (const site of sites) {
    if (site.kind === "HTMLBlock") {
      const block = matchLineBreakLedHtmlBlock(site.raw);
      if (!block) continue;
      const from = site.from + block.tagFrom;
      const to = site.from + block.tagTo;
      openBreaks.push({ from, to, name: "br" });
      continue;
    }
    const closing = CLOSING_TAG.exec(site.raw);
    if (closing) {
      const name = (closing[1] ?? "").toLowerCase();
      // 最近一个同名未配对开标签即其配对者（标准嵌套语义）。
      for (let index = openBreaks.length - 1; index >= 0; index -= 1) {
        if (openBreaks[index]?.name === name) {
          pairedOpens.add(openBreaks[index]!.from);
          openBreaks.splice(index, 1);
          break;
        }
      }
      continue;
    }
    if (!isLineBreakHtmlTag(site.raw) && !isMultilineBreakTagText(site.raw)) {
      continue;
    }
    const name = (OPENING_TAG_NAME.exec(site.raw)?.[1] ?? "").toLowerCase();
    openBreaks.push({ from: site.from, to: site.to, name });
  }

  const ranges: SourceRange[] = [];
  for (const open of openBreaks) {
    if (pairedOpens.has(open.from)) continue;
    if (open.to <= open.from) continue;
    // 防御：被其它 HTML 标签完全包住的片段不是独立换行标签。
    const nested = sites.some(
      (site) => site.from < open.from && open.to < site.to && site.kind === "HTMLTag",
    );
    if (nested) continue;
    ranges.push({ from: open.from, to: open.to });
  }
  return ranges;
}

/**
 * 把命中范围等长中和，返回用于**一次**重试解析的临时文本。
 *
 * 不变式（重试结果必须能按原坐标回填，因此这几条是硬约束）：
 * - 总长度不变，所有 UTF-16 偏移与原来一一对应；
 * - `\r` / `\n` 原样保留，行数与行首偏移不变；
 * - 行首的容器前缀（空白与 `>`）原样保留，引用/列表结构不会被中和成缩进代码；
 * - 其余字符逐个替换为占位字母，不产生 Markdown 语法字符，也不产生 JSX 语法字符。
 */
export function neutralizeVoidLineBreaks(source: string, ranges: readonly SourceRange[]): string {
  if (ranges.length === 0) {
    return source;
  }
  const characters = source.split("");
  for (const range of ranges) {
    const from = Math.max(0, range.from);
    const to = Math.min(source.length, range.to);
    // 范围首行可能从行中间开始（`> 甲<Br`），其前缀在范围外，无需处理；
    // 但跨行标签的**续行**前缀（`> `、列表缩进）落在范围内，必须逐行保留，
    // 否则引用/列表结构会被中和成普通段落，甚至变成缩进代码块。
    let atLineStart = from === 0 || source[from - 1] === "\n";
    let index = from;
    while (index < to) {
      const character = characters[index];
      if (character === "\n" || character === "\r") {
        atLineStart = character === "\n";
        index += 1;
        continue;
      }
      if (atLineStart) {
        // 行首：保留空白与引用标记，第一个非前缀字符结束前缀区。
        if (character === " " || character === "\t" || character === ">") {
          index += 1;
          continue;
        }
        atLineStart = false;
      }
      characters[index] = PLACEHOLDER;
      index += 1;
    }
  }
  return characters.join("");
}
