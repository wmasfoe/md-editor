/**
 * @fileoverview Pure Markdown context inspection for dictation insertion.
 *
 * `readDictationSurroundingText` is the cheap capture-time part (same-line
 * before/after slices). Context classification is deliberately deferred until
 * the final write and uses one bounded line scan from the start of the document
 * to the target lines (plus one lookahead), avoiding a whole-document AST parse
 * while preserving CommonMark relative-indent semantics:
 * - indented code cannot interrupt a paragraph and is relative to the active
 *   list item's content indent;
 * - list items keep nested lists / continuation lines as inline fragments;
 * - fenced code blocks remain code even after a long body;
 * - tables keep multi-line selections inline while different blocks stay prose.
 */
import { GFM, parser } from "@lezer/markdown";
import type { DictationFormatContext } from "./types.ts";

const inlineParser = parser.configure(GFM);
const INLINE_OPEN_NODES = new Set(["InlineCode", "Link", "LinkReference"]);
const MAX_INLINE_BLOCK_CHARS = 20_000;
const MAX_INLINE_BLOCK_LINES = 200;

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

interface LineSpan {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function lineSpanAt(markdown: string, offset: number): LineSpan {
  const length = markdown.length;
  const pos = clampOffset(offset, length);
  const start = pos === 0 ? 0 : markdown.lastIndexOf("\n", pos - 1) + 1;
  const breakIndex = markdown.indexOf("\n", pos);
  const end = breakIndex === -1 ? length : breakIndex;
  return { start, end, text: markdown.slice(start, end) };
}

interface FenceSpec {
  readonly char: "`" | "~";
  readonly length: number;
  readonly id: number;
}

interface LineInfo {
  readonly lineStart: number;
  readonly text: string;
  codeId: number | null;
  headingId: number | null;
  listItemId: number | null;
  tableId: number | null;
  proseId: number | null;
}

interface ListFrame {
  readonly contentIndent: number;
  readonly itemId: number;
  paragraphActive: boolean;
  blankSinceContent: boolean;
}

function stripBlockquote(line: string): string {
  let rest = line;
  for (let guard = 0; guard < 8; guard += 1) {
    const match = /^ {0,3}> ?/.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

function stripUpToThreeSpaces(line: string): string {
  return line.replace(/^ {0,3}/, "");
}

function fenceFromLine(line: string): { readonly char: "`" | "~"; readonly length: number } | null {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  const match = /^(`{3,}|~{3,})(.*)$/.exec(content);
  if (!match) return null;
  const marker = match[1];
  const char = marker[0] as "`" | "~";
  if (char === "`" && match[2].includes("`")) return null;
  return { char, length: marker.length };
}

function isFenceClose(line: string, fence: FenceSpec): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  const match = /^(`{3,}|~{3,})[ \t]*$/.exec(content);
  if (!match) return false;
  return match[1][0] === fence.char && match[1].length >= fence.length;
}

function isAtxHeading(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  return /^#{1,6}(?:[ \t]|$)/.test(content);
}

function isSetextUnderline(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  return /^(?:=+|-+)[ \t]*$/.test(content) && content.length > 0;
}

function isThematicBreak(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  return /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(content);
}

function isDelimiterRow(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line)).trim();
  if (!content.includes("|")) return false;
  return (
    /^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$/.test(content) ||
    /^\|(?:\s*:?-{1,}:?\s*\|)+$/.test(content)
  );
}

function isPipeRow(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line)).trim();
  return content.includes("|") && content.length > 0;
}

function measureLeading(line: string): { readonly columns: number; readonly rest: string } {
  let columns = 0;
  let index = 0;
  while (index < line.length) {
    const ch = line[index];
    if (ch === " ") {
      columns += 1;
      index += 1;
    } else if (ch === "\t") {
      columns += 4 - (columns % 4);
      index += 1;
    } else {
      break;
    }
  }
  return { columns, rest: line.slice(index) };
}

function parseListMarker(rest: string): { readonly contentWidth: number } | null {
  const match = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(rest);
  if (!match) return null;
  const marker = match[1];
  const spacing = match[2];
  if (spacing.length === 0) return { contentWidth: marker.length + 1 };
  let spacingColumns = 0;
  for (const ch of spacing) {
    if (ch === " ") spacingColumns += 1;
    else if (ch === "\t") spacingColumns += 4 - (spacingColumns % 4);
  }
  // CommonMark: 1-4 spaces after the marker set content indent; 5+ means one
  // space plus indented content inside the item (handled as continuation).
  const effectiveSpacing = spacingColumns >= 5 ? 1 : spacingColumns;
  return { contentWidth: marker.length + effectiveSpacing };
}

/**
 * True when the offset falls inside an inline code span or Markdown link
 * label/destination on the given line (relative offsets).
 */
function isInlineSyntaxAt(line: string, relFrom: number, relTo: number): boolean {
  const contains = (start: number, end: number): boolean =>
    (relFrom >= start && relFrom < end) ||
    (relTo > start && relTo <= end) ||
    (relFrom < start && relTo > end);

  // Inline code spans: matching runs of backticks.
  let cursor = 0;
  while (cursor < line.length) {
    if (line[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    let openLen = 0;
    while (cursor + openLen < line.length && line[cursor + openLen] === "`") openLen += 1;
    let search = cursor + openLen;
    let closeStart = -1;
    while (search < line.length) {
      if (line[search] !== "`") {
        search += 1;
        continue;
      }
      let len = 0;
      while (search + len < line.length && line[search + len] === "`") len += 1;
      if (len === openLen) {
        closeStart = search;
        break;
      }
      search += len;
    }
    if (closeStart === -1) break;
    if (contains(cursor, closeStart + openLen)) return true;
    cursor = closeStart + openLen;
  }

  // Inline/reference links: [label](dest) or [label][ref].
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] !== "[") continue;
    if (index > 0 && line[index - 1] === "\\") continue;
    let depth = 0;
    let close = -1;
    for (let scan = index; scan < line.length; scan += 1) {
      if (line[scan] === "\\") {
        scan += 1;
        continue;
      }
      if (line[scan] === "[") depth += 1;
      else if (line[scan] === "]") {
        depth -= 1;
        if (depth === 0) {
          close = scan;
          break;
        }
      }
    }
    if (close === -1) continue;
    const after = line[close + 1];
    if (after !== "(" && after !== "[") continue;
    let linkEnd = close + 1;
    const closer = after === "(" ? ")" : "]";
    for (let scan = close + 2; scan < line.length; scan += 1) {
      if (line[scan] === "\\") {
        scan += 1;
        continue;
      }
      if (line[scan] === closer) {
        linkEnd = scan + 1;
        break;
      }
    }
    if (contains(index, linkEnd)) return true;
  }
  return false;
}

