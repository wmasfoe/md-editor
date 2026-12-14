import { Tokenizer, type MarkedExtension } from "marked";

/**
 * CommonMark 0.31.2 §2.2 Tab 缩进与引文制表位对齐适配器。
 *
 * 仅处理：
 * 1. 缩进代码块（`code`）：按 4 列制表位消耗前导缩进，修复 `  \t` 等仅剥离 2 空格的问题（CM `#2`）；
 * 2. 引文块（`blockquote`）及其内部块头：仅剥离 ` {0,3}>` 与可选 1 列，跨边界 Tab 转虚拟空格并记录列偏移，
 *    短 Tab 结构展开只用于识别块头（`#`/`-`/`>`/围栏/分隔线），绝不泄漏到段落正文或围栏正文。
 */

interface BlockquoteLineContext {
  readonly text: string;
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

const defaultCode = Tokenizer.prototype.code;
const defaultFences = Tokenizer.prototype.fences;
const defaultHeading = Tokenizer.prototype.heading;
const defaultHr = Tokenizer.prototype.hr;
const defaultBlockquote = Tokenizer.prototype.blockquote;
const defaultList = Tokenizer.prototype.list;
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;

const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const BLANK_LINE_RE = /^[ \t]*$/;
const LEADING_TAB_WS_RE = /^[ \t]*\t/;
const LEADING_WS_RE = /^[ \t]+/;

function countIndentColumns(line: string, startCol = 0): number {
  let col = startCol;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
    } else if (ch === "\t") {
      col += 4 - (col % 4);
    } else {
      break;
    }
  }
  return col - startCol;
}

/**
 * 从单行开头消耗最多 `maxCols` 列缩进（Tab 按 4 列对齐；跨边界时剩余列补为空格），保留后续内容 Tab。
 */
function stripColumnsUpTo(line: string, maxCols: number, startCol = 0): string {
  if (maxCols <= 0 || line.length === 0) return line;
  let col = startCol;
  let consumed = 0;
  let i = 0;
  while (i < line.length && consumed < maxCols) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
      consumed += 1;
      i += 1;
    } else if (ch === "\t") {
      const tabWidth = 4 - (col % 4);
      if (consumed + tabWidth <= maxCols) {
        col += tabWidth;
        consumed += tabWidth;
        i += 1;
      } else {
        const used = maxCols - consumed;
        const remaining = tabWidth - used;
        return " ".repeat(remaining) + line.slice(i + 1);
      }
    } else {
      break;
    }
  }
  return line.slice(i);
}

function rtrimIndentedCodeRaw(raw: string): string {
  const lines = raw.split("\n");
  let lastNonBlank = lines.length - 1;
  while (lastNonBlank >= 0 && BLANK_LINE_RE.test(lines[lastNonBlank] ?? "")) {
    lastNonBlank -= 1;
  }
  return lines.length - lastNonBlank <= 2 ? raw : lines.slice(0, lastNonBlank + 1).join("\n");
}

function computeLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function findLineIndexAtOffset(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const start = lineStarts[mid]!;
    if (start === offset) return mid;
    if (start < offset) low = mid + 1;
    else high = mid - 1;
  }
  return Math.max(0, low - 1);
}

function getContextStack(tokenizer: Tokenizer): BlockquoteLineContext[] {
  let stack = blockquoteContextStacks.get(tokenizer);
  if (!stack) {
    stack = [];
    blockquoteContextStacks.set(tokenizer, stack);
  }
  return stack;
}

function resolveLineOffsetsForSrc(tokenizer: Tokenizer, src: string): readonly number[] | null {
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) return null;

  for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
    const ctx = stack[idx]!;
    if (src.length > ctx.text.length || !ctx.text.endsWith(src)) {
      continue;
    }
    const startOffset = ctx.text.length - src.length;
    if (startOffset !== 0 && ctx.text.charCodeAt(startOffset - 1) !== 10) {
      continue;
    }
    const startLine = findLineIndexAtOffset(ctx.lineStarts, startOffset);
    return ctx.lineOffsets.slice(startLine);
  }
  return null;
}

function stripBlockquoteMarkerLine(
  line: string,
  startCol: number,
): { readonly text: string; readonly colOffset: number } {
  const match = BLOCKQUOTE_LEADING_MARKER_RE.exec(line);
  if (!match) {
    return { text: line, colOffset: startCol };
  }
  const afterGtIdx = match[1]!.length + 1;
  const colAfterGt = startCol + afterGtIdx;
  const nextChar = line[afterGtIdx];
  if (nextChar === " ") {
    return {
      text: line.slice(afterGtIdx + 1),
      colOffset: colAfterGt + 1,
    };
  }
  if (nextChar === "\t") {
    const tabWidth = 4 - (colAfterGt % 4);
    const virtualSpaces = tabWidth - 1;
    return {
      text: (virtualSpaces > 0 ? " ".repeat(virtualSpaces) : "") + line.slice(afterGtIdx + 1),
      colOffset: colAfterGt + 1,
    };
  }
  return {
    text: line.slice(afterGtIdx),
    colOffset: colAfterGt,
  };
}

