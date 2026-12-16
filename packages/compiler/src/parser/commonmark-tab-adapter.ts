import { Tokenizer, type Lexer, type MarkedExtension, type Token, type Tokens } from "marked";
import {
  BACKTICK_CLOSE_RE,
  BLANK_LINE_RE,
  LEADING_WS_RE,
  TILDE_CLOSE_RE,
  blockquoteContextStacks,
  computeLineStarts,
  countConsumedLines,
  countIndentColumns,
  countLeadingWsLen,
  expectedBlockTokensSrc,
  expandWsFromColumn,
  getContextStack,
  listStackFloors,
  pendingTokenRawRestores,
  resolveContextSliceForSrc,
  restoreListTokenRaws,
  rtrimIndentedCodeRaw,
  stripColumnsUpTo,
  stripColumnsWithOffset,
  tokenInlineFirstLines,
  tokenStartLines,
  trustedBlockContexts,
  type BlockquoteLineContext,
  type ResolvedContextSlice,
} from "./commonmark-tab-context.ts";
import {
  alignInlineResumeInput,
  mapAlignedRawToSrc,
  mapRawToAuthorRest,
  queueDeferredLineRawRestore,
  queueDeferredTokenRawRestore,
  queuePendingTokenRawRestore,
  resolveSliceLine,
  restoreAuthorListItemRaws,
  runWithAlignedInlineResume,
} from "./commonmark-tab-inline-resume.ts";

/**
 * CommonMark 0.31.2 §2.2 Tab 缩进与引文制表位统一适配器。
 *
 * 1. 缩进代码块（`code`）：按 4 列制表位消耗前导缩进，修复 `  \t` 等仅剥离 2 空格的问题（CM `#2`）；
 * 2. 引文块（`blockquote`）：区分 `rawRestLines`（剥离 ` {0,3}>` 与可选 1 列后的真实源文本）、
 *    `rawLines`（保留跨边界 `virtualSpaces` 供列计算与行内 `codespan` 使用）和列对齐块输入；
 *    lexer 完成后仅恢复对外 `blockquote.text` 与 `paragraph`/`text`/`lheading` 的 `.raw`/`.text`，
 *    不篡改 `blockTokens` 消费中的长度，也不重建 `list`/`code`/`inline` token 树；
 *    其余块（`code`/`fences`/`heading`/`hr`/`table`/`html`/`def`/`list`）只在处于同线恢复点
 *    （`isInlineResume`）或其后的同一 ctx 后续块（`isAfterInlineResume`，解析输入仍带虚拟空格）时，
 *    才把公开 `.raw` 映回作者 `rawRest` 行视图，保证与普通 `> ` 引文基线逐字一致；
 * 3. 围栏代码块（`fences`）：闭合围栏仅统计连续同种围栏符长度（不计尾随空白），未闭合保留末行正文；
 * 4. 行内文本：沿用共享 `inlineQueue` 与 `rawLines`，仅清理自然语言 `text` token 的行首/续行空白，
 *    完整保留跨行 `codespan` 中的真实空格与 Tab。
 */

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
  readonly startsMidLine?: boolean;
  readonly skipTextRestore?: boolean;
}

const defaultCode = Tokenizer.prototype.code;
const defaultBlockquote = Tokenizer.prototype.blockquote;
const defaultList = Tokenizer.prototype.list;
const defaultHtml = Tokenizer.prototype.html;
const defaultTable = Tokenizer.prototype.table;
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;
const defaultLheading = Tokenizer.prototype.lheading;
const defaultHeading = Tokenizer.prototype.heading;
const defaultHr = Tokenizer.prototype.hr;
const defaultDef = Tokenizer.prototype.def;

