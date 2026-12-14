import { Tokenizer, type Lexer, type MarkedExtension, type Token } from "marked";

/**
 * CommonMark 0.31.2 §2.2 Tab 缩进与引文制表位统一适配器。
 *
 * 设计要点：
 * 1. 缩进代码块（`code`）：按 4 列制表位消耗前导缩进，修复 `  \t` 等仅剥离 2 空格的问题（CM `#2`）；
 * 2. 引文块（`blockquote`）：剥离 ` {0,3}>` 与可选 1 列，跨边界 Tab 转虚拟空格并保留原始未展开行与列偏移；
 *    向块 lexer 统一移交列对齐后的行（仅展开前导结构缩进与列表标记后短制表位），
 *    让内置 `heading`、`lheading`、`def`、`hr`、`list`、`table`、`html` 均直接按真实列数解析，
 *    无需为单个块级 token 复制多套规则；
 * 3. 代码块与围栏（`code` / `fences`）：从保留的原始行与列偏移按真实列数剥离缩进，完整保留正文 Tab 与未闭合末行；
 * 4. 段落与文本行内内容：仅移除自然语言 `text` token 的虚拟/软换行前导缩进，
 *    将原始切片直接送入共享 `inlineTokens`，完整保留跨行 `codespan` 中的真实空格与 Tab。
 */

