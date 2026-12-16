import type { Tokenizer, Tokens } from "marked";
import {
  BLANK_LINE_RE,
  pendingTokenRawRestores,
  stripColumnsWithOffset,
  type ResolvedContextSlice,
} from "./commonmark-tab-context.ts";

/**
 * 同线恢复块共享列/行视图与对齐工具：
 * 仅在 `slice.isInlineResume` 为真的非首行且带本层 `>` 标记的物理行上按原绝对列剥离结构基准列，
 * 同时保持原 `src` 消费边界与作者原始 `rawRest` 映射不变。
 */

export interface ResolvedSliceLine {
  readonly rawLine: string;
  readonly rawRest: string;
  readonly colOffset: number;
  readonly hadMarker: boolean;
}

export interface AlignedInlineResumeInput {
  readonly alignedSrc: string;
  readonly alignedLines: readonly string[];
  readonly srcLines: readonly string[];
  readonly removedLens: readonly number[];
}

export type InlineResumeStopPredicate = (
  alignedLine: string,
  prevBlank: boolean,
  isBlank: boolean,
) => boolean;

export function queuePendingTokenRawRestore(
  tokenizer: Tokenizer,
  token: { raw: string },
  publicRaw: string,
): void {
  if (publicRaw === token.raw) return;
  let pending = pendingTokenRawRestores.get(tokenizer);
  if (!pending) {
    pending = [];
    pendingTokenRawRestores.set(tokenizer, pending);
  }
  pending.push({ token, publicRaw });
}

/**
 * 延迟到 flush 时再按 token 当前 raw 映回作者 `rawRest` 行视图：
 * marked 会把后续 `space` 合并的单行换行追加到前一个 token 的 `raw` 上，
 * 落盘时再映射才能保留该行尾换行，使相邻块也与普通 `> ` 引文基线逐字节一致。
 * 当前 raw 已是作者行视图（无引文虚拟空格）时不入队：后续只可能追加兼容的换行。
 */
export function queueDeferredTokenRawRestore(
  tokenizer: Tokenizer,
  token: { raw: string },
  slice: ResolvedContextSlice,
  src: string,
  alignedLines?: readonly string[],
): void {
  const { mappedRaw } = mapRawToAuthorRest(token.raw, slice, src, alignedLines);
  if (mappedRaw === token.raw) return;
  let pending = pendingTokenRawRestores.get(tokenizer);
  if (!pending) {
    pending = [];
    pendingTokenRawRestores.set(tokenizer, pending);
  }
  pending.push({ token, authorRest: { slice, src, alignedLines } });
}

/**
 * 整行消费的块（如嵌套引文）延迟到 flush 再按行数换成 author 行视图，
 * 保留 `space` 合并追加的行尾换行。
 */
export function queueDeferredLineRawRestore(
  tokenizer: Tokenizer,
  token: { raw: string },
  authorLines: readonly string[],
): void {
  let pending = pendingTokenRawRestores.get(tokenizer);
  if (!pending) {
    pending = [];
    pendingTokenRawRestores.set(tokenizer, pending);
  }
  pending.push({ token, authorLines });
}

/**
 * 共享列/行视图：返回切片内第 `relIdx` 行对齐后的 `rawLine`/`colOffset` 与作者原始 `rawRest`。
 * 仅当 `slice.isInlineResume` 为真、非首行（`relIdx >= 1`）且该行确实带本层引用标记时，
 * 才按原绝对列 `lineOffsets` 剥离 `slice.inlineResumeIndentCols` 个结构前导列。
 */
export function resolveSliceLine(
  slice: ResolvedContextSlice,
  relIdx: number,
  fallbackLine = "",
): ResolvedSliceLine {
  if (relIdx === 0) {
    return {
      rawLine: slice.firstRawLine,
      rawRest: slice.firstRawRest,
      colOffset: slice.firstColOffset,
      hadMarker: true,
    };
  }
  const ctxLineIdx = slice.startLine + relIdx;
  const hadMarker = slice.ctx.lineHadMarker ? (slice.ctx.lineHadMarker[ctxLineIdx] ?? true) : true;
  const rawLine = slice.ctx.rawLines[ctxLineIdx] ?? fallbackLine;
  const rawRest = slice.ctx.rawRestLines[ctxLineIdx] ?? fallbackLine;
  const colOffset = slice.ctx.lineOffsets[ctxLineIdx] ?? 0;
  if (!slice.isInlineResume || slice.inlineResumeIndentCols <= 0 || !hadMarker) {
    return { rawLine, rawRest, colOffset, hadMarker };
  }
  const stripped = stripColumnsWithOffset(rawLine, slice.inlineResumeIndentCols, colOffset);
  return {
    rawLine: stripped.line,
    rawRest,
    colOffset: stripped.colOffset,
    hadMarker,
  };
}

/**
 * 共享同线续行对齐视图：仅对 `slice.isInlineResume` 的非首行且带本层 `>` 标记的物理行，
 * 剥离最多 `inlineResumeIndentCols` 个由展开产生的前导空格；遇到 `shouldStop` 边界立即停止。
 */
