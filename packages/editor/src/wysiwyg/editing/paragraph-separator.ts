/**
 * @file paragraph-separator.ts
 * @description WYSIWYG 里「块与块之间起分隔作用的那一条空行」的结构判定、折叠显示与不可停靠导航。
 *
 * ## 为什么要按解析结构判定，而不是按形状或「本次命令生成的身份」
 *
 * 段落之间的空行是 CommonMark 的块分隔（`paragraph` 由空行终止），它不是可见内容，而是
 * **块级排版间距**。按形状猜会把代码块里的空行、列表项里的空行、用户手写的第二条空行
 * 也一起压掉；只认「本次结构命令生成的身份」又会让旧文档里的同一结构保持 17px 的假空行
 * （属主已定：全部统一）。因此判定唯一来源是**语法树的兄弟块间隔**：
 *
 * - 只在 `Document` 与纯引用链（`Document` → `Blockquote` → …）里判；
 * - 间隔两侧必须真的各有一个块（`Document` 末尾允许只有前一个块，用于 Enter 后产生的
 *   新空段落）；
 * - 间隔里的**第一条**空行是段落分隔（折叠为段落间距）；第二条及以后是用户手写空行，
 *   保持整行高、保持可停靠；
 * - 列表项内部（`ListItem` 容器）不判：紧凑/松散列表有自己的几何契约，压行会改动列表几何；
 * - 落在字面块记录（代码 / 表格 / HTML / MDX / Frontmatter / 指令 / 数学 / 兜底源码）里的
 *   空行不是段落分隔，不折叠。
 *
 * 旧文档与新输入走同一条规则，纯显示层改动，**不改任何字节**。
 *
 * ## 为什么必须同时让分隔行不可停靠
 *
 * CodeMirror 的 selection 可以落在任何真实行上；只把行高压扁（或 CSS 隐藏）仍会让光标
 * 停在一条视觉上不存在的行上。因此导航（上下键、段首 Backspace、段末 Delete）必须使用
 * 同一份结构分隔行集合跳过它。这里不做 CSS `display:none` / `height:0` 的障眼法。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { editorModeField } from "../../mode.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { buildLayers, lineContentStart } from "./block-prefix.ts";

/** 分隔行在文档结构里的两种落点：顶层正文之间，或同一引用内的两段之间。 */
export type ParagraphSeparatorKind = "paragraph" | "quote";

/** 一条被折叠的段落分隔行（`position` 为行首偏移）。 */
export interface ParagraphSeparator {
  readonly position: number;
  readonly kind: ParagraphSeparatorKind;
}

/**
 * 容器节点里**不是块**的子节点（marker / 行内片段）。
 *
 * Blockquote 的子节点会把每行的 `QuoteMark` 与真正的块节点交错列出，因此兄弟间隔必须
 * 只按块节点计算；否则 `>` 标记会被当成一个「块」，分隔行判定整体失真。
 */
const NON_BLOCK_CHILDREN: ReadonlySet<string> = new Set([
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "HeaderMark",
  "LinkMark",
  "CodeMark",
  "EmphasisMark",
  "StrikethroughMark",
  "FootnoteMark",
  "LinkLabel",
  "URL",
  "LinkTitle",
  "CodeInfo",
]);

/** 空行落在这些记录里时属于字面块内容，不是段落分隔。 */
const LITERAL_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "code",
  "deferred-table",
  "table",
  "deferred-html",
  "html",
  "mdx-jsx",
  "directive",
  "block-math",
  "raw-fallback",
  "footnote",
  "reference-definition",
]);

/**
 * 一条空行要算「本层容器的空行」：去掉 `depth` 层引用标记后只剩空白。
 *
 * `>` 行在引用内是空行（CommonMark 的 block quote 空行），在顶层却是引用块本身，
 * 所以深度必须来自解析树，而不是数行首 `>` 的个数。
 */
function isBlankContentLine(text: string, depth: number): boolean {
  let rest = text;
  for (let index = 0; index < depth; index += 1) {
    const match = /^[ \t]*>/u.exec(rest);
    if (!match) {
      return false;
    }
    rest = rest.slice(match[0].length);
  }
  return /^[ \t]*$/u.test(rest);
}

function isBlockChild(node: SyntaxNode): boolean {
  return !NON_BLOCK_CHILDREN.has(node.name);
}

function isLiteralPosition(index: MarkdownRangeIndex | null, position: number): boolean {
  if (!index) {
    return false;
  }
  return index.at(position).some((record) => LITERAL_RECORD_KINDS.has(record.kind));
}

/**
 * 语法树里所有「块间隔」的第一条空行（已按文档顺序）。
 *
 * 复杂度与块数量同阶（一次树遍历 + 少量行查询），不做全文正则扫描。
 */
