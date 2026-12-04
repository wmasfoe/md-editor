/**
 * @file cjk-typography-preview.ts
 * @description 把排版计划的 `edits` 翻成可渲染的 hunk 预览（行级 − 原文 / + 调整后）。
 *
 * ## 为什么不复用 `history/line-diff.ts` 的 LCS
 *
 * 计划已经**逐条**知道改了哪里（`plan.edits`，含原文与位移），再跑一次全文最长公共子序列
 * 既慢（O(n·m)，长选区会卡主线程）又丢信息：旧实现切的是「前 200 行」，改动落在第 250 行时
 * 预览里**一处都看不见**，用户却照样能点「应用」。这里以 `plan.edits` 为唯一事实来源：
 *
 * 1. 改动行 = 每条编辑 `from` 所在的原文行（选区相对 1-based 行号）；
 * 2. 每行的「调整后」文本从权威的 `plan.updated` 按编辑位移映射出来，不重跑排版规则；
 * 3. 只渲染 hunk（改动行 ± 上下文），并按行分页 —— DOM 行数有上限，改动再多也能逐页看完。
 *
 * ## 何时拒绝预览
 *
 * 计划自相矛盾（编辑越界、`source` 与选区原文对不上，或一条编辑跨行）时不猜：
 * 返回 `null`，由对话框禁用「应用」并说明原因 —— 预览展示不出来时不允许改文档。
 */

import type { CjkTypographyPlan } from "@md-editor/editor";

/** 预览行：`removed` / `added` 成对出现在改动行，`unchanged` 是 hunk 的上下文行。 */
export type CjkTypographyPreviewRowKind = "added" | "removed" | "unchanged";

export interface CjkTypographyPreviewRow {
  readonly kind: CjkTypographyPreviewRowKind;
  readonly text: string;
  /** 原文侧 1-based 行号（选区相对，不是整篇文档行号）。 */
  readonly lineNumber: number;
}

export interface CjkTypographyPreview {
  readonly rows: readonly CjkTypographyPreviewRow[];
  /** 全部改动行数（原文侧行数）；与分页、hunk 上下文无关。 */
  readonly changedLineCount: number;
}

export interface CjkTypographyPreviewPage {
  readonly rows: readonly CjkTypographyPreviewRow[];
  readonly pageIndex: number;
  readonly pageCount: number;
  /** 本页第一行/最后一行在选区内的 1-based 行号；没有行时为 null。 */
  readonly firstLineNumber: number | null;
  readonly lastLineNumber: number | null;
}

/** hunk 上下文行数：改动行前后各保留几行原文，让用户看清改动的落点。 */
export const CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES = 2;

/** 每页最多渲染的行数：分页而不是截断，改动再多也能逐页看完。 */
export const CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE = 200;

/** 原文行在 `plan.original` 里的半开区间（不含行尾换行符）。 */
interface SourceLine {
  readonly start: number;
  readonly end: number;
}

/** 选区相对坐标下的一条编辑（`plan.edits` 用的是整篇文档坐标）。 */
interface RelativeEdit {
  readonly from: number;
  readonly to: number;
  /** 插入文本长度减被替换长度：用于把原文位移映射到 `plan.updated`。 */
  readonly delta: number;
}

function splitSourceLines(text: string): readonly SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index === text.length || text[index] === "\n") {
      const end = index > start && text[index - 1] === "\r" ? index - 1 : index;
      lines.push({ start, end });
      start = index + 1;
    }
  }
  return lines;
}

/**
 * 校验并换算编辑坐标。
 *
 * 任何一条编辑与选区原文不符就返回 null：宁可让用户重跑命令，也不把「预览里看不到的改动」
 * 应用出去（对话框据此禁用「应用」）。
 */
function toRelativeEdits(plan: CjkTypographyPlan): readonly RelativeEdit[] | null {
  const edits: RelativeEdit[] = [];
  let previousFrom = -1;
  for (const edit of plan.edits) {
    const from = edit.from - plan.target.from;
    const to = edit.to - plan.target.from;
    if (from < previousFrom || from < 0 || to < from || to > plan.original.length) {
      return null;
    }
    // 行级预览按行切分，跨行编辑无法用一行表达；排版规则本身只做行内替换，跨行即异常。
    if (edit.source.includes("\n") || plan.original.slice(from, to) !== edit.source) {
      return null;
    }
    edits.push({ from, to, delta: edit.insert.length - (to - from) });
    previousFrom = from;
  }
  // 计划没有编辑就没有可确认的内容。
  if (edits.length === 0) {
    return null;
  }
  return edits;
}

