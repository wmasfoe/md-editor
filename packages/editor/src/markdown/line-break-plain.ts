/**
 * @file line-break-plain.ts
 * @description 纯字符串：把 Markdown 源码中的硬换行映射为普通文本里的真实换行。
 *
 * 仅供剪贴板自有载荷的一致性校验（粘贴时确认载荷的 Markdown 语义与 `text/plain` 吻合），
 * 不依赖 EditorState / DOM。规则与编辑器换行投影一致：
 * - `HardBreak`（反斜杠 / 两个以上空格 + 换行）→ 一个换行；
 * - 合法 `<br>` 标签：同行内 → 一个换行；行首/行尾/独占行 → 由原有物理换行提供断行，
 *   独占一行时吞掉相邻一次物理换行，避免普通软换行叠出空白行。
 *
 * 配对反斜杠：标记左侧紧邻**偶数个（≥2）**连续反斜杠时，末尾那 1 个是为标记配对转义的，
 * 它属于换行源码跨度（`C:\\<br>` → 纯文本 `C:\` + LF），必须与标记一起替换，
 * 否则复制结果比屏幕上的可见文本多一个反斜杠。判据由
 * `./line-break-paired-backslash.ts` 统一提供，与投影、表格单元格同一口径。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { M1_MARKDOWN_EXTENSIONS } from "./extensions.ts";
import { continuationPrefixForText } from "./line-break-prefix.ts";
import { hardBreakContinuationLengths } from "./line-break-continuation.ts";
import { matchLineBreakLedHtmlBlock } from "./line-break-html-block.ts";
import { pairedBackslashStart } from "./line-break-paired-backslash.ts";
import {
  containerComponentsForNode,
  isContainerEndedStandaloneBreakTag,
} from "./line-break-real-pure.ts";

const plainTextParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

/**
 * 后一行是否属于上一行同一段落的软换行续行。
 *
 * 通过局部两/三行源码的真实 Markdown 语法树判断：只有上一行与下一行被同一
 * `Paragraph` 节点跨越时才成立。空行、标题/列表/引用/围栏/分隔线/表格/HTML 块等
 * 新块起始不会与上一行共享 `Paragraph`，一律返回 `false`。
 * 传入 `followingLineText` 用于识别需要下一行才能成立的表格/Setext 标题等块。
 * 投影与纯文本映射共用此判据，保证口径 100% 一致。
 */