const tabInlineCleanupMeta = new WeakMap<Token[], BlockquoteInlineCleanupMeta>();
const tabWrappedLexers = new WeakSet<Lexer>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const LIST_MARKER_AFTER_INDENT_RE = /^([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/;
const LIST_LINE_START_RE = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const HTML_LINE_START_RE = /^ {0,3}</;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})([^\n]*)$/;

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
  parentSlice: ResolvedContextSlice | null,
): MappedBlockquoteLine[] {
  const mapped: MappedBlockquoteLine[] = [];
  for (let i = 0; i < rawLinesAll.length; i += 1) {
    const inputLine = rawLinesAll[i]!;
    const sliceLine = parentSlice ? resolveSliceLine(parentSlice, i, inputLine) : null;
    const startCol = sliceLine ? sliceLine.colOffset : 0;
    const trueSourceLine = sliceLine ? sliceLine.rawRest : inputLine;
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
  firstLineInlineResumeIndentCols?: number,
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
    lineHadMarker: lines.map((line) => line.hadMarker),
    firstLineInlineResumeIndentCols,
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

function ensureTabLexerWrappers(lexer: Lexer): void {
  if (tabWrappedLexers.has(lexer)) return;
  tabWrappedLexers.add(lexer);

  const prevBlockTokens = lexer.blockTokens as (
    this: Lexer,
    src: string,
    tokens?: Token[],
    lastParagraphClipped?: boolean,
  ) => Token[];
  lexer.blockTokens = function wrappedTabBlockTokens(
    this: Lexer,
    src: string,
    tokens: Token[] = [],
    lastParagraphClipped?: boolean,
  ): Token[] {
    const tokenizer = this.options.tokenizer;
    const stack = tokenizer ? blockquoteContextStacks.get(tokenizer) : undefined;
    if (!tokenizer || !stack || stack.length === 0) {
      return prevBlockTokens.call(this, src, tokens, lastParagraphClipped);
    }
    const prevTrusted = trustedBlockContexts.get(tokenizer);
    if (expectedBlockTokensSrc.get(this) === src) {
      expectedBlockTokensSrc.delete(this);
      if (!this.options.pedantic) {
        trustedBlockContexts.set(tokenizer, stack[stack.length - 1]!);
      } else {
        trustedBlockContexts.delete(tokenizer);
      }
      try {
        return prevBlockTokens.call(this, src, tokens, lastParagraphClipped);
      } finally {
        if (prevTrusted) {
          trustedBlockContexts.set(tokenizer, prevTrusted);
        } else {
          trustedBlockContexts.delete(tokenizer);
        }
      }
    }
    let floors = listStackFloors.get(tokenizer);
    if (!floors) {
      floors = [];
      listStackFloors.set(tokenizer, floors);
    }
    // 隔离未显式注入的嵌套子块调用（如嵌套普通引文或自定义扩展），防止内部源码命中外层 Tab ctx
    floors.push(stack.length);
    trustedBlockContexts.delete(tokenizer);
    try {
      return prevBlockTokens.call(this, src, tokens, lastParagraphClipped);
    } finally {
      if (prevTrusted) {
        trustedBlockContexts.set(tokenizer, prevTrusted);
      }
      floors.pop();
    }
  } as Lexer["blockTokens"];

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
        stripProseVirtualIndentInTokens(out, { atLineStart: !meta.startsMidLine });
        if (!meta.skipTextRestore) {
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
      }
      return out;
    } finally {
      if (meta) {
        activeTopPassDepth -= 1;
      }
    }
  };
}

/**
 * 需要把公开 `raw` 映回作者 `rawRest` 行视图的块：
 * 同线恢复起点本身（`isInlineResume`），以及同一 ctx 内恢复点之后的全部后续块（`isAfterInlineResume`）。
 * 两类块的解析输入都带引文虚拟空格，只有可见文本（`text`/inline tokens）需要这份 expanded 视图。
 */
function needsAuthorRawRestore(slice: ResolvedContextSlice | null): slice is ResolvedContextSlice {
  return slice !== null && (slice.isInlineResume || slice.isAfterInlineResume);
}

/**
 * 恢复点之后的普通块（ATX 标题 / 分隔线等）默认 tokenizer 不做源码映射：
 * 先用默认实现产出 token，再把公开 `raw` 按 ctx 行映回作者 `rawRest`；其余情况交回默认实现（`false`）。
 */
