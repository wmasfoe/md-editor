/**
 * @file proposal-preview.test.ts
 * @description 评审预览的契约：**渲染期不做 diff**、客户端不能把 UI 线程打死、改动不被藏起来。
 *
 * 老实现（`computeLineDiff` 同步 DP + `lines.slice(0, 200)`）在这里会直接失败：
 * 第 900 行的改动既算不动（选区×提议的整张表）也永远看不到。
 */
import { describe, expect, it, vi } from "vitest";
import type { DiffRange } from "../../src/components/history/line-diff";
import {
  buildPreviewPages,
  computeProposalPreview,
  PREVIEW_PAGE_LINES,
} from "../../src/mcp/proposal-preview";

function numberedLines(count: number, label: string): string[] {
  return Array.from({ length: count }, (_, index) => `${label}-${index + 1}`);
}

describe("computeProposalPreview", () => {
  it("原生可用时交给 Rust 的行级 diff，并把两端文本展开成同一份 diff", async () => {
    const runNativeDiff = vi.fn(async (): Promise<readonly DiffRange[]> => [
      { kind: "unchanged", currentLen: 1, snapshotLen: 1 },
      { kind: "removed", currentLen: 1, snapshotLen: 0 },
      { kind: "added", currentLen: 0, snapshotLen: 1 },
      { kind: "unchanged", currentLen: 1, snapshotLen: 1 },
    ]);

    const preview = await computeProposalPreview(
      { original: "a\nb\nc", replacement: "a\nB\nc" },
      { nativeAvailable: () => true, runNativeDiff },
    );

    expect(runNativeDiff).toHaveBeenCalledWith({ original: "a\nb\nc", replacement: "a\nB\nc" });
    if (preview.status !== "ready") throw new Error(`expected ready, got ${preview.status}`);
    expect(preview.additions).toBe(1);
    expect(preview.deletions).toBe(1);
    expect(preview.pages.flatMap((page) => page.lines)).toMatchObject([
      { type: "unchanged", text: "a" },
      { type: "removed", text: "b" },
      { type: "added", text: "B" },
      { type: "unchanged", text: "c" },
    ]);
  });

  it("原生 diff 调用失败时不产出可接受的预览", async () => {
    const preview = await computeProposalPreview(
      { original: "a", replacement: "b" },
      {
        nativeAvailable: () => true,
        runNativeDiff: async () => {
          throw new Error("ipc failed");
        },
      },
    );
    expect(preview.status).toBe("failed");
  });

  it("区间与两端对不上（错位）时判为不可接受，而不是展示错位的预览", async () => {
    const preview = await computeProposalPreview(
      { original: "a\nb\nc", replacement: "a\nB\nc" },
      {
        nativeAvailable: () => true,
        // 谎称两端完全相同：展开出来的行号与文本不再忠实于提议。
        runNativeDiff: async () => [{ kind: "unchanged", currentLen: 3, snapshotLen: 3 }],
      },
    );
    expect(preview.status).toBe("failed");
  });

  it("原生不可用时用有界的浏览器兜底算出同一份差异", async () => {
    const preview = await computeProposalPreview(
      { original: "a\nb\nc", replacement: "a\nB\nc" },
      { nativeAvailable: () => false },
    );
    if (preview.status !== "ready") throw new Error(`expected ready, got ${preview.status}`);
    expect(preview.pages.flatMap((page) => page.lines).map((line) => line.type)).toEqual([
      "unchanged",
      "removed",
      "added",
      "unchanged",
    ]);
  });

  it("浏览器兜底超出有界预算时明确报告 too-large（不在 UI 线程上跑整张 DP 表）", async () => {
    const original = numberedLines(4_000, "old").join("\n");
    const replacement = numberedLines(4_000, "new").join("\n");
    const preview = await computeProposalPreview(
      { original, replacement },
      { nativeAvailable: () => false },
    );
    expect(preview.status).toBe("too-large");
  });

  it("第 200 行之后的改动仍然可以被翻到", async () => {
    const original = numberedLines(900, "line").join("\n");
    const replacement = original.replace("line-900", "edited-900");
    const preview = await computeProposalPreview(
      { original, replacement },
      { nativeAvailable: () => false },
    );
    if (preview.status !== "ready") throw new Error(`expected ready, got ${preview.status}`);

    const changed = preview.pages
      .flatMap((page) => page.lines)
      .filter((line) => line.type !== "unchanged")
      .map((line) => line.text);
    expect(changed).toEqual(["line-900", "edited-900"]);
    // 老实现只渲染 diff 的前 200 行：这一页从 897 行开始，改动本身在页内。
    expect(preview.pages[0].startLine).toBe(897);
    expect(preview.totalLines).toBe(901);
  });
});

describe("buildPreviewPages", () => {
  const unchanged = Array.from({ length: 900 }, (_, index) => ({
    type: "unchanged" as const,
    text: `line-${index + 1}`,
  }));
  const changed = [
    ...unchanged.slice(0, 500),
    { type: "removed" as const, text: "old" },
    { type: "added" as const, text: "new" },
    ...unchanged.slice(500),
  ];

  it("单页行数有硬上限", () => {
    const lines = Array.from({ length: 4_000 }, (_, index) => ({
      type: "removed" as const,
      text: `line-${index + 1}`,
    }));
    const pages = buildPreviewPages(lines);
    expect(pages.length).toBe(Math.ceil(4_000 / PREVIEW_PAGE_LINES));
    for (const page of pages) {
      expect(page.lines.length).toBeLessThanOrEqual(PREVIEW_PAGE_LINES);
    }
    expect(pages.flatMap((page) => page.lines)).toEqual(lines);
  });

  it("页由改动量决定：长段的未改动行不会占满几十页", () => {
    const pages = buildPreviewPages(changed);
    expect(pages).toHaveLength(1);
    expect(pages[0].lines.map((line) => line.type)).toContain("removed");
    expect(pages[0].lines.map((line) => line.type)).toContain("added");
    // 只有差异块附近的上下文，不是把 900 行原文铺一遍。
    expect(pages[0].lines.length).toBeLessThan(10);
  });

  it("行号是整份 diff 里的 1-based 位置，翻页时能对上", () => {
    const lines = Array.from({ length: 600 }, (_, index) => ({
      type: index % 2 === 0 ? ("removed" as const) : ("added" as const),
      text: `line-${index + 1}`,
    }));
    const pages = buildPreviewPages(lines);
    expect(pages[0]).toMatchObject({ startLine: 1, endLine: PREVIEW_PAGE_LINES });
    expect(pages[1]).toMatchObject({
      startLine: PREVIEW_PAGE_LINES + 1,
      endLine: PREVIEW_PAGE_LINES * 2,
    });
  });
});
