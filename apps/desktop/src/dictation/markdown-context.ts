/**
 * @fileoverview Pure Markdown context inspection for dictation insertion.
 *
 * The formatter needs bounded same-line context around the target selection and
 * a coarse document context. We use the same Lezer GFM grammar as the editor
 * for block detection, falling back to prose when no special block applies.
 */
import type { SyntaxNode } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import type { DictationFormatContext } from "./types.ts";

const markdownParser = parser.configure(GFM);

const CODE_NODES = new Set(["FencedCode", "CodeBlock"]);
const HEADING_NODES = new Set([
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
]);
const INLINE_NODES = new Set([
  "Table",
  "TableHeader",
  "TableRow",
  "TableCell",
  "ListItem",
  "Link",
  "LinkReference",
  "LinkLabel",
  "InlineCode",
  "Autolink",
  "URL",
]);

export interface DictationSurroundingText {
  /** Same-line text before the selection, excluding the selection itself. */
  readonly before: string;
  /** Same-line text after the selection, excluding the selection itself. */
  readonly after: string;
}

export interface DictationContextResult extends DictationSurroundingText {
  readonly context: DictationFormatContext;
}

function clampOffset(value: number, length: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), length));
}

/**
 * Prefix/suffix on the lines touching the selection boundaries. Snapshot
 * markdown is normalized to LF, so offsets are UTF-16 code unit indexes.
 */
export function readDictationSurroundingText(
  markdown: string,
  from: number,
  to: number,
): DictationSurroundingText {
  const length = markdown.length;
  const start = clampOffset(from, length);
  const end = Math.max(start, clampOffset(to, length));
  const beforeStart = markdown.lastIndexOf("\n", start - 1) + 1;
  const afterBreak = markdown.indexOf("\n", end);
  const afterEnd = afterBreak === -1 ? length : afterBreak;
  return {
    before: markdown.slice(beforeStart, start),
    after: markdown.slice(end, afterEnd),
  };
}

interface PositionContext {
  readonly context: DictationFormatContext;
  /** Ranges of every ancestor of the selected category; used for selection containment. */
  readonly ranges: readonly { readonly from: number; readonly to: number }[];
}

function chainAt(tree: ReturnType<typeof markdownParser.parse>, pos: number): SyntaxNode | null {
  const right = tree.resolveInner(pos, 1);
  const rightHasContent = right.name !== "Document";
  if (rightHasContent) return right;
  if (pos > 0) {
    const left = tree.resolveInner(pos, -1);
    if (left.name !== "Document") return left;
  }
  return null;
}

function collectChain(node: SyntaxNode | null): readonly SyntaxNode[] {
  const chain: SyntaxNode[] = [];
  let current = node;
  while (current && current.name !== "Document") {
    chain.push(current);
    current = current.parent;
  }
  return chain;
}

function classifyAt(tree: ReturnType<typeof markdownParser.parse>, pos: number): PositionContext {
  const chain = collectChain(chainAt(tree, pos));
  const codeNodes = chain.filter((node) => CODE_NODES.has(node.name));
  if (codeNodes.length > 0) {
    return {
      context: "code",
      ranges: codeNodes.map((node) => ({ from: node.from, to: node.to })),
    };
  }
  const headingNodes = chain.filter((node) => HEADING_NODES.has(node.name));
  if (headingNodes.length > 0) {
    return {
      context: "heading",
      ranges: headingNodes.map((node) => ({ from: node.from, to: node.to })),
    };
  }
  const inlineNodes = chain.filter((node) => INLINE_NODES.has(node.name));
  if (inlineNodes.length > 0) {
    return {
      context: "inline",
      ranges: inlineNodes.map((node) => ({ from: node.from, to: node.to })),
    };
  }
  return { context: "prose", ranges: [] };
}

function isContained(
  start: PositionContext,
  end: PositionContext,
  from: number,
  to: number,
): boolean {
  if (start.context !== end.context) return false;
  if (start.context === "prose") return true;
  const endRanges = new Set(end.ranges.map((range) => `${range.from}:${range.to}`));
  return start.ranges.some(
    (range) => endRanges.has(`${range.from}:${range.to}`) && from >= range.from && to <= range.to,
  );
}

/**
 * Classify the selection for formatting:
 * - code: inside a fenced or indented code block;
 * - heading: inside an ATX / Setext heading;
 * - inline: table cells/rows, links, list items, inline code, autolinks;
 * - prose: ordinary text or a selection spanning different blocks.
 */
export function classifyDictationContext(
  markdown: string,
  from: number,
  to: number,
): DictationFormatContext {
  const length = markdown.length;
  const start = clampOffset(from, length);
  const end = Math.max(start, clampOffset(to, length));
  if (length === 0) return "prose";
  const tree = markdownParser.parse(markdown);
  if (start === end) {
    // Cursor at a boundary (often end-of-line) can belong to the block on its left.
    return classifyAt(tree, Math.max(0, Math.min(start, length))).context;
  }
  const startContext = classifyAt(tree, Math.min(start, length - 1));
  const endContext = classifyAt(tree, Math.max(start, Math.min(end - 1, length - 1)));
  return isContained(startContext, endContext, start, end) ? startContext.context : "prose";
}

export function inspectDictationContext(
  markdown: string,
  from: number,
  to: number,
): DictationContextResult {
  const surrounding = readDictationSurroundingText(markdown, from, to);
  return {
    ...surrounding,
    context: classifyDictationContext(markdown, from, to),
  };
}
