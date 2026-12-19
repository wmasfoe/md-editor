/**
 * @fileoverview Pure Markdown context inspection for dictation insertion.
 *
 * `readDictationSurroundingText` is the cheap capture-time part (same-line
 * before/after slices). Context classification is deliberately deferred until
 * the final write and uses a single line scan up to the target line instead of
 * parsing the whole document into an AST, while still tracking fenced/indented
 * code state, Setext/ATX headings, tables, list items and inline code/links.
 */
import type { DictationFormatContext } from "./types.ts";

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
  table: boolean;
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

function isListLine(line: string): boolean {
  const content = stripUpToThreeSpaces(stripBlockquote(line));
  return /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.test(content);
}

function isIndentedCodeLine(line: string): boolean {
  if (!(line.startsWith("    ") || line.startsWith("\t"))) return false;
  return line.trim().length > 0;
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

function classifyLineInfo(
  info: LineInfo | undefined,
  fromOffset: number,
  toOffset: number,
): { readonly context: DictationFormatContext; readonly groupId: number } {
  if (!info) return { context: "prose", groupId: -1 };
  if (info.codeId !== null) return { context: "code", groupId: info.codeId };
  if (info.headingId !== null) return { context: "heading", groupId: info.headingId };
  if (info.table) return { context: "inline", groupId: info.lineStart };
  if (isListLine(info.text)) return { context: "inline", groupId: info.lineStart };
  const relFrom = fromOffset - info.lineStart;
  const relTo = Math.max(relFrom, toOffset - info.lineStart);
  if (isInlineSyntaxAt(info.text, relFrom, relTo)) {
    return { context: "inline", groupId: info.lineStart };
  }
  return { context: "prose", groupId: info.lineStart };
}

/**
 * Single line-oriented scan only up to the target lines (plus one lookahead for
 * Setext/table-header detection). Tracks fenced/indented code state, ATX/Setext
 * headings and GFM table blocks without building an AST for the whole document.
 */
function scanLines(markdown: string, targetLineStarts: ReadonlySet<number>): Map<number, LineInfo> {
  const targets = new Map<number, LineInfo>();
  const maxTargetStart = Math.max(...targetLineStarts);
  const length = markdown.length;
  let position = 0;
  let lineStart = 0;
  let activeFence: FenceSpec | null = null;
  let indentedCodeStart: number | null = null;
  let previousLineStart = -1;
  let previousLineText = "";
  let previousLineInfo: LineInfo | null = null;
  let tableState: "none" | "header-candidate" | "in-table" = "none";

  while (lineStart <= length) {
    const newline = markdown.indexOf("\n", position);
    const lineEnd = newline === -1 ? length : newline;
    const text = markdown.slice(lineStart, lineEnd);

    const info: LineInfo = {
      lineStart,
      text,
      codeId: null,
      headingId: null,
      table: false,
    };

    if (activeFence) {
      info.codeId = activeFence.id;
      if (isFenceClose(text, activeFence)) {
        activeFence = null;
      }
      indentedCodeStart = null;
    } else {
      const opening = fenceFromLine(text);
      if (opening) {
        activeFence = { ...opening, id: lineStart };
        info.codeId = lineStart;
        indentedCodeStart = null;
      } else if (isIndentedCodeLine(text)) {
        if (indentedCodeStart === null) indentedCodeStart = lineStart;
        info.codeId = indentedCodeStart;
      } else if (text.trim().length > 0) {
        indentedCodeStart = null;
      }
    }

    // Heading: ATX immediately; Setext heading marks the preceding text line.
    if (info.codeId === null) {
      if (isAtxHeading(text)) {
        info.headingId = lineStart;
      } else if (
        isSetextUnderline(text) &&
        previousLineInfo !== null &&
        previousLineInfo.codeId === null &&
        previousLineText.trim().length > 0 &&
        !isAtxHeading(previousLineText)
      ) {
        info.headingId = previousLineStart;
        if (previousLineInfo.headingId === null) {
          previousLineInfo.headingId = previousLineStart;
        }
      }
    }

    // GFM tables: a pipe row followed by a delimiter row starts a table block.
    if (info.codeId === null) {
      if (tableState === "in-table") {
        if (isPipeRow(text)) {
          info.table = true;
        } else {
          tableState = "none";
        }
      } else if (tableState === "header-candidate" && isDelimiterRow(text)) {
        info.table = true;
        if (previousLineInfo !== null) previousLineInfo.table = true;
        tableState = "in-table";
      } else if (isPipeRow(text) && !isDelimiterRow(text)) {
        tableState = "header-candidate";
      } else if (isDelimiterRow(text)) {
        info.table = true;
        tableState = "in-table";
      } else if (text.trim().length > 0) {
        tableState = "none";
      }
    } else {
      tableState = "none";
    }

    if (targetLineStarts.has(lineStart)) {
      targets.set(lineStart, info);
    }
    previousLineStart = lineStart;
    previousLineText = text;
    previousLineInfo = info;

    // One line of lookahead past the last target line is enough for Setext and
    // table-header detection; stop scanning there instead of reading to EOF.
    if (lineStart > maxTargetStart) break;
    if (newline === -1) break;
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
  const startInfo = classifyLineInfo(infos.get(startSpan.start), start, start);
  if (start === end) return startInfo.context;
  const endInfo = classifyLineInfo(infos.get(endSpan.start), endOffset, endOffset);
  if (startInfo.context !== endInfo.context) return "prose";
  if (startInfo.context === "prose") return "prose";
  if (startInfo.context === "inline") {
    return startSpan.start === endSpan.start ? "inline" : "prose";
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