function paragraphEndOffset(markdown: string, startOffset: number): number {
  const length = markdown.length;
  let position = startOffset;
  let lines = 0;
  while (position < length && lines < MAX_INLINE_BLOCK_LINES) {
    const newline = markdown.indexOf("\n", position);
    const lineEnd = newline === -1 ? length : newline;
    const text = markdown.slice(position, lineEnd);
    if (lines > 0 && text.trim().length === 0) return position;
    if (lines > 0 && (isAtxHeading(text) || fenceFromLine(text) !== null)) return position;
    if (position - startOffset > MAX_INLINE_BLOCK_CHARS) return position;
    lines += 1;
    if (newline === -1) return length;
    position = newline + 1;
  }
  return position;
}

/**
 * Bounded inline containment check using Lezer/GFM only for the paragraph that
 * contains the selection. Used for multi-line inline code/links (which can span
 * line breaks) and never for the whole document.
 */
function inlineSpanContains(
  markdown: string,
  info: LineInfo | undefined,
  from: number,
  to: number,
): boolean {
  if (!info || info.proseId === null) return false;
  const blockStart = info.proseId;
  const blockEnd = Math.min(
    paragraphEndOffset(markdown, blockStart),
    blockStart + MAX_INLINE_BLOCK_CHARS,
  );
  if (from < blockStart || to > blockEnd) return false;
  const block = markdown.slice(blockStart, blockEnd);
  // Cheap guard: only paragraphs containing possible inline code/link markers.
  if (!block.includes("`") && !block.includes("[")) return false;
  const tree = inlineParser.parse(block);
  const localFrom = from - blockStart;
  const localTo = to - blockStart;
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(localFrom, 1);
  while (node) {
    if (INLINE_OPEN_NODES.has(node.name) && node.from <= localFrom && node.to >= localTo) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

function classifyLineInfo(
  info: LineInfo | undefined,
  fromOffset: number,
  toOffset: number,
): { readonly context: DictationFormatContext; readonly groupId: number } {
  if (!info) return { context: "prose", groupId: -1 };
  if (info.codeId !== null) return { context: "code", groupId: info.codeId };
  if (info.headingId !== null) return { context: "heading", groupId: info.headingId };
  if (info.listItemId !== null) return { context: "inline", groupId: info.listItemId };
  if (info.tableId !== null) return { context: "inline", groupId: info.tableId };
  const relFrom = fromOffset - info.lineStart;
  const relTo = Math.max(relFrom, toOffset - info.lineStart);
  if (isInlineSyntaxAt(info.text, relFrom, relTo)) {
    return { context: "inline", groupId: info.proseId ?? info.lineStart };
  }
  return { context: "prose", groupId: info.proseId ?? info.lineStart };
}

/**
 * Single bounded line scan only up to the target lines (plus one lookahead for
 * Setext/table-header detection). Tracks CommonMark relative indentation for
 * lists and indented code, fenced code state, headings and tables.
 */
function scanLines(markdown: string, targetLineStarts: ReadonlySet<number>): Map<number, LineInfo> {
  const targets = new Map<number, LineInfo>();
  const maxTargetStart = Math.max(...targetLineStarts);
  const length = markdown.length;
  const listStack: ListFrame[] = [];
  let activeFence: FenceSpec | null = null;
  let indentedCode: { readonly id: number; readonly containerIndent: number } | null = null;
  let rootParagraphActive = false;
  let rootParagraphId: number | null = null;
  let tableState: "none" | "header-candidate" | "in-table" = "none";
  let tableId = -1;
  let previousLineStart = -1;
  let previousLineText = "";
  let previousLineInfo: LineInfo | null = null;
  let position = 0;
  let lineStart = 0;

  const record = (info: LineInfo) => {
    if (targetLineStarts.has(info.lineStart)) targets.set(info.lineStart, info);
    previousLineStart = info.lineStart;
    previousLineText = info.text;
    previousLineInfo = info;
  };

  while (lineStart <= length) {
    const newline = markdown.indexOf("\n", position);
    const lineEnd = newline === -1 ? length : newline;
    const rawText = markdown.slice(lineStart, lineEnd);
    const info: LineInfo = {
      lineStart,
      text: rawText,
      codeId: null,
      headingId: null,
      listItemId: null,
      tableId: null,
      proseId: null,
    };

    if (activeFence) {
      info.codeId = activeFence.id;
      if (isFenceClose(rawText, activeFence)) activeFence = null;
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    const stripped = stripBlockquote(rawText);
    const { columns: indent, rest } = measureLeading(stripped);
    const blank = rest.trim().length === 0;

    if (indentedCode) {
      if (blank || indent >= indentedCode.containerIndent + 4) {
        info.codeId = indentedCode.id;
        record(info);
        if (lineStart > maxTargetStart || newline === -1) break;
        position = newline + 1;
        lineStart = position;
        continue;
      }
      indentedCode = null;
    }

    if (blank) {
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      for (const frame of listStack) {
        frame.paragraphActive = false;
        frame.blankSinceContent = true;
      }
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    const openingFence = fenceFromLine(rawText);
    if (openingFence) {
      activeFence = { ...openingFence, id: lineStart };
      info.codeId = lineStart;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      for (const frame of listStack) frame.paragraphActive = false;
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    const listMarker = parseListMarker(rest);

    // Leave list frames that this line is indented out of, unless it is a
    // CommonMark lazy paragraph continuation of the active item.
    if (listStack.length > 0) {
      const top = listStack[listStack.length - 1];
      if (indent < top.contentIndent) {
        const lazyContinuation =
          top.paragraphActive &&
          !top.blankSinceContent &&
          listMarker === null &&
          !isAtxHeading(rawText) &&
          !isSetextUnderline(rawText);
        if (lazyContinuation) {
          info.listItemId = top.itemId;
          top.paragraphActive = true;
          top.blankSinceContent = false;
          record(info);
          if (lineStart > maxTargetStart || newline === -1) break;
          position = newline + 1;
          lineStart = position;
          continue;
        }
        while (listStack.length > 0 && listStack[listStack.length - 1].contentIndent > indent) {
          listStack.pop();
        }
      }
    }

    if (listStack.length > 0 && indent >= listStack[listStack.length - 1].contentIndent) {
      const frame = listStack[listStack.length - 1];
      const relativeIndent = indent - frame.contentIndent;
      if (listMarker !== null) {
        const contentIndent = indent + listMarker.contentWidth;
        frame.paragraphActive = false;
        frame.blankSinceContent = false;
        listStack.push({
          contentIndent,
          itemId: lineStart,
          paragraphActive: true,
          blankSinceContent: false,
        });
        info.listItemId = lineStart;
        rootParagraphActive = false;
        rootParagraphId = null;
        tableState = "none";
        record(info);
        if (lineStart > maxTargetStart || newline === -1) break;
        position = newline + 1;
        lineStart = position;
        continue;
      }
      if (relativeIndent >= 4 && (frame.blankSinceContent || !frame.paragraphActive)) {
        info.codeId = lineStart;
        indentedCode = { id: lineStart, containerIndent: frame.contentIndent };
        frame.paragraphActive = false;
        frame.blankSinceContent = false;
        rootParagraphActive = false;
        rootParagraphId = null;
        tableState = "none";
        record(info);
        if (lineStart > maxTargetStart || newline === -1) break;
        position = newline + 1;
        lineStart = position;
        continue;
      }
      if (isAtxHeading(rest)) {
        info.headingId = lineStart;
        frame.paragraphActive = false;
        frame.blankSinceContent = false;
        rootParagraphActive = false;
        rootParagraphId = null;
        tableState = "none";
        record(info);
        if (lineStart > maxTargetStart || newline === -1) break;
        position = newline + 1;
        lineStart = position;
        continue;
      }
      info.listItemId = frame.itemId;
      frame.paragraphActive = true;
      frame.blankSinceContent = false;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    // Root-level block context (no active list item contains this line).
    if (indent >= 4) {
      if (rootParagraphActive) {
        info.proseId = rootParagraphId ?? lineStart;
        record(info);
      } else {
        info.codeId = lineStart;
        indentedCode = { id: lineStart, containerIndent: 0 };
        rootParagraphActive = false;
        rootParagraphId = null;
        tableState = "none";
        record(info);
      }
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (listMarker !== null) {
      const contentIndent = indent + listMarker.contentWidth;
      listStack.push({
        contentIndent,
        itemId: lineStart,
        paragraphActive: true,
        blankSinceContent: false,
      });
      info.listItemId = lineStart;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (isAtxHeading(rawText)) {
      info.headingId = lineStart;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    const previousForSetext = previousLineInfo as LineInfo | null;
    if (
      isSetextUnderline(rawText) &&
      previousForSetext !== null &&
      previousForSetext.codeId === null &&
      previousForSetext.listItemId === null &&
      previousLineText.trim().length > 0 &&
      !isAtxHeading(previousLineText)
    ) {
      info.headingId = previousLineStart;
      previousForSetext.headingId = previousLineStart;
      previousForSetext.proseId = null;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (isThematicBreak(rawText)) {
      info.proseId = null;
      rootParagraphActive = false;
      rootParagraphId = null;
      tableState = "none";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (tableState === "in-table") {
      if (isPipeRow(rest)) {
        info.tableId = tableId;
        rootParagraphActive = false;
        rootParagraphId = null;
        record(info);
        if (lineStart > maxTargetStart || newline === -1) break;
        position = newline + 1;
        lineStart = position;
        continue;
      }
      tableState = "none";
      tableId = -1;
    }

    if (tableState === "header-candidate" && isDelimiterRow(rawText)) {
      const headerStart = previousLineStart;
      info.tableId = headerStart;
      const previous = previousLineInfo as LineInfo | null;
      if (previous !== null) {
        previous.tableId = headerStart;
        previous.proseId = null;
      }
      tableState = "in-table";
      tableId = headerStart;
      rootParagraphActive = false;
      rootParagraphId = null;
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (tableState === "header-candidate") {
      tableState = "none";
    }

    if (isPipeRow(rest)) {
      if (!rootParagraphActive) {
        rootParagraphActive = true;
        rootParagraphId = lineStart;
      }
      info.proseId = rootParagraphId;
      tableState = "header-candidate";
      record(info);
      if (lineStart > maxTargetStart || newline === -1) break;
      position = newline + 1;
      lineStart = position;
      continue;
    }

    if (!rootParagraphActive) {
      rootParagraphActive = true;
      rootParagraphId = lineStart;
    }
    info.proseId = rootParagraphId;
    record(info);

    if (lineStart > maxTargetStart || newline === -1) break;
    position = newline + 1;
    lineStart = position;
  }
  return targets;
}

/**
 * Classify the selection for formatting:
 * - code: inside a fenced or indented code block;
 * - heading: inside an ATX / Setext heading;
 * - inline: table cells/rows, links, list items, inline code;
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
  const startSpan = lineSpanAt(markdown, start);
  const endOffset = start === end ? start : end - 1;
  const endSpan = lineSpanAt(markdown, endOffset);
  const infos = scanLines(markdown, new Set([startSpan.start, endSpan.start]));
  const startLineInfo = infos.get(startSpan.start);
  const startInfo = classifyLineInfo(startLineInfo, start, start);
  if (start === end) {
    if (
      startInfo.context === "prose" &&
      inlineSpanContains(markdown, startLineInfo, start, start)
    ) {
      return "inline";
    }
    return startInfo.context;
  }
  const endLineInfo = infos.get(endSpan.start);
  const endInfo = classifyLineInfo(endLineInfo, endOffset, endOffset);
  if (startInfo.context !== endInfo.context) return "prose";
  if (startInfo.context === "prose") {
    if (
      startLineInfo?.proseId !== null &&
      startLineInfo?.proseId === endLineInfo?.proseId &&
      inlineSpanContains(markdown, startLineInfo, start, end)
    ) {
      return "inline";
    }
    return "prose";
  }
  return startInfo.groupId === endInfo.groupId ? startInfo.context : "prose";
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
