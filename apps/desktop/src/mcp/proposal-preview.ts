/**
 * @file proposal-preview.ts
 * @description MCP 替换评审的 **diff 预览计算**：不在渲染期做 diff，也不让客户端决定 UI 线程的代价。
 *
 * 输入两头都不受对话框约束：`original` 是授权选区的原文（读取路径对选区长没有上限），
 * `replacement` 由 MCP 客户端给出（上限 200k 字符）。所以这里：
 * - 有原生能力时复用 Rust 的 `diff_history_lines`（真 Patience diff，跑在 UI 线程外，与
 *   版本历史面板同一实现），只把压缩后的行区间送回 JS，再在本地展开；
 * - 原生不可用（Web 预览 / 测试）时退回浏览器 LCS，但先按 DP 规模设上限：超出就不在
 *   UI 线程上算，而是明确报告「无法预览」，由对话框拒绝接受（绝不让用户盲接受）；
 * - 产出按「差异块 + 上下文」切好的页：单页行数有上限，**所有改动行都落在某一页上**，
 *   200 行之后的改动同样可以被翻到，而不是被静默截断；
 * - 最后把 diff 重新拼回原文与提议逐行比对：拼不回去就说明预览不忠实，此时报告失败，
 *   而不是让用户基于一份错的预览点「接受」。
 *
 * 预览只是评审依据，不是落地依据：接受时仍由编辑器端口按文档代际/版本/原文复核。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  computeLineDiff,
  materializeLineDiff,
  type DiffLine,
  type DiffRange,
  type DiffResult,
} from "../components/history/line-diff";

/** 单页最多渲染的 diff 行数：一页之外的改动靠翻页看，不靠截断。 */
export const PREVIEW_PAGE_LINES = 200;

/** 每个差异块前后保留的未改动行数（上下文）。 */
export const PREVIEW_HUNK_CONTEXT = 3;

/**
 * 浏览器 LCS 兜底的 DP 上限（两端行数乘积）。
 *
 * 一个单元格是一步 `O(1)` 比较：1M 个单元格仍是一次可接受的同步计算，而 4000×4000
 * 就是 1600 万步、足以把主线程卡住几秒，正是这条路径要避免的。
 */
const MAX_FALLBACK_CELLS = 1_000_000;

export interface ProposalPreviewInput {
  readonly original: string;
  readonly replacement: string;
}

/** 一页预览：`startLine`/`endLine` 是整份 diff 里的 1-based 行号（含两端）。 */
export interface ProposalPreviewPage {
  readonly lines: readonly DiffLine[];
  readonly startLine: number;
  readonly endLine: number;
}

export type ProposalPreview =
  | {
      readonly status: "ready";
      readonly pages: readonly ProposalPreviewPage[];
      readonly additions: number;
      readonly deletions: number;
      readonly totalLines: number;
    }
  /** 折叠前就无法忠实、有界地展示（只在浏览器兜底路径出现）：不应允许接受。 */
  | { readonly status: "too-large" }
  /** 原生 diff 调用失败：同样不应允许接受。 */
  | { readonly status: "failed" };

/** 原生行级 diff 的运行器：契约与 `history_diff::diff_history_lines` 一致。 */
export type NativeLineDiffRunner = (input: ProposalPreviewInput) => Promise<readonly DiffRange[]>;

export interface ProposalPreviewDeps {
  /** 原生 diff 是否可用；默认按 Tauri 环境判断。 */
  readonly nativeAvailable?: () => boolean;
  readonly runNativeDiff?: NativeLineDiffRunner;
}

const defaultNativeDiff: NativeLineDiffRunner = ({ original, replacement }) =>
  invoke<DiffRange[]>("diff_history_lines", {
    currentText: original,
    snapshotText: replacement,
  });

function lineCount(text: string): number {
  return text === "" ? 0 : text.split(/\r?\n/u).length;
}