interface BlockquoteLineContext {
  readonly text: string;
  readonly rawLines: readonly string[];
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

interface InlineWalkState {
  atLineStart: boolean;
}

const defaultCode = Tokenizer.prototype.code;
const defaultBlockquote = Tokenizer.prototype.blockquote;
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;
const defaultLheading = Tokenizer.prototype.lheading;

const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();
const markedTabInlineTokens = new WeakSet<Token[]>();
const tabWrappedLexers = new WeakSet<Lexer>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const BLANK_LINE_RE = /^[ \t]*$/;
const LEADING_WS_RE = /^[ \t]+/;
const LIST_MARKER_AFTER_INDENT_RE = /^([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;
const BACKTICK_CLOSE_RE = /^`+[ \t]*$/;
const TILDE_CLOSE_RE = /^~+[ \t]*$/;

/** 计算行首空白在给定起始列 `startCol` 下占据的列数。 */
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
 * 从单行开头消耗最多 `maxCols` 列缩进（Tab 按 4 列对齐；跨边界时剩余列补为空格），保留后续正文 Tab。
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
        const remaining = tabWidth - (maxCols - consumed);
        return " ".repeat(remaining) + line.slice(i + 1);
      }
    } else {
      break;
    }
  }
  return line.slice(i);
}

/** 将从起始列 `startCol` 开始的一段连续空白 `[ \t]` 展开为空格，同时返回展开后的列位置。 */
function expandWsFromColumn(
  ws: string,
  startCol: number,
  maxExpandCols = Number.POSITIVE_INFINITY,
): { readonly expanded: string; readonly endCol: number } {
  let col = startCol;
  let expandedCols = 0;
  let out = "";
  for (let i = 0; i < ws.length; i += 1) {
    if (expandedCols >= maxExpandCols) {
      return { expanded: out + ws.slice(i), endCol: col };
    }
    const ch = ws[i];
    if (ch === " ") {
      out += " ";
      col += 1;
      expandedCols += 1;
    } else if (ch === "\t") {
      const tabWidth = 4 - (col % 4);
      out += " ".repeat(tabWidth);
      col += tabWidth;
      expandedCols += tabWidth;
    } else {
      out += ws.slice(i);
      break;
    }
  }
  return { expanded: out, endCol: col };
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

/**
 * 依据块 lexer 当前传入的 `src` 在栈顶向下反查引文上下文及其起始行号。
 */
function resolveContextSliceForSrc(
  tokenizer: Tokenizer,
  src: string,
): { readonly ctx: BlockquoteLineContext; readonly startLine: number } | null {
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
    return {
      ctx,
      startLine: findLineIndexAtOffset(ctx.lineStarts, startOffset),
    };
  }
  return null;
}

/**
 * 按 CommonMark §2.2 / §5.1 规则剥离单行 ` {0,3}>` 与可选 1 列：
 * 若 `>` 后紧跟 `\t`，消耗其中 1 列并将剩余列转为 `virtualSpaces`，后续内容原样保留在 `rawRest`。
 */
function stripBlockquoteMarkerLine(
  line: string,
  startCol: number,
): {
  readonly rawLine: string;
  readonly rawRest: string;
  readonly virtualSpaces: number;
  readonly colOffset: number;
} {
  const match = BLOCKQUOTE_LEADING_MARKER_RE.exec(line);
  if (!match) {
    return { rawLine: line, rawRest: line, virtualSpaces: 0, colOffset: startCol };
  }
  const afterGtIdx = match[1]!.length + 1;
  const colAfterGt = startCol + afterGtIdx;
  const nextChar = line[afterGtIdx];
  if (nextChar === " ") {
    const rawRest = line.slice(afterGtIdx + 1);
    return {
      rawLine: rawRest,
      rawRest,
      virtualSpaces: 0,
      colOffset: colAfterGt + 1,
    };
  }
  if (nextChar === "\t") {
    const tabWidth = 4 - (colAfterGt % 4);
    const virtualSpaces = tabWidth - 1;
    const rawRest = line.slice(afterGtIdx + 1);
    return {
      rawLine: (virtualSpaces > 0 ? " ".repeat(virtualSpaces) : "") + rawRest,
      rawRest,
      virtualSpaces,
      colOffset: colAfterGt + 1,
    };
  }
  const rawRest = line.slice(afterGtIdx);
  return {
    rawLine: rawRest,
    rawRest,
    virtualSpaces: 0,
    colOffset: colAfterGt,
  };
}

/**
 * 为块 lexer 生成列对齐后的行文本：
 * - 从真实 `colOffset + virtualSpaces` 展开行首结构缩进中的 Tab；
 * - 若 0–3 列缩进后紧跟列表标记且标记后存在 Tab，按真实 `markerEndCol` 展开至多 5 列（1 列分隔 + 4 列代码缩进），
 *   使内置 `list` 在含空格再 Tab（如 `> \t-\t\tfoo`）场景下也能得到精确列数。
 */
function expandBlockquoteLineForLexer(
  rawRest: string,
  virtualSpaces: number,
  colOffset: number,
): string {
  const virtualPrefix = virtualSpaces > 0 ? " ".repeat(virtualSpaces) : "";
  const colAfterVirtual = colOffset + virtualSpaces;

  const wsMatch = LEADING_WS_RE.exec(rawRest);
  const ws = wsMatch ? wsMatch[0] : "";
  const { expanded: expandedWs, endCol: colAfterWs } = expandWsFromColumn(ws, colAfterVirtual);
  const tail = rawRest.slice(ws.length);

  const listMatch = LIST_MARKER_AFTER_INDENT_RE.exec(tail);
  if (listMatch && listMatch[2]!.includes("\t")) {
    const marker = listMatch[1]!;
    const postWs = listMatch[2]!;
    const afterMarker = listMatch[3]!;
    const markerEndCol = colAfterWs + marker.length;
    const { expanded: expandedPostWs } = expandWsFromColumn(postWs, markerEndCol, 5);
    return virtualPrefix + expandedWs + marker + expandedPostWs + afterMarker;
  }

  return virtualPrefix + expandedWs + tail;
}

function stripBlockquoteLinesWithContext(
  input: string,
  parentOffsets: readonly number[] | null,
  lineStartBase = 0,
): BlockquoteLineContext {
  const inputLines = input.split("\n");
  const rawLines: string[] = [];
  const expandedLines: string[] = [];
  const lineOffsets: number[] = [];

  for (let i = 0; i < inputLines.length; i += 1) {
    const startCol = parentOffsets?.[lineStartBase + i] ?? 0;
    const stripped = stripBlockquoteMarkerLine(inputLines[i]!, startCol);
    rawLines.push(stripped.rawLine);
    expandedLines.push(
      expandBlockquoteLineForLexer(stripped.rawRest, stripped.virtualSpaces, stripped.colOffset),
    );
    lineOffsets.push(stripped.colOffset);
  }

  const text = expandedLines.join("\n");
  return {
    text,
    rawLines,
    lineOffsets,
    lineStarts: computeLineStarts(text),
  };
}

/**
 * 仅清理自然语言 `text` token 中的行首虚拟/续行前导缩进，
 * 绝不修改 `codespan`、`br`、`html`、`escape` 等非自然语言文本节点。
 */
function stripProseVirtualIndentInTokens(tokens: Token[], state: InlineWalkState): void {
  for (const token of tokens) {
    if (token.type === "text") {
      const textToken = token as Token & { text: string };
      let nextText = textToken.text;
      if (state.atLineStart) {
        nextText = nextText.replace(LEADING_WS_RE, "");
      }
      if (nextText.includes("\n")) {
        nextText = nextText.replace(/\n[ \t]+/g, "\n");
      }
      textToken.text = nextText;
      if (nextText.endsWith("\n")) {
        state.atLineStart = true;
      } else if (nextText.length > 0) {
        state.atLineStart = false;
      }
      continue;
    }

    if (token.type === "br") {
      state.atLineStart = true;
      continue;
    }

    if (token.type === "codespan" || token.type === "escape" || token.type === "html") {
      state.atLineStart = false;
      continue;
    }

    if ("tokens" in token && Array.isArray(token.tokens) && token.tokens.length > 0) {
      // 进入强调/链接等内联容器时起始符号本身已占列，仅在内部遇到 br 或换行时清理后续前导空白
      const innerState: InlineWalkState = { atLineStart: false };
      stripProseVirtualIndentInTokens(token.tokens, innerState);
      state.atLineStart = false;
      continue;
    }

    state.atLineStart = false;
  }
}

function ensureTabInlineWrapper(lexer: Lexer): void {
  if (tabWrappedLexers.has(lexer)) return;
  tabWrappedLexers.add(lexer);

  const prevInlineTokens = lexer.inlineTokens;
  let activeTopPassDepth = 0;

  lexer.inlineTokens = function wrappedTabInlineTokens(src: string, tokens: Token[] = []): Token[] {
    const isTopTarget = activeTopPassDepth === 0 && markedTabInlineTokens.has(tokens);
    if (isTopTarget) {
      activeTopPassDepth += 1;
    }
    try {
      const out = prevInlineTokens.call(this, src, tokens);
      if (isTopTarget) {
        stripProseVirtualIndentInTokens(out, { atLineStart: true });
      }
      return out;
    } finally {
      if (isTopTarget) {
        activeTopPassDepth -= 1;
      }
    }
  };
}

function countConsumedLines(raw: string): number {
  const lines = raw.split("\n");
  return raw.endsWith("\n") ? lines.length - 1 : lines.length;
}

function registerTabBlockquoteInline<T extends { raw: string; text: string; tokens?: Token[] }>(
  tokenizer: Tokenizer,
  src: string,
  delegate: (input: string) => T | undefined,
  trailingNonContentLines = 0,
): T | undefined {
  const token = delegate(src);
  if (!token) return undefined;

  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) {
    return token;
  }

  ensureTabInlineWrapper(tokenizer.lexer);
  if (token.tokens) {
    markedTabInlineTokens.add(token.tokens);
  }

  const slice = resolveContextSliceForSrc(tokenizer, src);
  if (!slice) {
    return token;
  }

  const totalLines = countConsumedLines(token.raw);
  const contentLineCount = Math.max(0, totalLines - trailingNonContentLines);
  const rawInlineText = slice.ctx.rawLines
    .slice(slice.startLine, slice.startLine + contentLineCount)
    .join("\n");

  const queued = tokenizer.lexer.inlineQueue.at(-1);
  if (queued && queued.tokens === token.tokens) {
    queued.src = rawInlineText;
  }

  return token;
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
      onBlockStart(this);
      const slice = resolveContextSliceForSrc(this, src);
      if (!slice) {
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

      const { ctx, startLine } = slice;
      const expandedLines = src.split("\n");
      const firstRaw = ctx.rawLines[startLine] ?? "";
      if (countIndentColumns(firstRaw, ctx.lineOffsets[startLine] ?? 0) < 4) {
        return undefined;
      }

      let lastContentLineIdx = -1;
      let endIdx = 0;
      for (let i = 0; i < expandedLines.length; i += 1) {
        const rawLine = ctx.rawLines[startLine + i] ?? expandedLines[i] ?? "";
        const colOffset = ctx.lineOffsets[startLine + i] ?? 0;
        if (BLANK_LINE_RE.test(rawLine)) {
          endIdx = i + 1;
          continue;
        }
        if (countIndentColumns(rawLine, colOffset) >= 4) {
          lastContentLineIdx = i;
          endIdx = i + 1;
        } else {
          break;
        }
      }

      if (lastContentLineIdx === -1) {
        return undefined;
      }

      let raw =
        endIdx < expandedLines.length ? expandedLines.slice(0, endIdx).join("\n") + "\n" : src;
      raw = rtrimIndentedCodeRaw(raw);

      const consumedLines = raw.split("\n");
      const text = consumedLines
        .map((_, idx) => {
          const rawLine = ctx.rawLines[startLine + idx] ?? "";
          const colOffset = ctx.lineOffsets[startLine + idx] ?? 0;
          return stripColumnsUpTo(rawLine, 4, colOffset);
        })
        .join("\n");

      return {
        type: "code",
        raw,
        codeBlockStyle: "indented",
        text,
      };
    },

    fences(src: string) {
      onBlockStart(this);
      const slice = resolveContextSliceForSrc(this, src);
      if (!slice) {
        return false;
      }

      const { ctx, startLine } = slice;
      const srcLines = src.split("\n");
      const openLine = srcLines[0] ?? "";
      const openMatch = FENCE_OPEN_RE.exec(openLine);
      if (!openMatch) {
        return false;
      }

      const fenceIndent = openMatch[1]!.length;
      const fenceMarker = openMatch[2]!;
      const fenceChar = fenceMarker[0]!;
      const fenceLen = fenceMarker.length;
      const infoRaw = openMatch[3] ?? "";
      if (fenceChar === "`" && infoRaw.includes("`")) {
        return false;
      }

      const closePattern = fenceChar === "`" ? BACKTICK_CLOSE_RE : TILDE_CLOSE_RE;
      let closeRelIdx = -1;
      for (let relIdx = 1; relIdx < srcLines.length; relIdx += 1) {
        const rawLine = ctx.rawLines[startLine + relIdx] ?? srcLines[relIdx] ?? "";
        const colOffset = ctx.lineOffsets[startLine + relIdx] ?? 0;
        const indentCols = countIndentColumns(rawLine, colOffset);
        if (indentCols > 3) {
          continue;
        }
        const afterWs = rawLine.replace(LEADING_WS_RE, "");
        if (afterWs[0] === fenceChar && afterWs.length >= fenceLen && closePattern.test(afterWs)) {
          closeRelIdx = relIdx;
          break;
        }
      }

      const raw = closeRelIdx !== -1 ? srcLines.slice(0, closeRelIdx + 1).join("\n") : src;
      const bodyEndRelIdx = closeRelIdx !== -1 ? closeRelIdx : srcLines.length;
      const text = ctx.rawLines
        .slice(startLine + 1, startLine + bodyEndRelIdx)
        .map((line, offset) =>
          stripColumnsUpTo(line, fenceIndent, ctx.lineOffsets[startLine + 1 + offset] ?? 0),
        )
        .join("\n");

      const lang = infoRaw
        ? infoRaw.trim().replace(this.rules.inline.anyPunctuation, "$1")
        : infoRaw;

      return {
        type: "code",
        raw,
        lang,
        text,
      };
    },

    heading() {
      onBlockStart(this);
      return false;
    },

    list() {
      onBlockStart(this);
      return false;
    },

    blockquote(src: string) {
      onBlockStart(this);
      const parentSlice = resolveContextSliceForSrc(this, src);
      const parentOffsets = parentSlice
        ? parentSlice.ctx.lineOffsets.slice(parentSlice.startLine)
        : null;

      const match = this.rules.block.blockquote.exec(src);
      if (!match) {
        return false;
      }

      const hasParentShift = parentOffsets !== null && parentOffsets.some((col) => col % 4 !== 0);
      if (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0])) {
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
          const ctx = stripBlockquoteLinesWithContext(input, parentOffsets, lineStartBase);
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
        return defaultBlockquote.call(this, src);
      } finally {
        this.rules.other = originalOther;
        stack.length = stackBaseLength;
      }
    },

    paragraph(src: string) {
      onBlockStart(this);
      return registerTabBlockquoteInline(this, src, (input) => defaultParagraph.call(this, input));
    },

    text(src: string) {
      onBlockStart(this);
      return registerTabBlockquoteInline(this, src, (input) => defaultText.call(this, input));
    },

    lheading(src: string) {
      onBlockStart(this);
      return registerTabBlockquoteInline(
        this,
        src,
        (input) => defaultLheading.call(this, input),
        1,
      );
    },
  };
}
