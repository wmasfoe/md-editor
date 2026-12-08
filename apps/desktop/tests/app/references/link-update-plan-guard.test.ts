/**
 * @file link-update-plan-guard.test.ts
 * @description
 * 计划层「新地址必须解析回目标」守卫的回归测试。
 *
 * 格式化层已经对输出自检（字面 `%XX` 重编 + 解析链路自检），正常情况下不会产出解不回目标的地址；
 * 但计划层还会把原地址的 query/fragment 原样拼回，且未来格式化逻辑可能回归。
 * 守卫是最后一道防线：解不回目标的编辑**不产出**（宁缺毋错）。
 *
 * 为了强制触发守卫，这里用 `vi.mock` 把 `formatReferenceTarget` 替换成
 * 「返回一个解析后指向别处的地址」的坏实现——真实实现下这条路径走不到。
 */
import { describe, expect, it, vi } from "vitest";
import type * as FileSystemModule from "@md-editor/file-system";
import { extractReferenceSource } from "../../../src/app/references/reference-extraction";
import type { ReferenceIndexDocument } from "../../../src/app/references/reference-index";

// 用一个「解不回目标」的格式化实现替换真实实现，强制让守卫兜底。
vi.mock("@md-editor/file-system", async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystemModule>();
  return {
    ...actual,
    formatReferenceTarget: () => "broken-elsewhere.md",
  };
});

import { buildLinkUpdatePlan } from "../../../src/app/references/link-update-plan";

const ROOT = "/ws";

function document(path: string, markdown: string): ReferenceIndexDocument {
  const extraction = extractReferenceSource(markdown);
  return {
    path,
    markdown,
    references: extraction.references,
    referenceLines: extraction.lines,
    referenceOccurrences: extraction.occurrences,
    source: "disk",
  };
}

describe("buildLinkUpdatePlan 新地址解析回目标守卫", () => {
  it("P24 新地址解不回目标时计划里不出现该编辑", () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    try {
      const result = buildLinkUpdatePlan({
        mapping: { kind: "file", from: `${ROOT}/docs/b.md`, to: `${ROOT}/notes/b.md` },
        workspaceRoot: ROOT,
        documents: [document(`${ROOT}/docs/a.md`, "[b](b.md)\n")],
        existingMappedPaths: new Set([`${ROOT}/notes/b.md`]),
      });

      // 坏格式化实现给出的地址解析不到 `notes/b.md`：守卫拦下，计划为空。
      expect(result.edits).toHaveLength(0);
      expect(debugSpy.mock.calls.flat().join(" ")).toContain("无法解析回目标");
    } finally {
      debugSpy.mockRestore();
    }
  });
});