function tokenizeBlockWithAuthorRaw<T extends { raw: string }>(
  tokenizer: Tokenizer,
  src: string,
  runDefault: (this: Tokenizer, src: string) => T | undefined,
): T | false {
  const slice = resolveContextSliceForSrc(tokenizer, src);
  if (!slice?.isAfterInlineResume) {
    return false;
  }
  const token = runDefault.call(tokenizer, src);
  if (!token) {
    return false;
  }
  queueDeferredTokenRawRestore(tokenizer, token, slice, src);
  return token;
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

  ensureTabLexerWrappers(tokenizer.lexer);

  const slice = resolveContextSliceForSrc(tokenizer, src);
  if (!slice) {
    if (token.tokens) {
      tabInlineCleanupMeta.set(token.tokens, {
        blockToken: token,
        expandedText: token.text,
        rawRestText: token.text,
        isLheading: false,
        skipTextRestore: true,
      });
    }
    return token;
  }

  const totalLines = countConsumedLines(token.raw);
  const contentLineCount = Math.max(0, totalLines - trailingNonContentLines);
  tokenStartLines.set(token as Token, slice.ctx.baseLine + slice.startLine);
  if (slice.isInlineResume) {
    tokenInlineFirstLines.set(token as Token, {
      rawLine: slice.firstRawLine,
      rawRest: slice.firstRawRest,
      colOffset: slice.firstColOffset,
      indentCols: slice.inlineResumeIndentCols,
    });
  }
  const isLheading = trailingNonContentLines > 0;
  const rawInlineText =
    contentLineCount === 0
      ? ""
      : Array.from(
          { length: contentLineCount },
          (_, idx) => resolveSliceLine(slice, idx).rawLine,
        ).join("\n");

  const queued = tokenizer.lexer.inlineQueue.at(-1);
  if (queued && queued.tokens === token.tokens) {
    // 仅对 Setext 标题修剪首尾行内边界空白，保持内部换行与 codespan 原样，不改普通段落
    queued.src = isLheading ? rawInlineText.trim() : rawInlineText;
  }

  if (token.tokens) {
    const rawRestText =
      contentLineCount === 0
        ? ""
        : Array.from(
            { length: contentLineCount },
            (_, idx) => resolveSliceLine(slice, idx).rawRest,
          ).join("\n");
    const underlineRestLine = isLheading
      ? (slice.ctx.rawRestLines[slice.startLine + contentLineCount] ?? "")
      : undefined;
    tabInlineCleanupMeta.set(token.tokens, {
      blockToken: token,
      expandedText: token.text,
      rawRestText,
      isLheading,
      underlineRestLine,
      startsMidLine: slice.isInlineResume,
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
  const firstOverride = tokenInlineFirstLines.get(prevToken);
  const rawInlineText =
    firstOverride && lineCount >= 1
      ? [
          firstOverride.rawLine,
          ...mappedLines.slice(startLine + 1, startLine + lineCount).map((line) => {
            if (firstOverride.indentCols <= 0 || !line.hadMarker) {
              return line.rawLine;
            }
            return stripColumnsWithOffset(line.rawLine, firstOverride.indentCols, line.colOffset)
              .line;
          }),
        ].join("\n")
      : mappedLines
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

  const rawRestText =
    firstOverride && lineCount >= 1
      ? [
          firstOverride.rawRest,
          ...mappedLines.slice(startLine + 1, startLine + lineCount).map((line) => line.rawRest),
        ].join("\n")
      : mappedLines
          .slice(startLine, startLine + lineCount)
          .map((line) => line.rawRest)
          .join("\n");

  tabInlineCleanupMeta.set(tokenWithText.tokens, {
    blockToken: tokenWithText,
    expandedText: tokenWithText.text,
    rawRestText,
    isLheading: false,
    startsMidLine: firstOverride !== undefined,
  });
}

/**
 * 在 `blockTokens` 结束后统一落盘公开 `raw`：`authorRest` 项按 token 当前 raw 延迟映射，
 * 保留 marked 经 `space` 合并追加的行尾换行，使相邻块 raw 与普通引文基线逐字节一致。
 */
function flushPendingTokenRawRestores(tokenizer: Tokenizer): void {
  const queue = pendingTokenRawRestores.get(tokenizer);
  if (!queue || queue.length === 0) return;
  while (queue.length > 0) {
    const item = queue.pop()!;
    if ("publicRaw" in item) {
      item.token.raw = item.publicRaw;
    } else if ("authorLines" in item) {
      const restored = item.authorLines
        .slice(0, Math.min(countConsumedLines(item.token.raw), item.authorLines.length))
        .join("\n");
      item.token.raw = item.token.raw.endsWith("\n") ? `${restored}\n` : restored;
    } else {
      item.token.raw = mapRawToAuthorRest(
        item.token.raw,
        item.authorRest.slice,
        item.authorRest.src,
        item.authorRest.alignedLines,
      ).mappedRaw;
    }
  }
  pendingTokenRawRestores.delete(tokenizer);
}

function buildTailContextForToken(
  mappedLines: readonly MappedBlockquoteLine[],
  startLine: number,
  token: Token,
): BlockquoteLineContext {
  const slice = mappedLines.slice(startLine);
  const firstOverride = tokenInlineFirstLines.get(token);
  if (!firstOverride || slice.length === 0) {
    return buildContextFromMappedLines(slice, startLine);
  }
  const overridden = [
    {
      ...slice[0]!,
      rawLine: firstOverride.rawLine,
      rawRest: firstOverride.rawRest,
      expanded: firstOverride.rawLine,
      colOffset: firstOverride.colOffset,
    },
    ...slice.slice(1),
  ];
  return buildContextFromMappedLines(overridden, startLine, undefined, firstOverride.indentCols);
}

/**
 * 仅对含 Tab 或继承非零列偏移的引文运行的按行源码映射协调器：
 * 保持普通引文走 Marked 原路径，对显式标记与懒续行分支复用现有 `blockTokens`/`list`/`blockquote`，
 * 并确保消耗判断长度与公开 `raw`/`text` 严格分离。
 */
function tokenizeTabBlockquote(
  tokenizer: Tokenizer,
  rawLinesAll: readonly string[],
  parentSlice: ResolvedContextSlice | null,
  alignedSrcLines?: readonly string[],
): Tokens.Blockquote {
  ensureTabLexerWrappers(tokenizer.lexer);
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
      expectedBlockTokensSrc.set(tokenizer.lexer, chunkCtx.text);
      try {
        tokenizer.lexer.blockTokens(chunkCtx.text, tokens, true);
      } finally {
        expectedBlockTokensSrc.delete(tokenizer.lexer);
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
        const tailCtx = buildTailContextForToken(mappedLines, bqStartLine, lastToken);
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
            const firstOverride = tokenInlineFirstLines.get(lastToken);
            if (firstOverride) {
              tokenInlineFirstLines.set(nextBq, firstOverride);
            }
            tokens[tokens.length - 1] = nextBq;
            pos = nextEnd;
            consumedEnd = nextEnd;
          }
        }
        break;
      }

      if (lastToken?.type === "list") {
        const listStartLine = tokenStartLines.get(lastToken) ?? chunkStart;
        const tailCtx = buildTailContextForToken(mappedLines, listStartLine, lastToken);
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
            const firstOverride = tokenInlineFirstLines.get(lastToken);
            if (firstOverride) {
              tokenInlineFirstLines.set(nextList, firstOverride);
            }
            tokens[tokens.length - 1] = nextList;
            pos = nextEnd;
            consumedEnd = nextEnd;
          }
        }
        continue;
      }
    }

    // `blockTokens` 消费结束后，把直接子 `list` 的对外 `.raw` 恢复为去除 quote 虚拟空格的源行切片
    if (tokens.some((child) => child.type === "list")) {
      restoreListTokenRaws(
        tokens,
        mappedLines.map((line) => line.rawRest),
        0,
      );
    }

    const publicRaw = mappedLines
      .slice(0, consumedEnd)
      .map((line) => line.sourceLine)
      .join("\n");
    const internalRaw = (alignedSrcLines ?? rawLinesAll).slice(0, consumedEnd).join("\n");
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
      if (parentSlice.isInlineResume || parentSlice.isAfterInlineResume) {
        // 恢复点及其后的嵌套引文：延迟按行数换成作者行视图，保留块尾经 `space` 合并的换行
        queueDeferredLineRawRestore(
          tokenizer,
          result,
          mappedLines.slice(0, consumedEnd).map((line) => line.sourceLine),
        );
      } else {
        queuePendingTokenRawRestore(tokenizer, result, publicRaw);
      }
    } else if (stackBaseLength === 0) {
      flushPendingTokenRawRestores(tokenizer);
    }

    return result;
  } finally {
    if (stackBaseLength === 0) {
      pendingTokenRawRestores.delete(tokenizer);
    }
    stack.length = stackBaseLength;
  }
}