function stripBlockquoteLinesWithOffsets(
  input: string,
  parentOffsets: readonly number[] | null,
  lineStartBase = 0,
): BlockquoteLineContext {
  const rawLines = input.split("\n");
  const strippedLines: string[] = [];
  const lineOffsets: number[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const startCol = parentOffsets?.[lineStartBase + i] ?? 0;
    const stripped = stripBlockquoteMarkerLine(rawLines[i]!, startCol);
    strippedLines.push(stripped.text);
    lineOffsets.push(stripped.colOffset);
  }

  const text = strippedLines.join("\n");
  return {
    text,
    lineOffsets,
    lineStarts: computeLineStarts(text),
  };
}

function expandShortLeadingTabFirstLine(
  src: string,
  col0: number,
): { readonly expandedSrc: string; readonly delta: number } | null {
  const nlIdx = src.indexOf("\n");
  const firstLine = nlIdx === -1 ? src : src.slice(0, nlIdx);
  if (!LEADING_TAB_WS_RE.test(firstLine)) {
    return null;
  }
  const indentCols = countIndentColumns(firstLine, col0);
  if (indentCols >= 4) {
    return null;
  }
  const wsMatch = LEADING_WS_RE.exec(firstLine);
  if (!wsMatch) {
    return null;
  }
  const wsLen = wsMatch[0].length;
  return {
    expandedSrc: " ".repeat(indentCols) + src.slice(wsLen),
    delta: indentCols - wsLen,
  };
}

function runWithShortTabFirstLine<T extends { raw: string }>(
  tokenizer: Tokenizer,
  src: string,
  delegate: (effectiveSrc: string) => T | undefined,
): T | false | undefined {
  const lineOffsets = resolveLineOffsetsForSrc(tokenizer, src);
  if (!lineOffsets) return false;
  const expanded = expandShortLeadingTabFirstLine(src, lineOffsets[0] ?? 0);
  if (!expanded) return false;
  const token = delegate(expanded.expandedSrc);
  if (!token) return undefined;
  return {
    ...token,
    raw: src.slice(0, token.raw.length - expanded.delta),
  };
}

function trimLeadingWhitespacePerLine(text: string): string {
  if (!LEADING_WS_RE.test(text) && !/\n[ \t]+/.test(text)) {
    return text;
  }
  return text
    .split("\n")
    .map((line) => line.replace(LEADING_WS_RE, ""))
    .join("\n");
}

function normalizeParagraphTextInTabBlockquote<T extends { text: string; tokens?: unknown[] }>(
  tokenizer: Tokenizer,
  src: string,
  delegate: (input: string) => T | undefined,
): T | false | undefined {
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) {
    return false;
  }
  const token = delegate(src);
  if (!token) {
    return token;
  }
  const trimmed = trimLeadingWhitespacePerLine(token.text);
  if (trimmed === token.text) {
    return token;
  }
  const queued = tokenizer.lexer.inlineQueue.at(-1);
  if (queued && queued.tokens === token.tokens) {
    queued.src = trimmed;
  }
  return { ...token, text: trimmed };
}

/**
 * 创建 CommonMark Tab 缩进与引文制表位适配的 Marked 扩展。
 * `onBlockStart` 用于在进入任何 inline pass 前为共享 `lexer` 挂载栈帧追踪。
 */
