/**
 * @file diff-preview.ts
 * @description 冲突审阅窗口的**有界差异预览**。
 *
 * 为什么要有界：审阅窗口出现的时刻，恰好也是「两篇文本差异巨大、core 判定
 * `merge-unavailable` 退回人工审阅」的时刻。历史抽屉的行级 diff 实现是 O(n×m) 的
 * LCS，在渲染体里直接调用它意味着「用户最需要做决定时窗口反而卡住」。
 *
 * 因此这里：
 * - 优先用原生 `diff_history_lines`（Rust 侧 Patience diff，跑在 blocking 线程池上），
 *   主线程只做结果展开；
 * - 原生不可用（旧后端 / IPC 失败）时退回浏览器 LCS，但**先做矩阵预算检查**：
 *   超出预算就不进主线程矩阵，改为如实说明「太大，无法预览」；
 * - 预览按**改动块优先**挑选：先展示真正改过的行（含第 200 行之后的改动）及其上下文，
 *   截断时给出准确的「还有多少差异行没显示」，而不是只截前 200 行。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  computeLineDiff,
  lineDiffMatrixCells,
  materializeLineDiff,
  type DiffLine,
  type DiffRange,
  type DiffResult,
} from "./line-diff";

/** 预览最多渲染的行数（含改动行前后的上下文）。 */
export const MAX_PREVIEW_LINES = 200;

/** 每个改动块前后保留的未变上下文行数。 */
const PREVIEW_CONTEXT_LINES = 2;

/**
 * 浏览器 LCS 回退的矩阵上限（单元格数）。
 *
 * 与 `@md-editor/core` 安全合并阈值同量级：超过这个规模，主线程矩阵会让窗口卡住，
 * 而「不预览」比「卡住不响应」诚实。
 */
export const MAX_FALLBACK_DIFF_CELLS = 1_000_000;

/** 有界预览：行数受限，但差异行的总数与未展示数都是准确的。 */
export interface DiffPreview {
  readonly lines: readonly DiffLine[];
  /** 两侧文本的差异行总数（新增 + 删除）。 */
  readonly changedLines: number;
  /** 未在预览里展示的差异行数。 */
  readonly hiddenChangedLines: number;
}

export type DiffPreviewOutcome =
  | { readonly status: "ready"; readonly preview: DiffPreview }
  /** 超出回退预算：如实说明规模，不做主线程矩阵。 */
  | { readonly status: "too-large"; readonly diskLines: number; readonly draftLines: number };

/** 换行风格的计数与 diff 的切分口径一致（空文本算 0 行）。 */
export function countTextLines(text: string): number {
  return text ? text.split(/\r?\n/).length : 0;
}

/**
 * 计算「磁盘版本 ↔ 当前草稿」的行级预览。
 *
 * @param diskMarkdown 磁盘当前内容（预览里以 `−` 呈现）
 * @param draftMarkdown 当前草稿（预览里以 `+` 呈现）
 */
export async function loadDiffPreview(
  diskMarkdown: string,
  draftMarkdown: string,
): Promise<DiffPreviewOutcome> {
  const result = await computeDiffResult(diskMarkdown, draftMarkdown);
  if (result === null) {
    return {
      status: "too-large",
      diskLines: countTextLines(diskMarkdown),
      draftLines: countTextLines(draftMarkdown),
    };
  }
  return { status: "ready", preview: buildDiffPreview(result) };
}

/**
 * 把完整的 diff 结果裁成**改动优先**的预览。
 *
 * 纯函数：预览之外的（行数、差异数）全部来自结果本身，不重新猜测文本。
 */
export function buildDiffPreview(
  result: DiffResult,
  limit: number = MAX_PREVIEW_LINES,
): DiffPreview {
  const allLines = result.lines;
  const changedIndices = new Set<number>();
  allLines.forEach((line, index) => {
    if (line.type !== "unchanged") changedIndices.add(index);
  });

  if (changedIndices.size === 0) {
    return { lines: allLines.slice(0, Math.max(1, limit)), changedLines: 0, hiddenChangedLines: 0 };
  }

  // 改动行优先，并且每个改动块前后带上少量未变上下文：用户看得到改动落在哪一段。
  const selected = new Set<number>();
  for (const index of changedIndices) {
    const start = Math.max(0, index - PREVIEW_CONTEXT_LINES);
    const end = Math.min(allLines.length - 1, index + PREVIEW_CONTEXT_LINES);
    for (let cursor = start; cursor <= end; cursor++) selected.add(cursor);
  }
  const ordered = [...selected].toSorted((left, right) => left - right);
  const shownIndices = ordered.slice(0, Math.max(1, limit));
  const shown = new Set(shownIndices);

  let shownChangedLines = 0;
  for (const index of changedIndices) {
    if (shown.has(index)) shownChangedLines++;
  }

  return {
    lines: shownIndices.map((index) => allLines[index]!),
    changedLines: changedIndices.size,
    hiddenChangedLines: changedIndices.size - shownChangedLines,
  };
}

/** `null` = 超出回退预算，拒绝计算。 */
async function computeDiffResult(
  diskMarkdown: string,
  draftMarkdown: string,
): Promise<DiffResult | null> {
  if (isTauri()) {
    try {
      const ranges = await invoke<DiffRange[]>("diff_history_lines", {
        currentText: diskMarkdown,
        snapshotText: draftMarkdown,
      });
      return materializeLineDiff(diskMarkdown, draftMarkdown, ranges);
    } catch (error) {
      // 原生命令不可用（旧版本后端 / IPC 失败）：退回浏览器 LCS，而不是把「算不出差异」
      // 交给用户；但回退必须自带预算，见下。
      console.debug("[diff-preview] native line diff unavailable, using bounded fallback:", error);
    }
  }
  if (lineDiffMatrixCells(diskMarkdown, draftMarkdown) > MAX_FALLBACK_DIFF_CELLS) {
    return null;
  }
  return computeLineDiff(diskMarkdown, draftMarkdown);
}