function splitLines(text: string): readonly string[] {
  return text === "" ? [] : text.split(/\r?\n/u);
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * 只有「把 diff 重新拼回两端」能逐行恢复原文与提议，才算忠实。
 *
 * `materializeLineDiff` 是根据区间从原文/提议里取行的，所以区间一旦错位，展开出来的
 * 文本就不再是你真正要落地的东西——用户会基于一份错的预览点「接受」。
 * 这里用 O(n) 的重建校验把它变成不可接受，而不是相信区间。
 */
function representsBothSides(diff: DiffResult, input: ProposalPreviewInput): boolean {
  const fromOriginal: string[] = [];
  const fromReplacement: string[] = [];
  for (const line of diff.lines) {
    if (line.type !== "added") fromOriginal.push(line.text);
    if (line.type !== "removed") fromReplacement.push(line.text);
  }
  return (
    sameLines(fromOriginal, splitLines(input.original)) &&
    sameLines(fromReplacement, splitLines(input.replacement))
  );
}

function fallbackWithinBudget(input: ProposalPreviewInput): boolean {
  return lineCount(input.original) * lineCount(input.replacement) <= MAX_FALLBACK_CELLS;
}

function pageFor(lines: readonly DiffLine[], start: number, end: number): ProposalPreviewPage {
  return { lines: lines.slice(start, end), startLine: start + 1, endLine: end };
}

/**
 * 把整份 diff 切成可翻阅的页。
 *
 * 规则：以每个差异块为中心保留 `PREVIEW_HUNK_CONTEXT` 行上下文，重叠或相邻的块合并；
 * 合并后的块若超过 `PREVIEW_PAGE_LINES` 就继续切页。长段的未改动行不会占页（它们在
 * 两个差异之间，没有评审价值），因此页数由**改动量**决定，而不是选区行数。
 */
export function buildPreviewPages(lines: readonly DiffLine[]): readonly ProposalPreviewPage[] {
  const pages: ProposalPreviewPage[] = [];

  const pushRange = (from: number, to: number): void => {
    for (let start = from; start < to; start += PREVIEW_PAGE_LINES) {
      pages.push(pageFor(lines, start, Math.min(start + PREVIEW_PAGE_LINES, to)));
    }
  };

  let hunkStart = -1;
  let hunkEnd = -1;
  const flushHunk = (): void => {
    if (hunkStart < 0) return;
    pushRange(hunkStart, hunkEnd);
    hunkStart = -1;
    hunkEnd = -1;
  };

  lines.forEach((line, index) => {
    if (line.type === "unchanged") return;
    const start = Math.max(0, index - PREVIEW_HUNK_CONTEXT);
    const end = Math.min(lines.length, index + PREVIEW_HUNK_CONTEXT + 1);
    if (hunkStart < 0) {
      hunkStart = start;
      hunkEnd = end;
      return;
    }
    if (start <= hunkEnd) {
      hunkEnd = Math.max(hunkEnd, end);
      return;
    }
    flushHunk();
    hunkStart = start;
    hunkEnd = end;
  });
  flushHunk();

  // 防御：入口已拦下 no-changes，但预览永远至少返回一页，调用方不必处理「零页」。
  if (pages.length === 0) {
    pages.push(pageFor(lines, 0, Math.min(lines.length, PREVIEW_PAGE_LINES)));
  }
  return pages;
}

/** 计算一次评审预览。不抛错：所有失败都映射成可判定的结局。 */
export async function computeProposalPreview(
  input: ProposalPreviewInput,
  deps: ProposalPreviewDeps = {},
): Promise<ProposalPreview> {
  const nativeAvailable = deps.nativeAvailable ?? isTauri;
  let diff: DiffResult;
  if (nativeAvailable()) {
    try {
      const ranges = await (deps.runNativeDiff ?? defaultNativeDiff)(input);
      diff = materializeLineDiff(input.original, input.replacement, ranges);
    } catch {
      return { status: "failed" };
    }
  } else {
    if (!fallbackWithinBudget(input)) return { status: "too-large" };
    diff = computeLineDiff(input.original, input.replacement);
  }
  if (!representsBothSides(diff, input)) return { status: "failed" };
  return {
    status: "ready",
    pages: buildPreviewPages(diff.lines),
    additions: diff.additions,
    deletions: diff.deletions,
    totalLines: diff.lines.length,
  };
}
