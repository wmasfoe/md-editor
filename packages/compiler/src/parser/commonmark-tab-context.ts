import type { Lexer, Token, Tokenizer } from "marked";

/**
 * CommonMark Tab 引文上下文管理、列缩进换算与块级扩展（`math_block` / `directive_container`）匹配器。
 * 仅供 `commonmark-tab-adapter.ts` 与 `tokenizer.ts` 内部共享，不向 `@md-editor/compiler` 公开导出。
 */

export interface BlockquoteLineContext {
  readonly baseLine: number;
  readonly text: string;
  readonly rawLines: readonly string[];
  readonly rawRestLines: readonly string[];
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

export type TabBlockquoteExtensionMatch =
  | { readonly matched: false }
  | {
      readonly matched: true;
      readonly raw: string;
      readonly openMatch: RegExpExecArray;
      readonly bodyRawRest: string;
      readonly runBody: (parse: (bodyExpanded: string) => Token[]) => Token[];
      readonly registerPublicRaw: (token: { raw: string }) => void;
    };

export const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();
export const listStackFloors = new WeakMap<Tokenizer, number[]>();
export const tokenStartLines = new WeakMap<Token, number>();
export const expectedBlockTokensSrc = new WeakMap<Lexer, string>();
export const trustedBlockContexts = new WeakMap<Tokenizer, BlockquoteLineContext>();
export const pendingTokenRawRestores = new WeakMap<
  Tokenizer,
  Array<{ readonly token: { raw: string }; readonly publicRaw: string }>
>();
const lastStartBlockContext = new WeakMap<
  Tokenizer,
  {
    readonly ctx: BlockquoteLineContext;
    readonly startOffset: number;
    readonly lineIdx: number;
    readonly topCtx: BlockquoteLineContext;
    readonly stackLen: number;
    readonly floor: number;
  }
>();
const lastResolvedSrcLookup = new WeakMap<
  Tokenizer,
  {
    readonly ctx: BlockquoteLineContext;
    readonly stackIdx: number;
    readonly topCtx: BlockquoteLineContext;
    readonly stackLen: number;
    readonly floor: number;
    readonly src: string;
    readonly startLine: number;
  }
>();
const lastResolvedStartLookup = new WeakMap<
  Tokenizer,
  {
    readonly ctx: BlockquoteLineContext;
    readonly stackIdx: number;
    readonly topCtx: BlockquoteLineContext;
    readonly stackLen: number;
    readonly floor: number;
    readonly startSrc: string;
    readonly startOffset: number;
    readonly lineIdx: number;
  }
>();

interface ExtensionLineIndex {
  readonly candidateOpen: Uint8Array;
  readonly nextCloseAtOrAfter: Int32Array;
  readonly nextClosedOpenFrom: Int32Array;
}

const extensionLineIndices = new WeakMap<BlockquoteLineContext, Map<string, ExtensionLineIndex>>();

export const BLANK_LINE_RE = /^[ \t]*$/;
export const LEADING_WS_RE = /^[ \t]+/;
export const BACKTICK_CLOSE_RE = /^(`+)[ \t]*$/;
export const TILDE_CLOSE_RE = /^(~+)[ \t]*$/;
const FENCE_MARKER_AFTER_WS_RE = /^(`{3,}|~{3,})([^\n]*)$/;

/**
 * 计算行首空白相对 `startCol` 的缩进列数（返回值已是相对列差，不可再减 `startCol`）。
 */
export function countIndentColumns(line: string, startCol = 0): number {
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
export function stripColumnsUpTo(line: string, maxCols: number, startCol = 0): string {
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
export function expandWsFromColumn(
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

export function rtrimIndentedCodeRaw(raw: string): string {
  const lines = raw.split("\n");
  let lastNonBlank = lines.length - 1;
  while (lastNonBlank >= 0 && BLANK_LINE_RE.test(lines[lastNonBlank] ?? "")) {
    lastNonBlank -= 1;
  }
  return lines.length - lastNonBlank <= 2 ? raw : lines.slice(0, lastNonBlank + 1).join("\n");
}

export function countConsumedLines(raw: string): number {
  const lines = raw.split("\n");
  return raw.endsWith("\n") ? lines.length - 1 : lines.length;
}

export function computeLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function findLineIndexAtOffset(lineStarts: readonly number[], offset: number): number {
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

export function getContextStack(tokenizer: Tokenizer): BlockquoteLineContext[] {
  let stack = blockquoteContextStacks.get(tokenizer);
  if (!stack) {
    stack = [];
    blockquoteContextStacks.set(tokenizer, stack);
  }
  return stack;
}

/**
 * 快速首行与末字节预筛：先用 O(行长) 排除不匹配的栈帧，随后仍由 `endsWith` 做 100% 精确后缀校验，
 * 避免“同长同首末字节但中间不同”的近似误命中。
 */
function matchesContextBoundaryHead(text: string, suffix: string, startOffset: number): boolean {
  if (suffix.length === 0) {
    return startOffset === text.length;
  }
  if (text.charCodeAt(text.length - 1) !== suffix.charCodeAt(suffix.length - 1)) {
    return false;
  }
  const nl = suffix.indexOf("\n");
  const firstLine = nl === -1 ? suffix : suffix.slice(0, nl);
  if (!text.startsWith(firstLine, startOffset)) {
    return false;
  }
  return nl === -1 || text.charCodeAt(startOffset + nl) === 10;
}

/**
 * 依据块 lexer 当前传入的 `src` 在栈顶向下反查引文上下文及其起始行号。
 */
export function resolveContextSliceForSrc(
  tokenizer: Tokenizer,
  src: string,
): { readonly ctx: BlockquoteLineContext; readonly startLine: number } | null {
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) return null;
  const floor = listStackFloors.get(tokenizer)?.at(-1) ?? 0;
  if (floor >= stack.length) return null;
  const topCtx = stack[stack.length - 1]!;

  const cached = lastResolvedSrcLookup.get(tokenizer);
  if (
    cached &&
    cached.src === src &&
    cached.stackLen === stack.length &&
    cached.floor === floor &&
    cached.topCtx === topCtx &&
    cached.stackIdx >= floor &&
    stack[cached.stackIdx] === cached.ctx
  ) {
    lastStartBlockContext.delete(tokenizer);
    return { ctx: cached.ctx, startLine: cached.startLine };
  }

  // 当 `startBlock` 截断传给 `paragraph(i)` 的前缀 `i = e.substring(0, o + 1)` 时，优先通过最近记录的起点精准复原映射
  const startPending = lastStartBlockContext.get(tokenizer);
  if (startPending) {
    lastStartBlockContext.delete(tokenizer);
    if (
      startPending.stackLen === stack.length &&
      startPending.floor === floor &&
      startPending.topCtx === topCtx
    ) {
      for (let idx = stack.length - 1; idx >= floor; idx -= 1) {
        if (stack[idx] !== startPending.ctx) continue;
        const ctx = startPending.ctx;
        const endOffset = startPending.startOffset + src.length;
        if (
          endOffset <= ctx.text.length &&
          ctx.text.startsWith(src, startPending.startOffset) &&
          (endOffset === ctx.text.length ||
            ctx.text.charCodeAt(endOffset - 1) === 10 ||
            ctx.text.charCodeAt(endOffset) === 10)
        ) {
          return {
            ctx,
            startLine: startPending.lineIdx,
          };
        }
        break;
      }
    }
  }

  for (let idx = stack.length - 1; idx >= floor; idx -= 1) {
    const ctx = stack[idx]!;
    if (src.length > ctx.text.length) {
      continue;
    }
    const startOffset = ctx.text.length - src.length;
    if (startOffset !== 0 && ctx.text.charCodeAt(startOffset - 1) !== 10) {
      continue;
    }
    if (!matchesContextBoundaryHead(ctx.text, src, startOffset)) {
      continue;
    }
    // 仅当由 `wrappedTabBlockTokens` 校验过 `!pedantic` 且全等入口 `src === ctx.text` 的当前栈顶帧才走 O(行长) 快速路径
    const isTrustedTop = idx === stack.length - 1 && trustedBlockContexts.get(tokenizer) === ctx;
    if (!isTrustedTop && !ctx.text.endsWith(src)) {
      continue;
    }
    const startLine = findLineIndexAtOffset(ctx.lineStarts, startOffset);
    lastResolvedSrcLookup.set(tokenizer, {
      ctx,
      stackIdx: idx,
      topCtx,
      stackLen: stack.length,
      floor,
      src,
      startLine,
    });
    return { ctx, startLine };
  }
  return null;
}

/**
 * 依据块扩展 `start(u)` 传入的 `u = e.slice(1)` 反查当前 Tab 引文上下文与所在起始行。
 */
function resolveContextSliceForStart(
  tokenizer: Tokenizer,
  startSrc: string,
): {
  readonly ctx: BlockquoteLineContext;
  readonly startOffset: number;
  readonly lineIdx: number;
  readonly topCtx: BlockquoteLineContext;
  readonly stackLen: number;
  readonly floor: number;
} | null {
  if (startSrc.length === 0) return null;
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) return null;
  const floor = listStackFloors.get(tokenizer)?.at(-1) ?? 0;
  if (floor >= stack.length) return null;
  const topCtx = stack[stack.length - 1]!;

  const cached = lastResolvedStartLookup.get(tokenizer);
  if (
    cached &&
    cached.startSrc === startSrc &&
    cached.stackLen === stack.length &&
    cached.floor === floor &&
    cached.topCtx === topCtx &&
    cached.stackIdx >= floor &&
    stack[cached.stackIdx] === cached.ctx
  ) {
    return {
      ctx: cached.ctx,
      startOffset: cached.startOffset,
      lineIdx: cached.lineIdx,
      topCtx,
      stackLen: stack.length,
      floor,
    };
  }

  for (let idx = stack.length - 1; idx >= floor; idx -= 1) {
    const ctx = stack[idx]!;
    if (startSrc.length >= ctx.text.length) {
      continue;
    }
    const startOffset = ctx.text.length - startSrc.length - 1;
    if (startOffset !== 0 && ctx.text.charCodeAt(startOffset - 1) !== 10) {
      continue;
    }
    if (!matchesContextBoundaryHead(ctx.text, startSrc, startOffset + 1)) {
      continue;
    }
    const isTrustedTop = idx === stack.length - 1 && trustedBlockContexts.get(tokenizer) === ctx;
    if (!isTrustedTop && !ctx.text.endsWith(startSrc)) {
      continue;
    }
    const lineIdx = findLineIndexAtOffset(ctx.lineStarts, startOffset);
    lastResolvedStartLookup.set(tokenizer, {
      ctx,
      stackIdx: idx,
      topCtx,
      stackLen: stack.length,
      floor,
      startSrc,
      startOffset,
      lineIdx,
    });
    return {
      ctx,
      startOffset,
      lineIdx,
      topCtx,
      stackLen: stack.length,
      floor,
    };
  }
  return null;
}

/**
 * 为每个活动 Tab 引文上下文与定界规则（`openPattern` / `closePattern`）构建一次 O(N) 的候选开启与合法闭合行索引，
 * 避免 `start(u)` / `tokenizer(src)` 在长引文、大量普通段落或大量未闭合候选上退化为二次复杂度。
 */
function getExtensionLineIndex(
  ctx: BlockquoteLineContext,
  openPattern: RegExp,
  closePattern: RegExp,
): ExtensionLineIndex {
  let byRule = extensionLineIndices.get(ctx);
  if (!byRule) {
    byRule = new Map<string, ExtensionLineIndex>();
    extensionLineIndices.set(ctx, byRule);
  }
  const key = `${openPattern.source}\0${openPattern.flags}\0${closePattern.source}\0${closePattern.flags}`;
  const cached = byRule.get(key);
  if (cached) {
    return cached;
  }

  const n = ctx.rawLines.length;
  const candidateOpen = new Uint8Array(n);
  const validClose = new Uint8Array(n);
  let activeFence: { readonly fenceChar: string; readonly fenceLen: number } | null = null;

  for (let j = 0; j < n; j += 1) {
    const rawLine = ctx.rawLines[j] ?? "";
    const colOffset = ctx.lineOffsets[j] ?? 0;
    const indentCols = countIndentColumns(rawLine, colOffset);
    const afterWs = rawLine.replace(LEADING_WS_RE, "");

    if (activeFence) {
      if (indentCols <= 3) {
        const closeFencePattern =
          activeFence.fenceChar === "`" ? BACKTICK_CLOSE_RE : TILDE_CLOSE_RE;
        const closeMatch = closeFencePattern.exec(afterWs);
        if (closeMatch && closeMatch[1]!.length >= activeFence.fenceLen) {
          activeFence = null;
        }
        if (closePattern.test(afterWs)) {
          validClose[j] = 1;
        }
      }
      continue;
    }

    if (indentCols > 3) {
      continue;
    }

    const fenceMatch = FENCE_MARKER_AFTER_WS_RE.exec(afterWs);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      if (!(fenceChar === "`" && (fenceMatch[2] ?? "").includes("`"))) {
        activeFence = { fenceChar, fenceLen: fenceMatch[1]!.length };
      }
      continue;
    }

    if (openPattern.test(afterWs)) {
      candidateOpen[j] = 1;
    }
    if (closePattern.test(afterWs)) {
      validClose[j] = 1;
    }
  }

  const nextCloseAtOrAfter = new Int32Array(n);
  const nextClosedOpenFrom = new Int32Array(n);
  let nearestClose = -1;
  let nearestMatchedOpen = -1;

  for (let j = n - 1; j >= 0; j -= 1) {
    if (validClose[j]) {
      nearestClose = j;
    }
    nextCloseAtOrAfter[j] = nearestClose;
    const closeIdx = j + 2 < n ? nextCloseAtOrAfter[j + 2]! : -1;
    if (candidateOpen[j] && closeIdx !== -1) {
      nearestMatchedOpen = j;
    }
    nextClosedOpenFrom[j] = nearestMatchedOpen;
  }

  const built: ExtensionLineIndex = {
    candidateOpen,
    nextCloseAtOrAfter,
    nextClosedOpenFrom,
  };
  byRule.set(key, built);
  return built;
}

function getLexerTokenizer(lexer: Lexer): Tokenizer | undefined {
  return lexer.options.tokenizer ?? (lexer as unknown as { tokenizer?: Tokenizer }).tokenizer;
}

/**
 * 供 `math_block` / `directive_container` 的 `start(u)` 使用：
 * 若当前处于 Tab 引文切片内，直接读取预构建的 O(N) 索引（跳过围栏代码块与 4+ 列缩进行），
 * 仅在存在完整闭合块时返回下一候选行首相对 `u` 的偏移；
 * 若不在活动 Tab 引文切片内则返回 `null`，由调用方回退默认 `start` 逻辑。
 */
export function findTabBlockquoteExtensionStart(
  lexer: Lexer,
  startSrc: string,
  openPattern: RegExp,
  closePattern: RegExp,
): number | null {
  const tokenizer = getLexerTokenizer(lexer);
  if (!tokenizer) {
    return null;
  }
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) {
    return null;
  }
  if (startSrc.length === 0) {
    return -1;
  }
  const slice = resolveContextSliceForStart(tokenizer, startSrc);
  if (!slice) {
    // 处于 list_item 等隔离层时保持原始 Marked `start` 行为，不跨边界命中外层 quote
    const floors = listStackFloors.get(tokenizer);
    if (floors && floors.length > 0 && floors.at(-1)! >= stack.length) {
      return null;
    }
    return -1;
  }

  const { ctx, startOffset, lineIdx, topCtx, stackLen, floor } = slice;
  if (lineIdx + 1 >= ctx.rawLines.length) {
    return -1;
  }
  const index = getExtensionLineIndex(ctx, openPattern, closePattern);
  const nextOpenIdx = index.nextClosedOpenFrom[lineIdx + 1] ?? -1;
  if (nextOpenIdx === -1) {
    return -1;
  }

  lastStartBlockContext.set(tokenizer, { ctx, startOffset, lineIdx, topCtx, stackLen, floor });
  return ctx.lineStarts[nextOpenIdx]! - (startOffset + 1);
}

/**
 * 供 `math_block` / `directive_container` 的 `tokenizer(src)` 使用：
 * - 不在活动 Tab 引文切片内返回 `null`（交回默认 Col-0 正则逻辑）；
 * - 在 Tab 引文切片内按真实列 `0–3` 匹配开闭定界符，隔离递归块解析上下文并延迟恢复对外 `.raw`。
 */
export function matchTabBlockquoteFencedExtension(
  lexer: Lexer,
  src: string,
  openPattern: RegExp,
  closePattern: RegExp,
): TabBlockquoteExtensionMatch | null {
  const tokenizer = getLexerTokenizer(lexer);
  if (!tokenizer) {
    return null;
  }
  const slice = resolveContextSliceForSrc(tokenizer, src);
  if (!slice) {
    return null;
  }

  const { ctx, startLine } = slice;
  const index = getExtensionLineIndex(ctx, openPattern, closePattern);
  if (!index.candidateOpen[startLine]) {
    return { matched: false };
  }

  const closeIdx =
    startLine + 2 < ctx.rawLines.length ? (index.nextCloseAtOrAfter[startLine + 2] ?? -1) : -1;
  if (closeIdx === -1) {
    return { matched: false };
  }

  const openAfterWs = (ctx.rawLines[startLine] ?? "").replace(LEADING_WS_RE, "");
  const openMatch = openPattern.exec(openAfterWs);
  if (!openMatch) {
    return { matched: false };
  }

  const closeRelIdx = closeIdx - startLine;
  const srcLines = src.split("\n");
  if (closeRelIdx >= srcLines.length) {
    return { matched: false };
  }

  const raw = srcLines.slice(0, closeRelIdx + 1).join("\n");
  const publicRaw = ctx.rawRestLines.slice(startLine, closeIdx + 1).join("\n");
  const bodyRawRest = ctx.rawRestLines.slice(startLine + 1, closeIdx).join("\n");
  const bodyExpanded = srcLines.slice(1, closeRelIdx).join("\n");

  const runBody = (parse: (expandedInput: string) => Token[]): Token[] => {
    const stack = getContextStack(tokenizer);
    const baseStackLen = stack.length;
    let floors = listStackFloors.get(tokenizer);
    if (!floors) {
      floors = [];
      listStackFloors.set(tokenizer, floors);
    }
    const bodyRawLines = ctx.rawLines.slice(startLine + 1, closeIdx);
    const bodyRawRestLines = ctx.rawRestLines.slice(startLine + 1, closeIdx);
    const bodyLineOffsets = ctx.lineOffsets.slice(startLine + 1, closeIdx);
    const bodyCtx: BlockquoteLineContext = {
      baseLine: 0,
      text: bodyExpanded,
      rawLines: bodyRawLines,
      rawRestLines: bodyRawRestLines,
      lineOffsets: bodyLineOffsets,
      lineStarts: computeLineStarts(bodyExpanded),
    };
    // 将子上下文边界置于 `bodyCtx` 之下，防止内层匹配误回落到外层 quote
    floors.push(baseStackLen);
    stack.push(bodyCtx);
    expectedBlockTokensSrc.set(lexer, bodyExpanded);
    try {
      const tokens = parse(bodyExpanded);
      for (const child of tokens) {
        if (child.type !== "list") continue;
        const listStartLine = tokenStartLines.get(child);
        if (listStartLine === undefined) continue;
        const listLines = countConsumedLines(child.raw);
        const restored = bodyRawRestLines
          .slice(listStartLine, listStartLine + listLines)
          .join("\n");
        child.raw = child.raw.endsWith("\n") ? `${restored}\n` : restored;
      }
      return tokens;
    } finally {
      expectedBlockTokensSrc.delete(lexer);
      lastStartBlockContext.delete(tokenizer);
      stack.length = baseStackLen;
      floors.pop();
    }
  };

  const registerPublicRaw = (token: { raw: string }): void => {
    if (publicRaw === token.raw) return;
    let pending = pendingTokenRawRestores.get(tokenizer);
    if (!pending) {
      pending = [];
      pendingTokenRawRestores.set(tokenizer, pending);
    }
    pending.push({ token, publicRaw });
  };

  return {
    matched: true,
    raw,
    openMatch,
    bodyRawRest,
    runBody,
    registerPublicRaw,
  };
}
