import { Tokenizer, type Lexer, type MarkedExtension, type Token, type Tokens } from "marked";

/**
 * CommonMark 0.31.2 §2.2 Tab 缩进与引文制表位统一适配器。
 *
 * 1. 缩进代码块（`code`）：按 4 列制表位消耗前导缩进，修复 `  \t` 等仅剥离 2 空格的问题（CM `#2`）；
 * 2. 引文块（`blockquote`）：区分 `rawRestLines`（剥离 ` {0,3}>` 与可选 1 列后的真实源文本）、
 *    `rawLines`（保留跨边界 `virtualSpaces` 供列计算与行内 `codespan` 使用）和列对齐块输入；
 *    lexer 完成后仅恢复对外 `blockquote.text` 与 `paragraph`/`text`/`lheading` 的 `.raw`/`.text`，
 *    不篡改 `blockTokens` 消费中的长度，也不重建 `list`/`code`/`inline` token 树；
 * 3. 围栏代码块（`fences`）：闭合围栏仅统计连续同种围栏符长度（不计尾随空白），未闭合保留末行正文；
 * 4. 行内文本：沿用共享 `inlineQueue` 与 `rawLines`，仅清理自然语言 `text` token 的行首/续行空白，
 *    完整保留跨行 `codespan` 中的真实空格与 Tab。
 */