function collectSeparators(
  state: EditorState,
  index: MarkdownRangeIndex | null,
): ParagraphSeparator[] {
  // `ensureSyntaxTree(..., 0)`：已完成复用，未完成立即回退到快照，不在这里强制长解析。
  const tree = ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
  if (tree.length === 0) {
    return [];
  }
  const separators: ParagraphSeparator[] = [];
  const doc = state.doc;

  const considerGap = (previousTo: number, nextFrom: number, depth: number): void => {
    const firstLine = doc.lineAt(previousTo).number + 1;
    // 下一个块可能从行中开始（引用行的内容列），它自己那一行永远不算间隔。
    const lastLine = doc.lineAt(nextFrom).number - 1;
    for (let number = firstLine; number <= lastLine; number += 1) {
      const line = doc.line(number);
      if (!isBlankContentLine(line.text, depth) || isLiteralPosition(index, line.from)) {
        continue;
      }
      separators.push({ position: line.from, kind: depth === 0 ? "paragraph" : "quote" });
      // 一段间隔只折叠第一条空行：其余是用户手按出来的空行，保持整行高、保持可停靠。
      return;
    }
  };

  const visit = (container: SyntaxNode, depth: number): void => {
    let previous: SyntaxNode | null = null;
    for (let child = container.firstChild; child; child = child.nextSibling) {
      if (!isBlockChild(child)) {
        continue;
      }
      if (previous) {
        considerGap(previous.to, child.from, depth);
      }
      previous = child;
      if (child.name === "Blockquote") {
        visit(child, depth + 1);
      }
    }
    // 末尾间隔：Enter 在文末生成的新段落行之前需要段落间距；只有 Document 的末尾算
    // （引用末尾的 `>` 空行按行内空行处理，由上面的兄弟间隔或自己的容器决定）。
    if (container.name === "Document" && previous && previous.to < doc.length) {
      considerGap(previous.to, doc.length, depth);
    }
  };

  visit(tree.topNode, 0);
  return separators;
}

/**
 * 结构分隔行集合（带状态级缓存：同一次编辑 / 同一帧里的导航与装饰共用一次遍历）。
 */
const separatorCache = new WeakMap<EditorState, readonly ParagraphSeparator[]>();

export function paragraphSeparators(state: EditorState): readonly ParagraphSeparator[] {
  const cached = separatorCache.get(state);
  if (cached) {
    return cached;
  }
  const separators = collectSeparators(state, state.field(markdownRangeIndexField, false) ?? null);
  separatorCache.set(state, separators);
  return separators;
}

/** 某一位置是否是折叠的分隔行（按行首判定）。 */
export function separatorAt(state: EditorState, position: number): ParagraphSeparator | null {
  if (position < 0 || position > state.doc.length) {
    return null;
  }
  const line = state.doc.lineAt(position);
  if (line.from !== position) {
    return null;
  }
  return paragraphSeparators(state).find((separator) => separator.position === position) ?? null;
}

/** 光标是否落在分隔行上。 */
export function caretOnSeparator(state: EditorState, position: number): boolean {
  return separatorAt(state, state.doc.lineAt(position).from) !== null;
}

/**
 * 分隔行的显示：只复用宿主已经提供的排版 token。
 *
 * - `--theme-editor-paragraph-spacing`（Desk/Web/uTools 默认 `1.25em`）是段落间距；
 * - 宿主未提供时回落到正文行高 `--theme-editor-line-height`，空行高度与旧显示一致；
 * - `em` 按该行继承的正文字号解析，不额外写字号；行高之外的几何（边框、底色、内边距）
 *   全部来自该行既有的引用/列表装饰，不做任何覆盖。
 */
export const PARAGRAPH_SEPARATOR_LINE_STYLE =
  "line-height: var(--theme-editor-paragraph-spacing, var(--theme-editor-line-height, 1.62));";

function separatorDecoration(kind: ParagraphSeparatorKind): Decoration {
  return Decoration.line({
    attributes: {
      style: PARAGRAPH_SEPARATOR_LINE_STYLE,
      "data-md-paragraph-separator": kind,
    },
  });
}

/**
 * 折叠装饰：随文档与解析覆盖度重算（不做坐标映射，因此全文替换、全选删除、宿主
 * non-history 替换都不会有越界映射问题）。
 */
export const paragraphSeparatorDecorations: Extension = EditorView.decorations.compute(
  ["doc", markdownRangeIndexField, editorModeField],
  (state): DecorationSet => {
    // 源码模式显示真实行（含真实空行高度），不折叠。
    if (state.field(editorModeField, false) === "source") {
      return Decoration.none;
    }
    const ranges = paragraphSeparators(state).map((separator) =>
      separatorDecoration(separator.kind).range(separator.position),
    );
    return ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
  },
);