export function createCommonMarkTabExtension(
  onBlockStart: (tokenizer: Tokenizer) => void,
): MarkedExtension["tokenizer"] {
  return {
    code(src: string) {
      const lineOffsets = resolveLineOffsetsForSrc(this, src);
      if (!lineOffsets) {
        const token = defaultCode.call(this, src);
        if (!token || token.codeBlockStyle !== "indented") {
          return token;
        }
        const fixedText = token.raw
          .split("\n")
          .map((line) => stripColumnsUpTo(line, 4, 0))
          .join("\n");
        return fixedText === token.text ? token : { ...token, text: fixedText };
      }

      const lines = src.split("\n");
      if (countIndentColumns(lines[0] ?? "", lineOffsets[0] ?? 0) < 4) {
        return undefined;
      }

      let lastContentLineIdx = -1;
      let endIdx = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!;
        if (BLANK_LINE_RE.test(line)) {
          endIdx = i + 1;
          continue;
        }
        if (countIndentColumns(line, lineOffsets[i] ?? 0) >= 4) {
          lastContentLineIdx = i;
          endIdx = i + 1;
        } else {
          break;
        }
      }

      if (lastContentLineIdx === -1) {
        return undefined;
      }

      let raw = endIdx < lines.length ? lines.slice(0, endIdx).join("\n") + "\n" : src;
      raw = rtrimIndentedCodeRaw(raw);

      const rawLines = raw.split("\n");
      const text = rawLines
        .map((line, idx) => stripColumnsUpTo(line, 4, lineOffsets[idx] ?? 0))
        .join("\n");

      return {
        type: "code",
        raw,
        codeBlockStyle: "indented",
        text,
      };
    },

    fences(src: string) {
      const lineOffsets = resolveLineOffsetsForSrc(this, src);
      if (!lineOffsets) {
        return false;
      }
      const firstExpansion = expandShortLeadingTabFirstLine(src, lineOffsets[0] ?? 0);
      if (!firstExpansion) {
        const firstLine = src.split("\n", 1)[0] ?? "";
        const fenceIndent = /^ {1,3}/.exec(firstLine)?.[0].length ?? 0;
        if (fenceIndent === 0 || !/^ {1,3}(?:`{3,}|~{3,})/.test(firstLine)) {
          return false;
        }
        const token = defaultFences.call(this, src);
        if (!token) {
          return false;
        }
        const rawLines = token.raw.split("\n");
        const bodyLines = rawLines.slice(1, rawLines.length - 1);
        const adjustedBody = bodyLines
          .map((line, idx) => stripColumnsUpTo(line, fenceIndent, lineOffsets[idx + 1] ?? 0))
          .join("\n");
        return adjustedBody === token.text ? token : { ...token, text: adjustedBody };
      }

      const origLines = src.split("\n");
      const openExpanded = firstExpansion.expandedSrc.split("\n", 1)[0] ?? "";
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(openExpanded);
      if (!fenceMatch) {
        return false;
      }
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const fenceIndent = /^ {0,3}/.exec(openExpanded)?.[0].length ?? 0;

      const normalizedLines = [openExpanded];
      for (let i = 1; i < origLines.length; i += 1) {
        const line = origLines[i]!;
        const indentCols = countIndentColumns(line, lineOffsets[i] ?? 0);
        if (indentCols < 4 && LEADING_TAB_WS_RE.test(line)) {
          const trimmed = line.replace(LEADING_WS_RE, "");
          if (trimmed.startsWith(fenceChar.repeat(fenceLen)) && /^[`~]+[ \t]*$/.test(trimmed)) {
            normalizedLines.push(" ".repeat(indentCols) + trimmed);
            continue;
          }
        }
        normalizedLines.push(line);
      }

      const token = defaultFences.call(this, normalizedLines.join("\n"));
      if (!token) {
        return false;
      }
      const consumedLines = token.raw.split("\n").length;
      const hasTrailingNewline = token.raw.endsWith("\n");
      const hasClosingFence =
        origLines[consumedLines - (hasTrailingNewline ? 2 : 1)]
          ?.replace(LEADING_WS_RE, "")
          .startsWith(fenceChar.repeat(fenceLen)) ?? false;
      const bodyEnd =
        consumedLines - (hasTrailingNewline ? (hasClosingFence ? 2 : 1) : hasClosingFence ? 1 : 0);
      const adjustedBody = origLines
        .slice(1, bodyEnd)
        .map((line, idx) => stripColumnsUpTo(line, fenceIndent, lineOffsets[idx + 1] ?? 0))
        .join("\n");
      const realRaw =
        origLines.slice(0, consumedLines - (hasTrailingNewline ? 1 : 0)).join("\n") +
        (hasTrailingNewline ? "\n" : "");
      return {
        ...token,
        raw: realRaw,
        text: adjustedBody,
      };
    },

    heading(src: string) {
      onBlockStart(this);
      return runWithShortTabFirstLine(this, src, (effectiveSrc) =>
        defaultHeading.call(this, effectiveSrc),
      );
    },

    hr(src: string) {
      return runWithShortTabFirstLine(this, src, (effectiveSrc) =>
        defaultHr.call(this, effectiveSrc),
      );
    },

    list(src: string) {
      onBlockStart(this);
      const lineOffsets = resolveLineOffsetsForSrc(this, src);
      if (!lineOffsets) return false;
      const firstExpansion = expandShortLeadingTabFirstLine(src, lineOffsets[0] ?? 0);
      if (!firstExpansion) return false;

      const origLines = src.split("\n");
      const expandedLines = [firstExpansion.expandedSrc.split("\n", 1)[0] ?? ""];
      const lineDeltas = [firstExpansion.delta];
      for (let i = 1; i < origLines.length; i += 1) {
        const line = origLines[i]!;
        const indentCols = countIndentColumns(line, lineOffsets[i] ?? 0);
        if (indentCols < 4 && /^[ \t]*\t(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)) {
          const wsLen = LEADING_WS_RE.exec(line)![0].length;
          expandedLines.push(" ".repeat(indentCols) + line.slice(wsLen));
          lineDeltas.push(indentCols - wsLen);
        } else {
          expandedLines.push(line);
          lineDeltas.push(0);
        }
      }

      const token = defaultList.call(this, expandedLines.join("\n"));
      if (!token) return undefined;
      const consumedLines = token.raw.split("\n").length;
      const totalDelta = lineDeltas.slice(0, consumedLines).reduce((sum, delta) => sum + delta, 0);
      return {
        ...token,
        raw: src.slice(0, token.raw.length - totalDelta),
      };
    },

    blockquote(src: string) {
      onBlockStart(this);
      const parentOffsets = resolveLineOffsetsForSrc(this, src);
      let effectiveSrc = src;
      let effectiveOffsets = parentOffsets;
      let restoredByLineCount = false;

      if (parentOffsets && LEADING_TAB_WS_RE.test(src.split("\n", 1)[0] ?? "")) {
        const origLines = src.split("\n");
        const firstIndent = countIndentColumns(origLines[0] ?? "", parentOffsets[0] ?? 0);
        if (firstIndent < 4 && /^[ \t]*\t>/.test(origLines[0] ?? "")) {
          const normalizedLines: string[] = [];
          const normalizedOffsets: number[] = [];
          for (let i = 0; i < origLines.length; i += 1) {
            const line = origLines[i]!;
            const col = parentOffsets[i] ?? 0;
            const indent = countIndentColumns(line, col);
            if (indent < 4 && /^[ \t]*\t>/.test(line)) {
              const wsLen = LEADING_WS_RE.exec(line)![0].length;
              normalizedLines.push(" ".repeat(indent) + line.slice(wsLen));
              normalizedOffsets.push(col);
            } else {
              normalizedLines.push(line);
              normalizedOffsets.push(col);
            }
          }
          effectiveSrc = normalizedLines.join("\n");
          effectiveOffsets = normalizedOffsets;
          restoredByLineCount = true;
        }
      }

      const match = this.rules.block.blockquote.exec(effectiveSrc);
      if (!match) {
        return false;
      }

      const hasParentShift =
        effectiveOffsets !== null && effectiveOffsets.some((col) => col % 4 !== 0);
      if (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0]) && !restoredByLineCount) {
        return false;
      }

      const stack = getContextStack(this);
      const stackBaseLength = stack.length;
      const originalOther = this.rules.other;
      const sourceLines = match[0].split("\n");
      let chunkLineCursor = 0;

      const tabAwareReplacer = {
        [Symbol.replace](input: string): string {
          const linesOfInput = input.split("\n");
          let lineStartBase = chunkLineCursor;
          if (linesOfInput[0] !== undefined && sourceLines[chunkLineCursor] !== linesOfInput[0]) {
            for (let probe = chunkLineCursor; probe < sourceLines.length; probe += 1) {
              if (sourceLines[probe] === linesOfInput[0]) {
                lineStartBase = probe;
                break;
              }
            }
          }
          const ctx = stripBlockquoteLinesWithOffsets(input, effectiveOffsets, lineStartBase);
          chunkLineCursor = lineStartBase + linesOfInput.length;
          stack.push(ctx);
          return ctx.text;
        },
      };

      this.rules.other = {
        ...originalOther,
        blockquoteSetextReplace2: tabAwareReplacer as unknown as RegExp,
      };

      try {
        const token = defaultBlockquote.call(this, effectiveSrc);
        if (!token || !restoredByLineCount) {
          return token;
        }
        const lineCount = token.raw.split("\n").length;
        return {
          ...token,
          raw: src.split("\n").slice(0, lineCount).join("\n"),
        };
      } finally {
        this.rules.other = originalOther;
        stack.length = stackBaseLength;
      }
    },

    paragraph(src: string) {
      onBlockStart(this);
      return normalizeParagraphTextInTabBlockquote(this, src, (input) =>
        defaultParagraph.call(this, input),
      );
    },

    text(src: string) {
      onBlockStart(this);
      return normalizeParagraphTextInTabBlockquote(this, src, (input) =>
        defaultText.call(this, input),
      );
    },
  };
}