/**
 * `isAfterInlineResume` 的 html 块按作者 `rawRest` 行视图构造解析输入：
 * 仅按作者列偏移 `colOffset` 展开行首空白（不含引文虚拟空格），
 * 使 `>\t` 得 `<pre>`、`> \t` 得 `  <pre>` 且不被误判为列 0 缩进代码；
 * 同时保持 `isInlineResume` 紧邻恢复行原路径不变。
 */
function buildAfterInlineResumeHtmlLines(
  srcLines: readonly string[],
  slice: ResolvedContextSlice,
): string[] {
  const endsWithNewline = srcLines.length > 0 && srcLines[srcLines.length - 1] === "";
  return srcLines.map((srcLine, relIdx) => {
    if (endsWithNewline && relIdx === srcLines.length - 1) return "";
    const { rawRest, colOffset } = resolveSliceLine(slice, relIdx, srcLine);
    const wsMatch = LEADING_WS_RE.exec(rawRest);
    if (!wsMatch) return rawRest;
    const ws = wsMatch[0];
    const { expanded } = expandWsFromColumn(ws, colOffset);
    return `${expanded}${rawRest.slice(ws.length)}`;
  });
}

/**
 * 作者行视图相对原 `src` 逐行移除的引文虚拟空格长度：
 * 原 `src` 与对齐行均只展开前导空白，故按两者前导空白字符数之差还原 `src` 消费边界。
 */