export function isSameParagraphSoftContinuation(
  previousLineText: string,
  nextLineText: string,
  followingLineText = "",
): boolean {
  if (previousLineText.trim().length === 0 || nextLineText.trim().length === 0) {
    return false;
  }
  // 数学块 / directive 等非 CommonMark 扩展块不依赖 M1 解析器，按行首标记直接排除。
  if (/^[ \t]*(?:\$\$|:::)/u.test(nextLineText)) {
    return false;
  }
  const snippet =
    followingLineText.length > 0
      ? `${previousLineText}\n${nextLineText}\n${followingLineText}`
      : `${previousLineText}\n${nextLineText}`;
  const newlineIndex = previousLineText.length;
  const tree = plainTextParser.parse(snippet).topNode;
  let spans = false;
  const visit = (node: SyntaxNode): void => {
    if (spans) {
      return;
    }
    if (node.name === "Paragraph" && node.from < newlineIndex && node.to > newlineIndex + 1) {
      spans = true;
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(tree);
  return spans;
}

function followingLineTextAt(
  source: string,
  lineStarts: readonly number[],
  line: SourceLine,
): string {
  if (line.to >= source.length) {
    return "";
  }
  const next = lineAt(lineStarts, source.length, line.to + 1);
  return source.slice(next.from, next.to);
}

/** 收集因容器作用域结束而属于字面内容的 HardBreak 节点键（原源码坐标）。 */
function suppressedHardBreakKeys(source: string): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (node: SyntaxNode): void => {
    if (node.name === "HardBreak") {
      const components = containerComponentsForNode(source, node);
      if (components.length > 0) {
        const nextEnd = source.indexOf("\n", node.to);
        const nextLineText = source.slice(node.to, nextEnd === -1 ? source.length : nextEnd);
        if (isContainerEndedStandaloneBreakTag(nextLineText, components)) {
          keys.add(`${node.from}:${node.to}`);
        }
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(plainTextParser.parse(source).topNode);
  return keys;
}

interface PlainReplacement {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

interface SourceLine {
  readonly from: number;
  readonly to: number;
}

function lineAt(lineStarts: readonly number[], sourceLength: number, position: number): SourceLine {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((lineStarts[middle] ?? 0) <= position) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const from = lineStarts[low] ?? 0;
  const next = lineStarts[low + 1];
  return { from, to: next === undefined ? sourceLength : next - 1 };
}

function matchedContinuationLength(source: string, required: string, start: number): number {
  let matched = 0;
  while (
    matched < required.length &&
    start + matched < source.length &&
    source[start + matched] === required[matched]
  ) {
    matched += 1;
  }
  return matched;
}

interface BreakSpan {
  readonly from: number;
  readonly to: number;
}

interface TagPlanContext {
  readonly hardBreaks: readonly BreakSpan[];
  readonly lineBreakTags: readonly BreakSpan[];
  readonly hiddenMarkers: readonly BreakSpan[];
}

const HIDDEN_MARKER_NODE_NAMES: ReadonlySet<string> = new Set([
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "HeaderMark",
]);

/**
 * 标记左侧配对反斜杠的源码坐标；没有时原样返回 `markerFrom`。
 *
 * 只看**同一行内**紧邻的反斜杠（从标记到行首之间），绝不跨物理换行把上一行的反斜杠算进来。
 */
function pairedBackslashStartAt(
  source: string,
  lineStarts: readonly number[],
  markerFrom: number,
): number {
  const line = lineAt(lineStarts, source.length, markerFrom);
  const start = pairedBackslashStart(source.slice(line.from, line.to), markerFrom - line.from);
  return start === null ? markerFrom : line.from + start;
}

function isOnlyHiddenPrefixText(
  source: string,
  lineFrom: number,
  tagFrom: number,
  markers: readonly BreakSpan[],
): boolean {
  for (let position = lineFrom; position < tagFrom; position += 1) {
    if (/\s/u.test(source[position] ?? "")) {
      continue;
    }
    if (!markers.some((marker) => marker.from <= position && marker.to > position)) {
      return false;
    }
  }
  return true;
}

function previousLineClaimsNewline(
  source: string,
  lineStarts: readonly number[],
  lineFrom: number,
  context: TagPlanContext,
): boolean {
  if (lineFrom <= 0) {
    return false;
  }
  if (context.hardBreaks.some((span) => span.to === lineFrom)) {
    return true;
  }
  const previousLine = lineAt(lineStarts, source.length, lineFrom - 1);
  const previousText = source.slice(previousLine.from, previousLine.to);
  const trimmedEnd = previousLine.from + previousText.trimEnd().length;
  return context.lineBreakTags.some(
    (tag) => tag.to === trimmedEnd && tag.from >= previousLine.from && tag.from <= previousLine.to,
  );
}

function hasHardBreakAfterTagOnLine(
  source: string,
  context: TagPlanContext,
  tagTo: number,
  lineTo: number,
): boolean {
  return context.hardBreaks.some(
    (span) =>
      span.from >= tagTo &&
      span.to === lineTo + 1 &&
      source.slice(tagTo, span.from).trim().length === 0,
  );
}

function planTagReplacement(
  source: string,
  lineStarts: readonly number[],
  tagFrom: number,
  tagTo: number,
  context: TagPlanContext,
): PlainReplacement | null {
  const line = lineAt(lineStarts, source.length, tagFrom);
  if (tagTo > line.to || source.slice(tagFrom, tagTo).includes("\n")) {
    return null;
  }
  const after = source.slice(tagTo, line.to);
  const lineText = source.slice(line.from, line.to);
  const required = continuationPrefixForText(lineText);
  const atLineStart = isOnlyHiddenPrefixText(source, line.from, tagFrom, context.hiddenMarkers);
  const atLineEnd = after.trim().length === 0;
  const hasPreviousLine = line.from > 0;
  const hasNextLine = line.to < source.length;
  if (atLineStart && atLineEnd) {
    if (!hasPreviousLine) {
      if (!hasNextLine) {
        return { from: tagFrom, to: tagTo, insert: "\n" };
      }
      const nextStart = line.to + 1;
      const matched = matchedContinuationLength(source, required, nextStart);
      return { from: tagFrom, to: nextStart + matched, insert: "\n" };
    }
    if (previousLineClaimsNewline(source, lineStarts, line.from, context)) {
      if (!hasNextLine) {
        return { from: tagFrom, to: tagTo, insert: "\n" };
      }
      return { from: tagFrom, to: tagTo, insert: "" };
    }
    const previousLine = lineAt(lineStarts, source.length, line.from - 1);
    const previousText = source.slice(previousLine.from, previousLine.to);
    if (!isSameParagraphSoftContinuation(previousText, lineText)) {
      if (!hasNextLine) {
        return { from: tagFrom, to: tagTo, insert: "\n" };
      }
      return { from: tagFrom, to: tagTo, insert: "" };
    }
    const nextStart = line.to + 1;
    const matched = hasNextLine ? matchedContinuationLength(source, required, nextStart) : 0;
    return {
      from: line.from - 1,
      to: hasNextLine ? nextStart + matched : tagTo,
      insert: hasNextLine ? "\n" : "",
    };
  }
  if (atLineStart && hasPreviousLine) {
    if (previousLineClaimsNewline(source, lineStarts, line.from, context)) {
      return { from: tagFrom, to: tagTo, insert: "\n" };
    }
    return { from: tagFrom, to: tagTo, insert: "" };
  }
  if (atLineEnd) {
    if (!hasNextLine) {
      return { from: tagFrom, to: tagTo, insert: "\n" };
    }
    if (hasHardBreakAfterTagOnLine(source, context, tagTo, line.to)) {
      return { from: tagFrom, to: tagTo, insert: "\n" };
    }
    const nextStart = line.to + 1;
    const nextLine = lineAt(lineStarts, source.length, nextStart);
    const nextText = source.slice(nextLine.from, nextLine.to);
    if (
      !isSameParagraphSoftContinuation(
        lineText,
        nextText,
        followingLineTextAt(source, lineStarts, nextLine),
      )
    ) {
      return { from: tagFrom, to: tagTo, insert: "\n" };
    }
    const matched = matchedContinuationLength(source, required, nextStart);
    return { from: tagFrom, to: nextStart + matched, insert: "\n" };
  }
  return { from: tagFrom, to: tagTo, insert: "\n" };
}

function matchedFragmentContinuationPrefixLength(source: string, start: number): number {
  const rest = source.slice(start);
  const lineEnd = rest.indexOf("\n");
  const lineText = lineEnd === -1 ? rest : rest.slice(0, lineEnd);
  const match = /^[ \t]*(?:>[ \t]?)*[ \t]*/u.exec(lineText);
  return match?.[0].length ?? 0;
}

function hardBreakPlainContinuationLength(
  source: string,
  lineStarts: readonly number[],
  breakFrom: number,
  nextLineStart: number,
): number {
  const breakLine = lineAt(lineStarts, source.length, breakFrom);
  const nextLine = lineAt(lineStarts, source.length, nextLineStart);
  return hardBreakContinuationLengths(
    source.slice(breakLine.from, breakLine.to),
    source.slice(nextLine.from, nextLine.to),
  ).continuationLength;
}

function maskFragmentQuotePrefixes(source: string): string {
  return source.replace(/^[ \t]*(?:>[ \t]?)+/gmu, (prefix) => " ".repeat(prefix.length));
}

/**
 * 跨行合法换行标签的原文判定：按真实容器续行前缀逐行剥离后，剩余部分是否仍是单个合法标签。
 *
 * 引用/列表内的跨行标签原文含真实容器标记（如 `>   `、列表缩进），这些是结构而不是属性，
 * 必须剥掉。引号内的 `>`、空格与换行逐字保留，不做全文正则、不猜测。
 */
export function isMultilineBreakTagText(raw: string): boolean {
  if (!/[\r\n]/u.test(raw)) {
    return false;
  }
  const [firstLine = "", ...rest] = raw.split("\n");
  if (rest.length === 0) {
    return false;
  }
  // 续行前缀只可能是行首空白与引用标记；逐行去掉后再拼接判定。
  const stripped = rest.map((line) => line.replace(/^[ \t]*(?:>[ \t]?)*/u, ""));
  return isLineBreakHtmlTag([firstLine, ...stripped].join("\n"));
}

function buildPlainText(source: string, fragmentMode: boolean): string {
  if (source.length === 0) {
    return source;
  }
  const lineStarts: number[] = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") {
      lineStarts.push(index + 1);
    }
  }
  // 片段模式：选区可能缺少外层引用/列表前缀，先把行首引用标记等长替换为空格再解析，
  // 让「甲\n> 乙」这类选区片段也能形成可识别的硬换行（位置长度不变）。
  const parseSource = fragmentMode ? maskFragmentQuotePrefixes(source) : source;
  const tree = plainTextParser.parse(parseSource).topNode;
  const suppressed = suppressedHardBreakKeys(source);
  const hardBreaks: BreakSpan[] = [];
  const lineBreakTags: BreakSpan[] = [];
  const hiddenMarkers: BreakSpan[] = [];
  const collect = (node: SyntaxNode): void => {
    if (HIDDEN_MARKER_NODE_NAMES.has(node.name)) {
      hiddenMarkers.push({ from: node.from, to: node.to });
    }
    if (node.name === "HardBreak") {
      if (!suppressed.has(`${node.from}:${node.to}`)) {
        hardBreaks.push({ from: node.from, to: node.to });
      }
      return;
    }
    if (node.name === "HTMLTag") {
      if (
        isLineBreakHtmlTag(parseSource.slice(node.from, node.to)) ||
        isMultilineBreakTagText(parseSource.slice(node.from, node.to))
      ) {
        lineBreakTags.push({ from: node.from, to: node.to });
      }
      return;
    }
    if (node.name === "HTMLBlock") {
      const raw = parseSource.slice(node.from, node.to);
      const block = matchLineBreakLedHtmlBlock(raw);
      if (block) {
        lineBreakTags.push({ from: node.from + block.tagFrom, to: node.from + block.tagTo });
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      collect(child);
    }
  };
  collect(tree);
  const context: TagPlanContext = { hardBreaks, lineBreakTags, hiddenMarkers };
  const replacements: PlainReplacement[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.name === "HardBreak") {
      if (!suppressed.has(`${node.from}:${node.to}`) && node.from < node.to) {
        const matched = fragmentMode
          ? matchedFragmentContinuationPrefixLength(source, node.to)
          : hardBreakPlainContinuationLength(source, lineStarts, node.from, node.to);
        // 配对反斜杠（`C:\\` + LF 里末尾那个 `\`）属于换行源码跨度，
        // 与标记一起替换成一个换行，否则复制结果会多出一个可见反斜杠。
        replacements.push({
          from: pairedBackslashStartAt(source, lineStarts, node.from),
          to: node.to + matched,
          insert: "\n",
        });
      }
      return;
    }
    if (node.name === "HTMLTag") {
      const raw = parseSource.slice(node.from, node.to);
      if (isLineBreakHtmlTag(raw) || isMultilineBreakTagText(raw)) {
        // 跨行标签整段归一成一个换行；单行标签仍走原有行首/行尾计划。
        if (/[\r\n]/u.test(raw) && isMultilineBreakTagText(raw)) {
          replacements.push({
            from: pairedBackslashStartAt(source, lineStarts, node.from),
            to: node.to,
            insert: "\n",
          });
          return;
        }
        const plan = planTagReplacement(parseSource, lineStarts, node.from, node.to, context);
        if (plan) {
          const remapped = fragmentMode ? remapFragmentTagPlan(source, lineStarts, plan) : plan;
          // 配对反斜杠属于标签源码跨度：即使计划原本只覆盖标签（行首/行尾分支），
          // 也要把它一并纳入替换范围，否则纯文本会多出一个反斜杠。
          // 独占一行分支的起点是上一行的物理换行，不是标签跨度，必须排除。
          replacements.push({
            ...remapped,
            from:
              remapped.from === node.from
                ? pairedBackslashStartAt(source, lineStarts, node.from)
                : remapped.from,
          });
        }
      }
      return;
    }
    if (node.name === "HTMLBlock") {
      const raw = parseSource.slice(node.from, node.to);
      const block = matchLineBreakLedHtmlBlock(raw);
      if (block) {
        const tagFrom = node.from + block.tagFrom;
        const tagTo = node.from + block.tagTo;
        if (block.hasFollowingContent) {
          replacements.push({
            from: pairedBackslashStartAt(source, lineStarts, tagFrom),
            to: tagTo,
            insert: "",
          });
        } else {
          const plan = planTagReplacement(parseSource, lineStarts, tagFrom, tagTo, context);
          if (plan) {
            replacements.push(fragmentMode ? remapFragmentTagPlan(source, lineStarts, plan) : plan);
          }
        }
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(tree);
  if (replacements.length === 0) {
    return source;
  }
  replacements.sort((left, right) => left.from - right.from || left.to - right.to);
  let out = "";
  let position = 0;
  for (const replacement of replacements) {
    if (replacement.from < position) {
      continue;
    }
    out += source.slice(position, replacement.from);
    out += replacement.insert;
    position = replacement.to;
  }
  out += source.slice(position);
  return out;
}

/** 片段模式下标签计划按原源码续行前缀长度扩展（parseSource 的空白掩码不改变长度）。 */
function remapFragmentTagPlan(
  source: string,
  lineStarts: readonly number[],
  plan: PlainReplacement,
): PlainReplacement {
  if (plan.insert !== "\n") {
    return plan;
  }
  const line = lineAt(lineStarts, source.length, plan.from);
  if (line.to + 1 >= source.length) {
    return plan;
  }
  const extra = matchedFragmentContinuationPrefixLength(source, line.to + 1);
  return { from: plan.from, to: Math.max(plan.to, line.to + 1 + extra), insert: "\n" };
}

/** 行模式选区（无终止 LF）的 Markdown 纯文本：解析时补一个虚拟后续行以识别行尾标记。 */
export function markdownLinewiseHardBreakPlainText(markdown: string): string {
  if (markdown.length === 0) {
    return "";
  }
  const suffix = "\nX";
  const converted = markdownHardBreakPlainText(`${markdown}${suffix}`);
  return converted.endsWith(suffix) ? converted.slice(0, -suffix.length) : converted;
}

/** 将一段 Markdown 源码中的硬换行转换为纯文本实际换行；其余源码逐字保留。 */
export function markdownHardBreakPlainText(source: string): string {
  return buildPlainText(source, false);
}

/** 选区片段（可能缺少外层容器前缀）的纯文本转换；仅用于剪贴板载荷语义校验兜底。 */
export function markdownHardBreakFragmentPlainText(source: string): string {
  return buildPlainText(source, true);
}

interface FragmentHardBreak {
  readonly from: number;
  readonly markerLength: number;
  readonly continuationPrefixLength: number;
}

/** 片段中可识别的硬换行节点（位置基于原片段，换行后起点为 `to`）。 */
export interface HardBreakFragmentSite {
  readonly from: number;
  readonly to: number;
  readonly markerLength: number;
}

/** 片段模式：把选区可能缺少外层容器前缀的源文本也识别出硬换行结构。 */
export function hardBreakFragmentSites(source: string): readonly HardBreakFragmentSite[] {
  if (source.length === 0) {
    return [];
  }
  const parseSource = maskFragmentQuotePrefixes(source);
  const suppressed = suppressedHardBreakKeys(source);
  const out: HardBreakFragmentSite[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.name === "HardBreak") {
      if (!suppressed.has(`${node.from}:${node.to}`)) {
        out.push({
          from: node.from,
          to: node.to,
          markerLength: node.to - node.from,
        });
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(plainTextParser.parse(parseSource).topNode);
  return out;
}

function collectFragmentHardBreaks(source: string): readonly FragmentHardBreak[] {
  return hardBreakFragmentSites(source).map((site) => ({
    from: site.from,
    markerLength: site.markerLength,
    continuationPrefixLength: matchedFragmentContinuationPrefixLength(source, site.to),
  }));
}

/**
 * 片段的可移植 Markdown：只去掉语义硬换行后被选中的结构续行前缀，
 * 保留标记写法（反斜杠 / 两空格 / 四空格）与其余原文。
 */
export function portableMarkdownFragment(source: string): string {
  const breaks = collectFragmentHardBreaks(source);
  if (breaks.length === 0) {
    return source;
  }
  let out = "";
  let position = 0;
  for (const item of breaks) {
    const prefixStart = item.from + item.markerLength;
    const prefixEnd = prefixStart + item.continuationPrefixLength;
    if (prefixStart < position || prefixEnd > source.length) {
      continue;
    }
    out += source.slice(position, prefixStart);
    position = prefixEnd;
  }
  out += source.slice(position);
  return out;
}

/** 片段的受控 `<br>` 版：语义硬换行整体换成行内换行标签（单物理行，最安全）。 */
export function inlineBrMarkdownFragment(source: string): string {
  const breaks = collectFragmentHardBreaks(source);
  if (breaks.length === 0) {
    return source;
  }
  let out = "";
  let position = 0;
  for (const item of breaks) {
    const end = item.from + item.markerLength + item.continuationPrefixLength;
    if (item.from < position || end > source.length) {
      continue;
    }
    out += source.slice(position, item.from);
    out += "<br>";
    position = end;
  }
  out += source.slice(position);
  return out;
}

function findHardBreakNode(node: SyntaxNode, from: number, to: number): SyntaxNode | null {
  if (node.name === "HardBreak" && node.from === from && node.to === to) {
    return node;
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const found = findHardBreakNode(child, from, to);
    if (found) {
      return found;
    }
  }
  return null;
}

/**
 * 粘贴目标候选文档里，片段的每个语义硬换行是否仍是真实硬换行（同一父块内、后有正文）。
 * 片段没有硬换行（纯文本/行内 `<br>`）时返回 true。
 */
export function markdownFragmentHardBreaksSurvive(
  candidateDocument: string,
  insertFrom: number,
  fragment: string,
): boolean {
  const breaks = collectFragmentHardBreaks(fragment);
  if (breaks.length === 0) {
    return true;
  }
  const tree = plainTextParser.parse(candidateDocument);
  for (const item of breaks) {
    const expectedFrom = insertFrom + item.from;
    const expectedTo = expectedFrom + item.markerLength;
    const node = findHardBreakNode(tree.topNode, expectedFrom, expectedTo);
    if (!node?.parent || node.parent.to < expectedTo + 1) {
      return false;
    }
  }
  return true;
}
