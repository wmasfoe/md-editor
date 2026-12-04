/**
 * @file diff-preview.test.ts
 * @description 冲突审阅差异预览的**有界性**与**改动优先**契约。
 *
 * 回归的老行为：窗口在渲染体里直接调无上限的 `computeLineDiff`，并只截取前 200 行。
 * 于是「对方整体重写了这篇」既会阻塞主线程（O(n×m) 全矩阵），又可能把第 200 行之后的
 * 真实改动整段藏起来。这里钉住两条：超出回退预算就不算；截断时优先展示改动块，并给出
 * 准确的未展示差异行数。
 */

import { describe, expect, it } from "vitest";
import { computeLineDiff, lineDiffMatrixCells } from "../../../src/components/history/line-diff.ts";
import {
  MAX_FALLBACK_DIFF_CELLS,
  MAX_PREVIEW_LINES,
  buildDiffPreview,
  countTextLines,
  loadDiffPreview,
} from "../../../src/components/history/diff-preview.ts";

function numberedLines(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
}

describe("lineDiffMatrixCells", () => {
  it("measures only the middle section that the LCS matrix actually compares", () => {
    const current = ["same-a", "same-b", "left", "same-c"].join("\n");
    const snapshot = ["same-a", "same-b", "right", "same-c"].join("\n");

    // 公共前后缀被剥离，只剩 1 × 1 的中间区间。
    expect(lineDiffMatrixCells(current, snapshot)).toBe(1);
  });

  it("equals the middle product for texts without a common prefix or suffix", () => {
    expect(
      lineDiffMatrixCells(numberedLines("a", 10).join("\n"), numberedLines("b", 5).join("\n")),
    ).toBe(50);
  });
});

describe("buildDiffPreview", () => {
  it("keeps changed hunks beyond the old first-200-lines window visible", () => {
    const diskLines = numberedLines("line-", 260);
    const draftLines = [...diskLines];
    diskLines[240] = "disk-only";
    draftLines[240] = "draft-only";

    const result = computeLineDiff(diskLines.join("\n"), draftLines.join("\n"));
    // 老行为：`lines.slice(0, 200)` —— 改动在第 241 行，一个字也看不到。
    const legacyVisible = result.lines.slice(0, MAX_PREVIEW_LINES);
    expect(legacyVisible.some((line) => line.text === "draft-only")).toBe(false);

    const preview = buildDiffPreview(result);
    expect(preview.lines.some((line) => line.type === "added" && line.text === "draft-only")).toBe(
      true,
    );
    expect(preview.lines.some((line) => line.type === "removed" && line.text === "disk-only")).toBe(
      true,
    );
    // 改动行前后的上下文仍然保留：用户看得到它落在哪一段。
    expect(preview.lines.some((line) => line.text === "line-239")).toBe(true);
    expect(preview.changedLines).toBe(2);
    expect(preview.hiddenChangedLines).toBe(0);
  });

  it("reports the exact number of differing lines it did not show", () => {
    const diskLines = numberedLines("disk-", 400);
    const draftLines = numberedLines("draft-", 400);
    const result = computeLineDiff(diskLines.join("\n"), draftLines.join("\n"));
    expect(result.additions + result.deletions).toBe(800);

    const preview = buildDiffPreview(result);
    const shownChanged = preview.lines.filter((line) => line.type !== "unchanged").length;

    expect(preview.lines.length).toBeLessThanOrEqual(MAX_PREVIEW_LINES);
    expect(preview.changedLines).toBe(800);
    expect(preview.hiddenChangedLines).toBe(800 - shownChanged);
    expect(preview.hiddenChangedLines).toBeGreaterThan(0);
  });

  it("never invents differences for identical texts", () => {
    const text = numberedLines("same-", 5).join("\n");
    const preview = buildDiffPreview(computeLineDiff(text, text));

    expect(preview.changedLines).toBe(0);
    expect(preview.hiddenChangedLines).toBe(0);
    expect(preview.lines.every((line) => line.type === "unchanged")).toBe(true);
  });
});

describe("loadDiffPreview", () => {
  it("loads a bounded preview for ordinary conflicts", async () => {
    const outcome = await loadDiffPreview("a\nb\n", "a\nc\n");

    expect(outcome.status).toBe("ready");
    if (outcome.status !== "ready") throw new Error("expected a ready preview");
    expect(outcome.preview.lines.map((line) => [line.type, line.text])).toEqual([
      ["unchanged", "a"],
      ["removed", "b"],
      ["added", "c"],
      ["unchanged", ""],
    ]);
  });

  it("refuses to build the unbounded matrix and reports the sizes instead", async () => {
    // 两侧全不相同（「对方整体重写」）：剥离不了前后缀，矩阵就是 2000 × 2000。
    const disk = numberedLines("disk-", 2000).join("\n");
    const draft = numberedLines("draft-", 2000).join("\n");
    expect(lineDiffMatrixCells(disk, draft)).toBeGreaterThan(MAX_FALLBACK_DIFF_CELLS);

    const outcome = await loadDiffPreview(disk, draft);

    expect(outcome).toEqual({ status: "too-large", diskLines: 2000, draftLines: 2000 });
  });
});

describe("countTextLines", () => {
  it("counts like the diff splitter does", () => {
    expect(countTextLines("")).toBe(0);
    expect(countTextLines("a")).toBe(1);
    expect(countTextLines("a\nb\n")).toBe(3);
    expect(countTextLines("a\r\nb")).toBe(2);
  });
});