function computeAfterInlineResumeRemovedLens(
  srcLines: readonly string[],
  alignedLines: readonly string[],
): number[] {
  return srcLines.map((srcLine, relIdx) =>
    Math.max(0, countLeadingWsLen(srcLine) - countLeadingWsLen(alignedLines[relIdx] ?? "")),
  );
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

      const { firstRawLine, firstColOffset } = slice;
      if (countIndentColumns(firstRawLine, firstColOffset) < 4) {
        return undefined;
      }
      const expandedLines = src.split("\n");

      let lastContentLineIdx = -1;
      let endIdx = 0;
      for (let i = 0; i < expandedLines.length; i += 1) {
        const { rawLine, colOffset } = resolveSliceLine(slice, i, expandedLines[i] ?? "");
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

      // 仅按 `raw` 实际消费的行数读取共享列/行视图，防止末尾 `\n` 拆出的空哨兵误读下一块首行
      const lineCount = countConsumedLines(raw);
      const bodyLines: string[] = [];
      for (let idx = 0; idx < lineCount; idx += 1) {
        const { rawLine, colOffset } = resolveSliceLine(slice, idx, "");
        bodyLines.push(stripColumnsUpTo(rawLine, 4, colOffset));
      }
      const text = raw.endsWith("\n") ? `${bodyLines.join("\n")}\n` : bodyLines.join("\n");

      const token: Tokens.Code = {
        type: "code",
        raw,
        codeBlockStyle: "indented",
        text,
      };
      if (needsAuthorRawRestore(slice)) {
        queueDeferredTokenRawRestore(this, token, slice, src);
      }
      return token;
    },

    fences(src: string) {
      onBlockStart(this);
      const nl = src.indexOf("\n");
      const openLine = nl === -1 ? src : src.slice(0, nl);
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

      const slice = resolveContextSliceForSrc(this, src);
      if (!slice) {
        return false;
      }

      const { ctx, startLine } = slice;
      const srcLines = src.split("\n");

      const closePattern = fenceChar === "`" ? BACKTICK_CLOSE_RE : TILDE_CLOSE_RE;
      let closeRelIdx = -1;
      for (let relIdx = 1; relIdx < srcLines.length; relIdx += 1) {
        const { rawLine, colOffset } = resolveSliceLine(slice, relIdx, srcLines[relIdx] ?? "");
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
      const bodyEndRelIdx =
        closeRelIdx !== -1
          ? closeRelIdx
          : Math.min(srcLines.length, ctx.rawLines.length - startLine);
      const bodyLines: string[] = [];
      for (let relIdx = 1; relIdx < bodyEndRelIdx; relIdx += 1) {
        const { rawLine, colOffset } = resolveSliceLine(slice, relIdx, "");
        bodyLines.push(stripColumnsUpTo(rawLine, fenceIndent, colOffset));
      }
      const text = bodyLines.join("\n");

      const lang = infoRaw
        ? infoRaw.trim().replace(this.rules.inline.anyPunctuation, "$1")
        : infoRaw;

      const token: Tokens.Code = {
        type: "code",
        raw,
        lang,
        text,
      };
      if (needsAuthorRawRestore(slice)) {
        queueDeferredTokenRawRestore(this, token, slice, src);
      }
      return token;
    },

    heading(src: string) {
      onBlockStart(this);
      return tokenizeBlockWithAuthorRaw(this, src, defaultHeading);
    },

    hr(src: string) {
      onBlockStart(this);
      return tokenizeBlockWithAuthorRaw(this, src, defaultHr);
    },

    def(src: string) {
      onBlockStart(this);
      return tokenizeBlockWithAuthorRaw(this, src, defaultDef);
    },

    list(src: string) {
      onBlockStart(this);
      const stack = blockquoteContextStacks.get(this);
      if (!stack || stack.length === 0) {
        return false;
      }
      const slice = resolveContextSliceForSrc(this, src);
      if (slice?.isInlineResume && !this.rules.block.list.test(src)) {
        return undefined;
      }
      let floors = listStackFloors.get(this);
      if (!floors) {
        floors = [];
        listStackFloors.set(this, floors);
      }
      // 隔离 list_item 内部解析，防止 item.text 与外层 quote 上下文尾缀巧合匹配
      floors.push(stack.length);
      try {
        const runResult = runWithAlignedInlineResume(
          src,
          slice,
          (alignedLine, prevBlank, isBlank) =>
            prevBlank &&
            !isBlank &&
            countIndentColumns(alignedLine, 0) < 2 &&
            !LIST_LINE_START_RE.test(alignedLine),
          (listInput) => defaultList.call(this, listInput),
        );
        const token = runResult?.token;
        if (token && slice) {
          if (needsAuthorRawRestore(slice)) {
            restoreAuthorListItemRaws(token.items, slice, src, runResult?.aligned?.alignedLines);
          }
          tokenStartLines.set(token as Token, slice.ctx.baseLine + slice.startLine);
          if (slice.isInlineResume) {
            tokenInlineFirstLines.set(token as Token, {
              rawLine: slice.firstRawLine,
              rawRest: slice.firstRawRest,
              colOffset: slice.firstColOffset,
              indentCols: slice.inlineResumeIndentCols,
            });
          }
        }
        return token;
      } finally {
        floors.pop();
      }
    },

    blockquote(src: string) {
      onBlockStart(this);
      const parentSlice = resolveContextSliceForSrc(this, src);
      const firstNl = src.indexOf("\n");
      const firstLine = firstNl === -1 ? src : src.slice(0, firstNl);
      const aligned =
        parentSlice?.isInlineResume && BLOCKQUOTE_LEADING_MARKER_RE.test(firstLine)
          ? alignInlineResumeInput(
              src,
              parentSlice,
              (alignedLine, prevBlank, isBlank) =>
                prevBlank && !isBlank && !BLOCKQUOTE_LEADING_MARKER_RE.test(alignedLine),
            )
          : null;
      const blockquoteInput = aligned ? aligned.alignedSrc : src;

      const match = this.rules.block.blockquote.exec(blockquoteInput);
      if (!match) return false;

      let hasParentShift = false;
      if (parentSlice) {
        if (parentSlice.firstColOffset % 4 !== 0) {
          hasParentShift = true;
        } else {
          const offsets = parentSlice.ctx.lineOffsets;
          for (let i = parentSlice.startLine + 1; i < offsets.length; i += 1) {
            if ((offsets[i] ?? 0) % 4 !== 0) {
              hasParentShift = true;
              break;
            }
          }
        }
      }
      if (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0])) {
        if (!parentSlice) {
          return false;
        }
        const token = defaultBlockquote.call(this, blockquoteInput);
        if (token) {
          if (aligned) {
            const publicRaw = token.raw;
            token.raw = mapAlignedRawToSrc(publicRaw, aligned.srcLines, aligned.removedLens);
            queuePendingTokenRawRestore(this, token, publicRaw);
          }
          tokenStartLines.set(token, parentSlice.ctx.baseLine + parentSlice.startLine);
        }
        return token;
      }

      const rawLinesAll = match[0].replace(/\n+$/, "").split("\n");
      const token = tokenizeTabBlockquote(this, rawLinesAll, parentSlice, aligned?.srcLines);
      if (parentSlice) {
        tokenStartLines.set(token, parentSlice.ctx.baseLine + parentSlice.startLine);
      }
      return token;
    },

    html(src: string) {
      onBlockStart(this);
      const slice = resolveContextSliceForSrc(this, src);
      if (!needsAuthorRawRestore(slice) || !HTML_LINE_START_RE.test(src)) {
        return false;
      }
      if (slice.isAfterInlineResume && !slice.isInlineResume) {
        const srcLines = src.split("\n");
        const alignedLines = buildAfterInlineResumeHtmlLines(srcLines, slice);
        const token = defaultHtml.call(this, alignedLines.join("\n"));
        if (!token) {
          return false;
        }
        const removedLens = computeAfterInlineResumeRemovedLens(srcLines, alignedLines);
        token.raw = mapAlignedRawToSrc(token.raw, srcLines, removedLens);
        queueDeferredTokenRawRestore(this, token, slice, src);
        return token;
      }
      const runResult = runWithAlignedInlineResume(
        src,
        slice,
        () => false,
        (alignedInput) => defaultHtml.call(this, alignedInput),
      );
      if (!runResult) {
        return false;
      }
      queueDeferredTokenRawRestore(
        this,
        runResult.token,
        slice,
        src,
        runResult.aligned?.alignedLines,
      );
      return runResult.token;
    },

    table(src: string) {
      onBlockStart(this);
      const slice = resolveContextSliceForSrc(this, src);
      if (!needsAuthorRawRestore(slice) || !src.includes("\n")) {
        return false;
      }
      const runResult = runWithAlignedInlineResume(
        src,
        slice,
        (_alignedLine, _prevBlank, isBlank) => isBlank,
        (alignedInput) => defaultTable.call(this, alignedInput),
      );
      if (!runResult) {
        return false;
      }
      queueDeferredTokenRawRestore(
        this,
        runResult.token,
        slice,
        src,
        runResult.aligned?.alignedLines,
      );
      return runResult.token;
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
        (input) => {
          const slice = resolveContextSliceForSrc(this, input);
          const runResult = runWithAlignedInlineResume(
            input,
            slice,
            (_alignedLine, _prevBlank, isBlank) => isBlank,
            (alignedInput) => defaultLheading.call(this, alignedInput),
          );
          return runResult?.token;
        },
        1,
      );
    },
  };
}
