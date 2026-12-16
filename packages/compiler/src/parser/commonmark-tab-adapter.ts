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
  expectedBlockTokensSrc,
  expandWsFromColumn,
  getContextStack,
  listStackFloors,
  pendingTokenRawRestores,
  resolveContextSliceForSrc,
  restoreListTokenRaws,
  rtrimIndentedCodeRaw,
  stripColumnsUpTo,
  tokenInlineFirstLines,
  tokenStartLines,
  trustedBlockContexts,
  type BlockquoteLineContext,
  type ResolvedContextSlice,
} from "./commonmark-tab-context.ts";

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
const defaultParagraph = Tokenizer.prototype.paragraph;
const defaultText = Tokenizer.prototype.text;
const defaultLheading = Tokenizer.prototype.lheading;

const tabInlineCleanupMeta = new WeakMap<Token[], BlockquoteInlineCleanupMeta>();
const tabWrappedLexers = new WeakSet<Lexer>();

const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const LIST_MARKER_AFTER_INDENT_RE = /^([*+-]|\d{1,9}[.)])([ \t]+)(.*)$/;
const LIST_LINE_START_RE = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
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
    const startCol = parentSlice
      ? i === 0
        ? parentSlice.firstColOffset
        : (parentSlice.ctx.lineOffsets[parentSlice.startLine + i] ?? 0)
      : 0;
    const trueSourceLine = parentSlice
      ? i === 0
        ? parentSlice.firstRawRest
        : (parentSlice.ctx.rawRestLines[parentSlice.startLine + i] ?? inputLine)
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
  const rawInlineText =
    contentLineCount === 0
      ? ""
      : contentLineCount === 1
        ? slice.firstRawLine
        : [
            slice.firstRawLine,
            ...slice.ctx.rawLines.slice(slice.startLine + 1, slice.startLine + contentLineCount),
          ].join("\n");

  const queued = tokenizer.lexer.inlineQueue.at(-1);
  if (queued && queued.tokens === token.tokens) {
    queued.src = rawInlineText;
  }

  if (token.tokens) {
    const rawRestText =
      contentLineCount === 0
        ? ""
        : contentLineCount === 1
          ? slice.firstRawRest
          : [
              slice.firstRawRest,
              ...slice.ctx.rawRestLines.slice(
                slice.startLine + 1,
                slice.startLine + contentLineCount,
              ),
            ].join("\n");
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
          ...mappedLines.slice(startLine + 1, startLine + lineCount).map((line) => line.rawLine),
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

function flushPendingTokenRawRestores(tokenizer: Tokenizer): void {
  const queue = pendingTokenRawRestores.get(tokenizer);
  if (!queue || queue.length === 0) return;
  while (queue.length > 0) {
    const item = queue.pop()!;
    item.token.raw = item.publicRaw;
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
 * 按行扫描闭合行余部触发的 `list` 输入，仅对带本层 `>` 标记的后续续行剥离最多 `closeIndentCols` 个前导空格；
 * 一旦遇到空行后不可能继续列表的行（缩进 < 2 列且非列表标记），立即停止扫描以避免对长文档做 O(N^2) 切分。
 */
function alignInlineResumeListInput(
  src: string,
  slice: ResolvedContextSlice,
): {
  readonly alignedSrc: string;
  readonly alignedLines: readonly string[];
  readonly srcLines: readonly string[];
  readonly removedLens: readonly number[];
} | null {
  const stripCols = slice.inlineResumeIndentCols;
  const firstNl = src.indexOf("\n");
  if (!slice.isInlineResume || stripCols <= 0 || firstNl === -1) {
    return null;
  }
  const firstLine = src.slice(0, firstNl);
  const srcLines: string[] = [firstLine];
  const alignedLines: string[] = [firstLine];
  const removedLens: number[] = [0];
  let changed = false;
  let prevBlank = false;
  let lineIdx = 1;
  let pos = firstNl + 1;

  while (pos <= src.length) {
    const nextNl = src.indexOf("\n", pos);
    const line = nextNl === -1 ? src.slice(pos) : src.slice(pos, nextNl);
    const ctxLineIdx = slice.startLine + lineIdx;
    const hadMarker = slice.ctx.lineHadMarker
      ? (slice.ctx.lineHadMarker[ctxLineIdx] ?? true)
      : true;
    let removed = 0;
    if (hadMarker) {
      while (removed < stripCols && line.charCodeAt(removed) === 32) {
        removed += 1;
      }
    }
    const aligned = removed > 0 ? line.slice(removed) : line;
    if (removed > 0) {
      changed = true;
    }

    srcLines.push(line);
    alignedLines.push(aligned);
    removedLens.push(removed);

    const isBlank = BLANK_LINE_RE.test(aligned);
    if (
      prevBlank &&
      !isBlank &&
      countIndentColumns(aligned, 0) < 2 &&
      !LIST_LINE_START_RE.test(aligned)
    ) {
      break;
    }
    prevBlank = isBlank;

    if (nextNl === -1) {
      break;
    }
    pos = nextNl + 1;
    lineIdx += 1;
  }

  if (!changed) {
    return null;
  }
  return {
    alignedSrc: alignedLines.join("\n"),
    alignedLines,
    srcLines,
    removedLens,
  };
}

function getLineAt(src: string, targetLineIdx: number): string {
  let pos = 0;
  for (let i = 0; i < targetLineIdx; i += 1) {
    const nl = src.indexOf("\n", pos);
    if (nl === -1) return "";
    pos = nl + 1;
  }
  const end = src.indexOf("\n", pos);
  return end === -1 ? src.slice(pos) : src.slice(pos, end);
}

/**
 * 按移除前缀长度将 `defaultList` 基于对齐输入消费出的 `raw` 换回原 `src` 消费边界，
 * 确保 `blockTokens` 切片未消费的后续块（如标题、段落、下一个扩展）不错位。
 */
function mapAlignedListRawToSrc(
  alignedRaw: string,
  srcLines: readonly string[],
  removedLens: readonly number[],
): string {
  const rawLines = alignedRaw.split("\n");
  const lastIdx = rawLines.length - 1;
  if (lastIdx === 0) {
    return alignedRaw;
  }
  const lastConsumedLen = removedLens[lastIdx]! + rawLines[lastIdx]!.length;
  return `${srcLines.slice(0, lastIdx).join("\n")}\n${srcLines[lastIdx]!.slice(0, lastConsumedLen)}`;
}

/**
 * 将同线触发 `list` 的逐个 `list_item.raw` 映回剥离引文标记后的作者源码（`firstRawRest` / `rawRestLines`），
 * 避免 `>TAB` 虚拟空格泄漏到 `list_item.raw`，同时保留 `> 空格+TAB` 续行中的真实前导 Tab。
 */
function restoreInlineResumeListItemRaws(
  items: Tokens.ListItem[],
  slice: ResolvedContextSlice,
  src: string,
  alignedLines?: readonly string[],
): void {
  let curLine = 0;
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!;
    const endsWithNewline = item.raw.endsWith("\n");
    const itemRawLines = endsWithNewline ? item.raw.slice(0, -1).split("\n") : item.raw.split("\n");
    const lineCount = itemRawLines.length;
    const mappedLines: string[] = [];

    for (let rel = 0; rel < lineCount; rel += 1) {
      const lineIdx = curLine + rel;
      const authorLine =
        lineIdx === 0
          ? slice.firstRawRest
          : (slice.ctx.rawRestLines[slice.startLine + lineIdx] ?? itemRawLines[rel]!);
      if (rel === lineCount - 1 && !endsWithNewline) {
        const alignedLine =
          (alignedLines ? alignedLines[lineIdx] : getLineAt(src, lineIdx)) ?? itemRawLines[rel]!;
        const trimmedTail = Math.max(0, alignedLine.length - itemRawLines[rel]!.length);
        mappedLines.push(
          trimmedTail > 0 && trimmedTail <= authorLine.length
            ? authorLine.slice(0, authorLine.length - trimmedTail)
            : authorLine,
        );
      } else {
        mappedLines.push(authorLine);
      }
    }

    item.raw = endsWithNewline ? `${mappedLines.join("\n")}\n` : mappedLines.join("\n");
    curLine += lineCount;
  }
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
      let pending = pendingTokenRawRestores.get(tokenizer);
      if (!pending) {
        pending = [];
        pendingTokenRawRestores.set(tokenizer, pending);
      }
      pending.push({ token: result, publicRaw });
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

      const { ctx, startLine, firstRawLine, firstColOffset } = slice;
      if (countIndentColumns(firstRawLine, firstColOffset) < 4) {
        return undefined;
      }
      const expandedLines = src.split("\n");

      let lastContentLineIdx = -1;
      let endIdx = 0;
      for (let i = 0; i < expandedLines.length; i += 1) {
        const rawLine =
          i === 0 ? firstRawLine : (ctx.rawLines[startLine + i] ?? expandedLines[i] ?? "");
        const colOffset = i === 0 ? firstColOffset : (ctx.lineOffsets[startLine + i] ?? 0);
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
        const rawLine = idx === 0 ? firstRawLine : (ctx.rawLines[startLine + idx] ?? "");
        const colOffset = idx === 0 ? firstColOffset : (ctx.lineOffsets[startLine + idx] ?? 0);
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
      if (slice?.isInlineResume && !this.rules.block.list.test(src)) {
        return undefined;
      }
      const aligned = slice?.isInlineResume ? alignInlineResumeListInput(src, slice) : null;
      const listInput = aligned ? aligned.alignedSrc : src;
      let floors = listStackFloors.get(this);
      if (!floors) {
        floors = [];
        listStackFloors.set(this, floors);
      }
      // 隔离 list_item 内部解析，防止 item.text 与外层 quote 上下文尾缀巧合匹配
      floors.push(stack.length);
      try {
        const token = defaultList.call(this, listInput);
        if (token && slice) {
          if (aligned) {
            token.raw = mapAlignedListRawToSrc(token.raw, aligned.srcLines, aligned.removedLens);
          }
          if (slice.isInlineResume) {
            restoreInlineResumeListItemRaws(token.items, slice, src, aligned?.alignedLines);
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

      const match = this.rules.block.blockquote.exec(src);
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