/** 最后一个 `end <= position` 的下标（`ends` 必须非递减），没有则 -1。 */
function lastIndexAtOrBefore(ends: readonly number[], position: number): number {
  let low = 0;
  let high = ends.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (ends[middle]! <= position) {
      found = middle;
      low = middle + 1;
      continue;
    }
    high = middle - 1;
  }
  return found;
}

/** 原文位置之前（含该位置结束的编辑）累计的位移。 */
function deltaBefore(
  edits: readonly RelativeEdit[],
  ends: readonly number[],
  deltas: readonly number[],
  position: number,
): number {
  const index = lastIndexAtOrBefore(ends, position);
  return index < 0 ? 0 : deltas[index]!;
}

function lineIndexOf(starts: readonly number[], position: number): number {
  return Math.max(0, lastIndexAtOrBefore(starts, position));
}

/**
 * 生成 hunk 预览。
 *
 * 返回 null 表示「这份计划无法如实预览」：调用方必须禁用应用，而不是渲染一个空 diff 了事。
 */
export function buildCjkTypographyPreview(plan: CjkTypographyPlan): CjkTypographyPreview | null {
  const edits = toRelativeEdits(plan);
  if (edits === null) {
    return null;
  }

  const lines = splitSourceLines(plan.original);
  const starts = lines.map((line) => line.start);
  const ends = edits.map((edit) => edit.to);
  const deltas: number[] = [];
  let accumulated = 0;
  for (const edit of edits) {
    accumulated += edit.delta;
    deltas.push(accumulated);
  }

  /** 每条编辑落在哪一行：插入点 / 被替换字符的起始行。 */
  const changedLines = new Set<number>();
  for (const edit of edits) {
    changedLines.add(lineIndexOf(starts, edit.from));
  }
  const changed = [...changedLines].toSorted((left, right) => left - right);

  const updated = plan.updated;
  const rows: CjkTypographyPreviewRow[] = [];
  const pushLine = (lineIndex: number): void => {
    const line = lines[lineIndex]!;
    const lineNumber = lineIndex + 1;
    const text = plan.original.slice(line.start, line.end);
    if (!changedLines.has(lineIndex)) {
      rows.push({ kind: "unchanged", text, lineNumber });
      return;
    }
    const updatedStart = line.start + deltaBefore(edits, ends, deltas, line.start);
    const updatedEnd = line.end + deltaBefore(edits, ends, deltas, line.end);
    rows.push({ kind: "removed", text, lineNumber });
    rows.push({ kind: "added", text: updated.slice(updatedStart, updatedEnd), lineNumber });
  };

  // 相邻改动共用一个 hunk：窗口间只隔不超过 2×上下文行时合并，避免碎片化。
  const mergeGap = CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES * 2 + 1;
  let cursor = 0;
  while (cursor < changed.length) {
    const first = changed[cursor]!;
    let last = first;
    cursor += 1;
    while (cursor < changed.length && changed[cursor]! - last <= mergeGap) {
      last = changed[cursor]!;
      cursor += 1;
    }
    const from = Math.max(0, first - CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES);
    const to = Math.min(lines.length - 1, last + CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES);
    for (let lineIndex = from; lineIndex <= to; lineIndex += 1) {
      pushLine(lineIndex);
    }
  }

  return { rows, changedLineCount: changed.length };
}

/** 预览页数（至少 1 页，便于对话框直接显示「第 1 / 1 页」）。 */
export function cjkTypographyPreviewPageCount(preview: CjkTypographyPreview): number {
  return Math.max(1, Math.ceil(preview.rows.length / CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE));
}

/** 取一页行（页码越界时钳到最近的有效页，不抛错）。 */
export function readCjkTypographyPreviewPage(
  preview: CjkTypographyPreview,
  pageIndex: number,
): CjkTypographyPreviewPage {
  const pageCount = cjkTypographyPreviewPageCount(preview);
  const index = Math.max(0, Math.min(pageIndex, pageCount - 1));
  const start = index * CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE;
  const rows = preview.rows.slice(start, start + CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE);
  return {
    rows,
    pageIndex: index,
    pageCount,
    firstLineNumber: rows[0]?.lineNumber ?? null,
    lastLineNumber: rows[rows.length - 1]?.lineNumber ?? null,
  };
}