/** 完整扩展：结构分隔行的折叠显示。 */
export const paragraphSeparatorExtension: Extension = [paragraphSeparatorDecorations];

/**
 * 上下键跨过结构分隔行：相邻行为分隔行时，直接落到同方向的下一块内容行。
 *
 * 不依赖几何测量（行高 / 视口），因此折叠行（高度为段落间距）与任何浏览器都得到
 * 同一个落点：段首按 ↑ 落到上一段末行行末，段末按 ↓ 落到下一段首行行首；其余位置
 * 保留目标列（`goalColumn`），列超出时夹到行末。
 */
export function separatorVerticalTarget(
  state: EditorState,
  range: SelectionRange,
  nativeTarget: SelectionRange,
  direction: "backward" | "forward",
): SelectionRange | null {
  if (!range.empty) {
    return null;
  }
  const separators = paragraphSeparators(state);
  if (separators.length === 0) {
    return null;
  }
  const separatorLines = new Set(separators.map((separator) => separator.position));
  const forward = direction === "forward";
  const step = forward ? 1 : -1;
  const line = state.doc.lineAt(range.head);
  const nativeLine = state.doc.lineAt(nativeTarget.head);
  const nativeHit = separatorLines.has(nativeLine.from);
  const adjacentNumber = line.number + step;
  const adjacentLine =
    adjacentNumber >= 1 && adjacentNumber <= state.doc.lines
      ? state.doc.line(adjacentNumber)
      : null;
  const adjacentHit = adjacentLine !== null && separatorLines.has(adjacentLine.from);
  if (!nativeHit && !adjacentHit) {
    return null;
  }
  // 原生落点已经落在分隔行上时从它继续；否则从光标相邻的分隔行开始。
  let destinationNumber = nativeHit
    ? nativeLine.number
    : (adjacentLine as { number: number }).number;
  for (;;) {
    const candidate = state.doc.line(destinationNumber);
    if (!separatorLines.has(candidate.from)) {
      break;
    }
    const next = destinationNumber + step;
    if (next < 1 || next > state.doc.lines) {
      return null;
    }
    destinationNumber = next;
  }
  const destination = state.doc.line(destinationNumber);
  // 落点是整块原子 / 专用块的起始行时不在这里接管：那些块的进入与选中由
  // `atom-selection.ts` 的既有键位语义负责（避免改变「先落到块前空行、再选中块」的既有
  // 按键次数，也不与插件面板的 reveal 逻辑抢落点）。
  const index = state.field(markdownRangeIndexField, false);
  if (index && destinationIsAtomLine(state, index, destination)) {
    return null;
  }
  // 列号按**内容列**计算（引用 / 列表 marker 在所见即所得里隐藏，用户看到的行首是内容列）。
  const tree = ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
  const contentStart = (target: typeof line): number => {
    if (tree.length === 0) {
      return target.from;
    }
    const layers = buildLayers(state, tree, Math.min(target.to, target.from + 1));
    return lineContentStart(state, target, layers);
  };
  const caretContentStart = contentStart(line);
  const destinationContentStart = contentStart(destination);
  const goal = range.goalColumn ?? range.head - caretContentStart;
  const atBoundary = forward ? range.head === line.to : range.head === caretContentStart;
  if (atBoundary) {
    // 段首按 ↑ 落到上一段末行行末；段末按 ↓ 落到下一段首行行首（Typora 口径）。
    return EditorSelection.cursor(
      forward ? destinationContentStart : destination.to,
      undefined,
      undefined,
      forward ? 0 : destination.length,
    );
  }
  const maximum = Math.max(0, destination.length - (destinationContentStart - destination.from));
  const offset = Math.min(goal, maximum);
  return EditorSelection.cursor(destinationContentStart + offset, undefined, undefined, offset);
}

/** 整块原子 / 专用块的落点行（表格、代码、HTML、MDX、分隔线、指令、Frontmatter、数学）。 */
const ATOM_LINE_KINDS: ReadonlySet<string> = new Set([
  "thematic-break",
  "table",
  "deferred-table",
  "deferred-code",
  "deferred-html",
  "html",
  "mdx-jsx",
  "directive",
  "block-math",
  "frontmatter",
]);

function destinationIsAtomLine(
  state: EditorState,
  index: MarkdownRangeIndex,
  destination: ReturnType<EditorState["doc"]["lineAt"]>,
): boolean {
  const position = Math.min(destination.to, destination.from + 1);
  return index.at(position).some((record) => ATOM_LINE_KINDS.has(record.kind));
}