export function alignInlineResumeInput(
  src: string,
  slice: ResolvedContextSlice,
  shouldStop: InlineResumeStopPredicate,
): AlignedInlineResumeInput | null {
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
    if (shouldStop(aligned, prevBlank, isBlank)) {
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
 * 按移除前缀长度将基于对齐输入消费出的 `raw` 换回原 `src` 消费边界，
 * 确保 `blockTokens` 切片未消费的后续块（如标题、段落、下一个扩展）不错位。
 */
export function mapAlignedRawToSrc(
  alignedRaw: string,
  srcLines: readonly string[],
  removedLens: readonly number[],
): string {
  const rawLines = alignedRaw.split("\n");
  const lastIdx = rawLines.length - 1;
  if (lastIdx === 0) {
    return alignedRaw;
  }
  const lastLineText = rawLines[lastIdx]!;
  // 末尾以 `\n` 结束时未消费下一行任何字符，不可把下一行的 `removedLens[lastIdx]` 误吞进 `raw`
  const lastConsumedLen =
    lastLineText.length === 0 ? 0 : removedLens[lastIdx]! + lastLineText.length;
  return `${srcLines.slice(0, lastIdx).join("\n")}\n${srcLines[lastIdx]!.slice(0, lastConsumedLen)}`;
}

export function runWithAlignedInlineResume<T extends { raw: string }>(
  src: string,
  slice: ResolvedContextSlice | null,
  shouldStop: InlineResumeStopPredicate,
  run: (input: string) => T | undefined,
):
  | {
      readonly token: T;
      readonly aligned: AlignedInlineResumeInput | null;
      readonly alignedRaw: string;
    }
  | undefined {
  const aligned = slice?.isInlineResume ? alignInlineResumeInput(src, slice, shouldStop) : null;
  const token = run(aligned ? aligned.alignedSrc : src);
  if (!token) {
    return undefined;
  }
  const alignedRaw = token.raw;
  if (aligned) {
    token.raw = mapAlignedRawToSrc(alignedRaw, aligned.srcLines, aligned.removedLens);
  }
  return { token, aligned, alignedRaw };
}

/**
 * 将块消费的 `raw`（lexer 使用的 expanded 坐标）按行数与最后一行未消费尾部长度映回
 * `resolveSliceLine(...).rawRest`：剥离引文虚拟空格，并保留 `> 空格+TAB` 续行中的真实 Tab。
 * 同线恢复起点本身与恢复点之后的后续块共用本函数。
 */
export function mapRawToAuthorRest(
  consumedRaw: string,
  slice: ResolvedContextSlice,
  src: string,
  alignedLines?: readonly string[],
  startRelLine = 0,
): { readonly mappedRaw: string; readonly consumedLineCount: number } {
  if (consumedRaw.length === 0) {
    return { mappedRaw: "", consumedLineCount: 0 };
  }
  const endsWithNewline = consumedRaw.endsWith("\n");
  const rawLines = endsWithNewline ? consumedRaw.slice(0, -1).split("\n") : consumedRaw.split("\n");
  const lineCount = rawLines.length;
  const mappedLines: string[] = [];

  for (let rel = 0; rel < lineCount; rel += 1) {
    const lineIdx = startRelLine + rel;
    const authorLine = resolveSliceLine(slice, lineIdx, rawLines[rel]!).rawRest;
    if (rel === lineCount - 1 && !endsWithNewline) {
      const refLine =
        (alignedLines ? alignedLines[lineIdx] : getLineAt(src, lineIdx)) ?? rawLines[rel]!;
      const trimmedTail = Math.max(0, refLine.length - rawLines[rel]!.length);
      mappedLines.push(
        trimmedTail > 0 && trimmedTail <= authorLine.length
          ? authorLine.slice(0, authorLine.length - trimmedTail)
          : authorLine,
      );
    } else {
      mappedLines.push(authorLine);
    }
  }

  return {
    mappedRaw: endsWithNewline ? `${mappedLines.join("\n")}\n` : mappedLines.join("\n"),
    consumedLineCount: lineCount,
  };
}

/**
 * 将逐个 `list_item.raw` 映回剥离引文标记后的作者源码（`firstRawRest` / `rawRestLines`）：
 * 避免 `>TAB` 虚拟空格泄漏到 `list_item.raw`，同时保留 `> 空格+TAB` 续行中的真实前导 Tab。
 */
export function restoreAuthorListItemRaws(
  items: Tokens.ListItem[],
  slice: ResolvedContextSlice,
  src: string,
  alignedLines?: readonly string[],
): void {
  let curLine = 0;
  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx]!;
    const { mappedRaw, consumedLineCount } = mapRawToAuthorRest(
      item.raw,
      slice,
      src,
      alignedLines,
      curLine,
    );
    item.raw = mappedRaw;
    curLine += consumedLineCount;
  }
}
