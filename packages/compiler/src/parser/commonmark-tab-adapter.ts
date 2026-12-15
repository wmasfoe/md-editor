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
  readonly baseLine: number;
  readonly text: string;
  readonly rawLines: readonly string[];
  readonly rawRestLines: readonly string[];
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

interface MappedBlockquoteLine {
  readonly sourceLine: string;
  readonly rawRest: string;
  readonly rawLine: string;
  readonly expanded: string;
  readonly colOffset: number;
  readonly hadMarker: boolean;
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
const defaultList = Tokenizer.prototype.list;
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;
const defaultLheading = Tokenizer.prototype.lheading;

const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();
const listStackFloors = new WeakMap<Tokenizer, number[]>();
const tokenStartLines = new WeakMap<Token, number>();
const pendingNestedBlockquoteRawRestores = new WeakMap<
  Tokenizer,
  Array<{ readonly token: Tokens.Blockquote; readonly publicRaw: string }>
>();
const tabInlineCleanupMeta = new WeakMap<Token[], BlockquoteInlineCleanupMeta>();
const tabWrappedLexers = new WeakSet<Lexer>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const BLANK_LINE_RE = /^[ \t]*$/;
const LEADING_WS_RE = /^[ \t]+/;
const LIST_MARKER_AFTER_INDENT_RE = /^([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;
const BACKTICK_CLOSE_RE = /^(`+)[ \t]*$/;
const TILDE_CLOSE_RE = /^(~+)[ \t]*$/;

/**
 * 计算行首空白相对 `startCol` 的缩进列数（返回值已是相对列差，不可再减 `startCol`）。
 */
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
  const floor = listStackFloors.get(tokenizer)?.at(-1) ?? 0;

  for (let idx = stack.length - 1; idx >= floor; idx -= 1) {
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

function buildBlockquoteSourceMap(
  rawLinesAll: readonly string[],
  parentSlice: { readonly ctx: BlockquoteLineContext; readonly startLine: number } | null,
): MappedBlockquoteLine[] {
  const mapped: MappedBlockquoteLine[] = [];
  for (let i = 0; i < rawLinesAll.length; i += 1) {
    const inputLine = rawLinesAll[i]!;
    const startCol = parentSlice
      ? (parentSlice.ctx.lineOffsets[parentSlice.startLine + i] ?? 0)
      : 0;
    const trueSourceLine = parentSlice
      ? (parentSlice.ctx.rawRestLines[parentSlice.startLine + i] ?? inputLine)
      : inputLine;
    const hadMarker = BLOCKQUOTE_LEADING_MARKER_RE.test(inputLine);
    if (!hadMarker) {
      mapped.push({
        sourceLine: trueSourceLine,
        rawRest: trueSourceLine,
        rawLine: inputLine,
        expanded: inputLine,
        colOffset: startCol,
        hadMarker: false,
      });
      continue;
    }
    const stripped = stripBlockquoteMarkerLine(inputLine, startCol);
    mapped.push({
      sourceLine: trueSourceLine,
      rawRest: stripped.rawRest,
      rawLine: stripped.rawLine,
      expanded: expandBlockquoteLineForLexer(
        stripped.rawRest,
        stripped.virtualSpaces,
        stripped.colOffset,
      ),
      colOffset: stripped.colOffset,
      hadMarker: true,
    });
  }
  return mapped;
}

function buildContextFromMappedLines(
  lines: readonly MappedBlockquoteLine[],
  baseLine: number,
  overrideExpanded?: readonly string[],
): BlockquoteLineContext {
  const expanded = overrideExpanded ?? lines.map((line) => line.expanded);
  const text = expanded.join("\n");
  return {
    baseLine,
    text,
    rawLines: lines.map((line) => line.rawLine),
    rawRestLines: lines.map((line) => line.rawRest),
    lineOffsets: lines.map((line) => line.colOffset),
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

function registerTabBlockquoteInline<
  T extends { type: string; raw: string; text: string; tokens?: Token[] },
>(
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
  tokenStartLines.set(token as Token, slice.ctx.baseLine + slice.startLine);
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

/**
 * 当 `blockTokens` 将无 `>` 懒续行合并入前一个 `paragraph` / `text` 时，
 * 按其记录的精确起始行同步更新 `inlineQueue` 与对外 `.raw`/`.text` 映射，避免按文本猜测冲突。
 */
function syncMergedLazyBlockToken(
  tokenizer: Tokenizer,
  prevToken: Token | undefined,
  prevText: string | undefined,
  mappedLines: readonly MappedBlockquoteLine[],
): void {
  if (
    !prevToken ||
    prevText === undefined ||
    (prevToken.type !== "paragraph" && prevToken.type !== "text")
  ) {
    return;
  }
  const tokenWithText = prevToken as { raw: string; text: string; tokens?: Token[] };
  if (tokenWithText.text === prevText || !tokenWithText.tokens) {
    return;
  }
  const startLine = tokenStartLines.get(prevToken);
  if (startLine === undefined) {
    return;
  }
  const lineCount = countConsumedLines(tokenWithText.text);
  const rawInlineText = mappedLines
    .slice(startLine, startLine + lineCount)
    .map((line) => line.rawLine)
    .join("\n");

  for (let q = tokenizer.lexer.inlineQueue.length - 1; q >= 0; q -= 1) {
    const queued = tokenizer.lexer.inlineQueue[q]!;
    if (queued.tokens === tokenWithText.tokens) {
      queued.src = rawInlineText;
      break;
    }
  }

  tabInlineCleanupMeta.set(tokenWithText.tokens, {
    blockToken: tokenWithText,
    expandedText: tokenWithText.text,
    rawRestText: mappedLines
      .slice(startLine, startLine + lineCount)
      .map((line) => line.rawRest)
      .join("\n"),
    isLheading: false,
  });
}

function flushPendingNestedBlockquoteRawRestores(tokenizer: Tokenizer): void {
  const queue = pendingNestedBlockquoteRawRestores.get(tokenizer);
  if (!queue || queue.length === 0) return;
  while (queue.length > 0) {
    const item = queue.pop()!;
    item.token.raw = item.publicRaw;
  }
  pendingNestedBlockquoteRawRestores.delete(tokenizer);
}

/**
 * 仅对含 Tab 或继承非零列偏移的引文运行的按行源码映射协调器：
 * 保持普通引文走 Marked 原路径，对显式标记与懒续行分支复用现有 `blockTokens`/`list`/`blockquote`，
 * 并确保消耗判断长度与公开 `raw`/`text` 严格分离。
 */
function tokenizeTabBlockquote(
  tokenizer: Tokenizer,
  rawLinesAll: readonly string[],
  parentSlice: { readonly ctx: BlockquoteLineContext; readonly startLine: number } | null,
): Tokens.Blockquote {
  const stack = getContextStack(tokenizer);
  const stackBaseLength = stack.length;
  const mappedLines = buildBlockquoteSourceMap(rawLinesAll, parentSlice);
  const totalLines = mappedLines.length;
  const tokens: Token[] = [];
  let pos = 0;
  let consumedEnd = 0;

  try {
    while (pos < totalLines) {
      const chunkStart = pos;
      let sawMarker = false;
      let end = pos;
      while (end < totalLines) {
        if (mappedLines[end]!.hadMarker) {
          sawMarker = true;
          end += 1;
        } else if (!sawMarker) {
          end += 1;
        } else {
          break;
        }
      }
      pos = end;
      consumedEnd = end;

      const chunkSlice = mappedLines.slice(chunkStart, end);
      const chunkExpanded = chunkSlice.map((line, relIdx) => {
        // 对非 `>` 懒续行保留 Marked `blockquoteSetextReplace`（避免惰性 `---` 误成 Setext 标题）
        if (relIdx > 0 && !line.hadMarker) {
          return line.expanded.replace(/^ {0,3}((?:=+|-+) *)$/, "    $1");
        }
        return line.expanded;
      });
      const chunkCtx = buildContextFromMappedLines(chunkSlice, chunkStart, chunkExpanded);
      stack.push(chunkCtx);

      const prevTail = tokens.at(-1);
      const prevTailText =
        prevTail && (prevTail.type === "paragraph" || prevTail.type === "text")
          ? prevTail.text
          : undefined;
      const topState = tokenizer.lexer.state.top;
      tokenizer.lexer.state.top = true;
      try {
        tokenizer.lexer.blockTokens(chunkCtx.text, tokens, true);
      } finally {
        tokenizer.lexer.state.top = topState;
        stack.pop();
      }
      syncMergedLazyBlockToken(tokenizer, prevTail, prevTailText, mappedLines);

      if (pos >= totalLines) {
        break;
      }

      const lastToken = tokens.at(-1);
      if (lastToken?.type === "code") {
        break;
      }

      if (lastToken?.type === "blockquote") {
        const bqStartLine = tokenStartLines.get(lastToken) ?? chunkStart;
        const tailCtx = buildContextFromMappedLines(mappedLines.slice(bqStartLine), bqStartLine);
        stack.push(tailCtx);
        let nextBq: Tokens.Blockquote | undefined;
        try {
          nextBq = tokenizer.blockquote(tailCtx.text) as Tokens.Blockquote | undefined;
        } finally {
          stack.pop();
        }
        if (nextBq) {
          const nextEnd = bqStartLine + countConsumedLines(nextBq.raw);
          if (nextEnd > pos) {
            tokens[tokens.length - 1] = nextBq;
            pos = nextEnd;
            consumedEnd = nextEnd;
          }
        }
        break;
      }

      if (lastToken?.type === "list") {
        const listStartLine = tokenStartLines.get(lastToken) ?? chunkStart;
        const tailCtx = buildContextFromMappedLines(
          mappedLines.slice(listStartLine),
          listStartLine,
        );
        stack.push(tailCtx);
        let nextList: Tokens.List | undefined;
        try {
          nextList = tokenizer.list(tailCtx.text) as Tokens.List | undefined;
        } finally {
          stack.pop();
        }
        if (nextList) {
          const nextEnd = listStartLine + countConsumedLines(nextList.raw);
          if (nextEnd > pos) {
            tokens[tokens.length - 1] = nextList;
            pos = nextEnd;
            consumedEnd = nextEnd;
          }
        }
        continue;
      }
    }

    // `blockTokens` 消费结束后，把直接子 `list` 的对外 `.raw` 恢复为去除 quote 虚拟空格的源行切片
    for (const child of tokens) {
      if (child.type !== "list") continue;
      const listStartLine = tokenStartLines.get(child);
      if (listStartLine === undefined) continue;
      const listLines = countConsumedLines(child.raw);
      const restored = mappedLines
        .slice(listStartLine, listStartLine + listLines)
        .map((line) => line.rawRest)
        .join("\n");
      child.raw = child.raw.endsWith("\n") ? `${restored}\n` : restored;
    }

    const publicRaw = mappedLines
      .slice(0, consumedEnd)
      .map((line) => line.sourceLine)
      .join("\n");
    const internalRaw = rawLinesAll.slice(0, consumedEnd).join("\n");
    const text = mappedLines
      .slice(0, consumedEnd)
      .map((line) => line.rawRest)
      .join("\n");

    const result: Tokens.Blockquote = {
      type: "blockquote",
      raw: parentSlice ? internalRaw : publicRaw,
      tokens,
      text,
    };

    if (parentSlice) {
      let pending = pendingNestedBlockquoteRawRestores.get(tokenizer);
      if (!pending) {
        pending = [];
        pendingNestedBlockquoteRawRestores.set(tokenizer, pending);
      }
      pending.push({ token: result, publicRaw });
    } else if (stackBaseLength === 0) {
      flushPendingNestedBlockquoteRawRestores(tokenizer);
    }

    return result;
  } finally {
    if (stackBaseLength === 0) {
      pendingNestedBlockquoteRawRestores.delete(tokenizer);
    }
    stack.length = stackBaseLength;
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

      // 仅按 `raw` 实际消费的行数读取 `ctx.rawLines`，防止末尾 `\n` 拆出的空哨兵误读下一块首行
      const lineCount = countConsumedLines(raw);
      const bodyLines: string[] = [];
      for (let idx = 0; idx < lineCount; idx += 1) {
        const rawLine = ctx.rawLines[startLine + idx] ?? "";
        const colOffset = ctx.lineOffsets[startLine + idx] ?? 0;
        bodyLines.push(stripColumnsUpTo(rawLine, 4, colOffset));
      }
      const text = raw.endsWith("\n") ? `${bodyLines.join("\n")}\n` : bodyLines.join("\n");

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

    list(src: string) {
      onBlockStart(this);
      const stack = blockquoteContextStacks.get(this);
      if (!stack || stack.length === 0) {
        return false;
      }
      const slice = resolveContextSliceForSrc(this, src);
      let floors = listStackFloors.get(this);
      if (!floors) {
        floors = [];
        listStackFloors.set(this, floors);
      }
      // 隔离 list_item 内部解析，防止 item.text 与外层 quote 上下文尾缀巧合匹配
      floors.push(stack.length);
      try {
        const token = defaultList.call(this, src);
        if (token && slice) {
          tokenStartLines.set(token as Token, slice.ctx.baseLine + slice.startLine);
        }
        return token;
      } finally {
        floors.pop();
      }
    },

    blockquote(src: string) {
      onBlockStart(this);
      const parentSlice = resolveContextSliceForSrc(this, src);
      const parentOffsets = parentSlice
        ? parentSlice.ctx.lineOffsets.slice(parentSlice.startLine)
        : null;

      const match = this.rules.block.blockquote.exec(src);
      if (!match) return false;

      const hasParentShift = parentOffsets !== null && parentOffsets.some((col) => col % 4 !== 0);
      if (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0])) {
        if (!parentSlice) {
          return false;
        }
        const token = defaultBlockquote.call(this, src);
        if (token) {
          tokenStartLines.set(token, parentSlice.ctx.baseLine + parentSlice.startLine);
        }
        return token;
      }

      const rawLinesAll = match[0].replace(/\n+$/, "").split("\n");
      const token = tokenizeTabBlockquote(this, rawLinesAll, parentSlice);
      if (parentSlice) {
        tokenStartLines.set(token, parentSlice.ctx.baseLine + parentSlice.startLine);
      }
      return token;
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