interface BlockquoteLineContext {
  readonly text: string;
  readonly rawLines: readonly string[];
  readonly rawRestLines: readonly string[];
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

interface InlineWalkState {
  atLineStart: boolean;
}

interface BlockquoteInlineCleanupMeta {
  readonly blockToken: { raw: string; text: string };
  readonly expandedText: string;
  readonly rawRestText: string;
  readonly isLheading: boolean;
  readonly underlineRestLine?: string;
}

const defaultCode = Tokenizer.prototype.code;
const defaultBlockquote = Tokenizer.prototype.blockquote;
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;
const defaultLheading = Tokenizer.prototype.lheading;

const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();
const pendingBlockquoteTextRestores = new WeakMap<
  Tokenizer,
  Array<{
    readonly token: Tokens.Blockquote;
    readonly ownContexts: readonly BlockquoteLineContext[];
  }>
>();
const tabInlineCleanupMeta = new WeakMap<Token[], BlockquoteInlineCleanupMeta>();
const tabWrappedLexers = new WeakSet<Lexer>();
const baseRulesOther = new WeakMap<Tokenizer, Tokenizer["rules"]["other"]>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const BLANK_LINE_RE = /^[ \t]*$/;
const LEADING_WS_RE = /^[ \t]+/;
const LIST_MARKER_AFTER_INDENT_RE = /^([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/;
const QUOTE_LIST_CANDIDATE_RE = /^[ \t]*(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;
const BACKTICK_CLOSE_RE = /^(`+)[ \t]*$/;
const TILDE_CLOSE_RE = /^(~+)[ \t]*$/;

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
 * - `rawRest`：严格剥离 quote 标记与可选 1 列后的原始作者文本；
 * - `rawLine`：补上跨 Tab 产生的 `virtualSpaces`，供列计算和跨行 `codespan` 使用。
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
  const rawRestLines: string[] = [];
  const expandedLines: string[] = [];
  const lineOffsets: number[] = [];

  for (let i = 0; i < inputLines.length; i += 1) {
    const startCol = parentOffsets?.[lineStartBase + i] ?? 0;
    const stripped = stripBlockquoteMarkerLine(inputLines[i]!, startCol);
    rawLines.push(stripped.rawLine);
    rawRestLines.push(stripped.rawRest);
    expandedLines.push(
      expandBlockquoteLineForLexer(stripped.rawRest, stripped.virtualSpaces, stripped.colOffset),
    );
    lineOffsets.push(stripped.colOffset);
  }

  const text = expandedLines.join("\n");
  return {
    text,
    rawLines,
    rawRestLines,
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
    const meta = activeTopPassDepth === 0 ? tabInlineCleanupMeta.get(tokens) : undefined;
    if (meta) {
      activeTopPassDepth += 1;
    }
    try {
      const out = prevInlineTokens.call(this, src, tokens);
      if (meta) {
        stripProseVirtualIndentInTokens(out, { atLineStart: true });
        if (meta.isLheading) {
          meta.blockToken.text = meta.rawRestText.trim();
          const full = meta.underlineRestLine
            ? `${meta.rawRestText}\n${meta.underlineRestLine}`
            : meta.rawRestText;
          meta.blockToken.raw = meta.blockToken.raw.endsWith("\n") ? full + "\n" : full;
        } else {
          // 在 blockTokens 完全结束后恢复对外 `.text`/`.raw`，避免影响 tokenization 消费长度
          meta.blockToken.text = meta.rawRestText;
          meta.blockToken.raw = meta.blockToken.raw.endsWith("\n")
            ? meta.rawRestText + "\n"
            : meta.rawRestText;
        }
      }
      return out;
    } finally {
      if (meta) {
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

  const slice = resolveContextSliceForSrc(tokenizer, src);
  if (!slice) {
    if (token.tokens) {
      tabInlineCleanupMeta.set(token.tokens, {
        blockToken: token,
        expandedText: token.text,
        rawRestText: token.text,
        isLheading: false,
      });
    }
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

  if (token.tokens) {
    const rawRestText = slice.ctx.rawRestLines
      .slice(slice.startLine, slice.startLine + contentLineCount)
      .join("\n");
    const underlineRestLine =
      trailingNonContentLines > 0
        ? (slice.ctx.rawRestLines[slice.startLine + contentLineCount] ?? "")
        : undefined;
    tabInlineCleanupMeta.set(token.tokens, {
      blockToken: token,
      expandedText: token.text,
      rawRestText,
      isLheading: trailingNonContentLines > 0,
      underlineRestLine,
    });
  }

  return token;
}

function findLineBoundedOffset(haystack: string, needle: string, fromIndex: number): number {
  let pos = fromIndex;
  while (pos <= haystack.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) return -1;
    const end = idx + needle.length;
    const atStart = idx === 0 || haystack.charCodeAt(idx - 1) === 10;
    const atEnd = end === haystack.length || haystack.charCodeAt(end) === 10;
    if (atStart && atEnd) {
      return idx;
    }
    pos = idx + 1;
  }
  return -1;
}

function flushPendingBlockquoteTextRestores(tokenizer: Tokenizer): void {
  const queue = pendingBlockquoteTextRestores.get(tokenizer);
  if (!queue || queue.length === 0) return;

  while (queue.length > 0) {
    const { token, ownContexts } = queue.pop()!;
    if (ownContexts.length === 0) continue;

    const mergedExpandedText = ownContexts.map((ctx) => ctx.text).join("\n");
    const mergedRawLines = ownContexts.flatMap((ctx) => ctx.rawLines);
    const mergedRawRestLines = ownContexts.flatMap((ctx) => ctx.rawRestLines);
    const mergedLineStarts = computeLineStarts(mergedExpandedText);

    token.text = mergedRawRestLines.join("\n");

    if (!token.tokens) continue;
    let cursor = 0;
    for (const child of token.tokens) {
      if (child.type === "space") {
        continue;
      }
      if (child.type !== "paragraph" && child.type !== "lheading") {
        const rawIdx = mergedExpandedText.indexOf(child.raw, cursor);
        if (rawIdx !== -1) {
          cursor = rawIdx + child.raw.length;
        }
        continue;
      }

      const childWithText = child as { raw: string; text: string; tokens?: Token[] };
      const existingMeta = childWithText.tokens
        ? tabInlineCleanupMeta.get(childWithText.tokens)
        : undefined;
      if (existingMeta && childWithText.text === existingMeta.expandedText) {
        const idx = findLineBoundedOffset(mergedExpandedText, childWithText.text, cursor);
        if (idx !== -1) {
          cursor = idx + childWithText.text.length;
        }
        continue;
      }

      // 仅当 Marked 追加懒续行导致段落文本增长时，才在整行边界重新映射完整跨度
      const idx = findLineBoundedOffset(mergedExpandedText, childWithText.text, cursor);
      if (idx === -1 || !childWithText.tokens) {
        continue;
      }
      cursor = idx + childWithText.text.length;
      const startLine = findLineIndexAtOffset(mergedLineStarts, idx);
      const isLheading = child.type === "lheading";
      const lineCount = childWithText.text.split("\n").length;

      const rawInlineText = mergedRawLines.slice(startLine, startLine + lineCount).join("\n");
      for (let q = tokenizer.lexer.inlineQueue.length - 1; q >= 0; q -= 1) {
        const queued = tokenizer.lexer.inlineQueue[q]!;
        if (queued.tokens === childWithText.tokens) {
          queued.src = rawInlineText;
          break;
        }
      }

      const rawRestText = mergedRawRestLines.slice(startLine, startLine + lineCount).join("\n");
      const underlineRestLine = isLheading
        ? (mergedRawRestLines[startLine + lineCount] ?? "")
        : undefined;
      tabInlineCleanupMeta.set(childWithText.tokens, {
        blockToken: childWithText,
        expandedText: childWithText.text,
        rawRestText,
        isLheading,
        underlineRestLine,
      });
    }
  }
}

/** 剥离单行连续 ` {0,3}>` 前缀，返回嵌套层数及剥离后的首行内容与起始列。 */
function inspectLeadingQuoteLine(
  line: string,
  startCol = 0,
): { readonly depth: number; readonly content: string; readonly contentCol: number } {
  let content = line;
  let contentCol = startCol;
  let depth = 0;
  while (BLOCKQUOTE_LEADING_MARKER_RE.test(content)) {
    depth += 1;
    const stripped = stripBlockquoteMarkerLine(content, contentCol);
    content = stripped.rawLine;
    contentCol = stripped.colOffset;
  }
  return { depth, content, contentCol };
}

/**
 * 仅在嵌套引文层级回落（`depth < prevDepth`）、嵌套引文遇无 `>` 懒续行（`prevDepth > 1`）
 * 或非缩进代码的列表候选后遇无 `>` 懒续行时交回 Marked 基线，避免撤销单层代码/标题/段落的 Tab 修复。
 */
function hasLazyOrQuoteDepthDrop(
  rawMatch: string,
  parentOffsets: readonly number[] | null,
): boolean {
  const lines = rawMatch.replace(/\n+$/, "").split("\n");
  let prevDepth = 0;
  let hasListCandidate = false;
  for (let i = 0; i < lines.length; i += 1) {
    const { depth, content, contentCol } = inspectLeadingQuoteLine(
      lines[i] ?? "",
      parentOffsets?.[i] ?? 0,
    );
    if (depth === 0) {
      if (prevDepth > 1 || hasListCandidate) return true;
      continue;
    }
    if (depth < prevDepth) return true;
    prevDepth = depth;
    const indentCols = countIndentColumns(content, contentCol) - contentCol;
    if (indentCols < 4 && QUOTE_LIST_CANDIDATE_RE.test(content)) {
      hasListCandidate = true;
    }
  }
  return false;
}

/** 嵌套在外层 Tab quote 内做早退时，临时恢复基准 `rules.other`，防止外层替换器误用于内层。 */
function fallbackDefaultBlockquote(
  tokenizer: Tokenizer,
  src: string,
  baseOther: Tokenizer["rules"]["other"],
): Tokens.Blockquote | false | undefined {
  if (tokenizer.rules.other === baseOther) return false;
  const savedOther = tokenizer.rules.other;
  tokenizer.rules.other = baseOther;
  try {
    return defaultBlockquote.call(tokenizer, src);
  } finally {
    tokenizer.rules.other = savedOther;
  }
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
        const closeMatch = closePattern.exec(afterWs);
        // 闭合围栏长度仅统计连续同种围栏符，绝不计入尾随空白
        if (closeMatch && closeMatch[1]!.length >= fenceLen) {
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
      let baseOther = baseRulesOther.get(this);
      if (!baseOther) {
        baseOther = this.rules.other;
        baseRulesOther.set(this, baseOther);
      }
      const parentSlice = resolveContextSliceForSrc(this, src);
      const parentOffsets = parentSlice
        ? parentSlice.ctx.lineOffsets.slice(parentSlice.startLine)
        : null;

      const match = this.rules.block.blockquote.exec(src);
      if (!match) return false;

      const hasParentShift = parentOffsets !== null && parentOffsets.some((col) => col % 4 !== 0);
      if (
        (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0])) ||
        hasLazyOrQuoteDepthDrop(match[0], parentOffsets)
      ) {
        return fallbackDefaultBlockquote(this, src, baseOther);
      }

      const stack = getContextStack(this);
      const stackBaseLength = stack.length;
      const ownContexts: BlockquoteLineContext[] = [];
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
          ownContexts.push(ctx);
          return ctx.text;
        },
      };

      this.rules.other = {
        ...originalOther,
        blockquoteSetextReplace2: tabAwareReplacer as unknown as RegExp,
      };

      try {
        const token = defaultBlockquote.call(this, src);
        if (token && ownContexts.length > 0) {
          let pending = pendingBlockquoteTextRestores.get(this);
          if (!pending) {
            pending = [];
            pendingBlockquoteTextRestores.set(this, pending);
          }
          pending.push({ token, ownContexts });
        }
        if (stackBaseLength === 0) {
          flushPendingBlockquoteTextRestores(this);
        }
        return token;
      } finally {
        if (stackBaseLength === 0) {
          pendingBlockquoteTextRestores.delete(this);
        }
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
