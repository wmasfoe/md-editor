/**
 * @file selection-replacement.test.ts
 * @description `applySelectionReplacement` 契约：过期拒绝、组合输入推迟、单步撤销。
 *
 * 这是 MCP 桥（`submit_selection_replacement`）落地路径的唯一改动入口，因此逐条钉住：
 * 版本 / 范围 / 原文三道闸任一不符都不许改文档；落地必须是**一次**撤销可回退的独立历史。
 */
import { describe, expect, it } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { createRendererTestHarness, type RendererTestHarness } from "../../src/testing.ts";

interface Harness {
  readonly harness: RendererTestHarness;
  readonly changes: string[];
}

function createHarness(markdown: string): Harness {
  const document = createDocumentState({ markdown });
  const changes: string[] = [];
  const harness = createRendererTestHarness({
    initialSnapshot: document.getSnapshot(),
    onEditorChange(change) {
      changes.push(change.markdown);
      document.applyEditorChange(change.markdown, change.origin);
    },
    onQueuedExternalEditReady() {},
    onQueuedExternalEditCancelled() {},
  });
  return { harness, changes };
}

function currentVersions(harness: RendererTestHarness) {
  const probe = harness.probe();
  return {
    clientId: harness.renderer.clientId,
    documentGeneration: probe.documentGeneration,
    contentRevision: probe.contentRevision,
  };
}

describe("applySelectionReplacement", () => {
  it("在依据仍然有效时替换选区，并把一次替换记录成一步历史", () => {
    const { harness, changes } = createHarness("alpha beta gamma\n");
    const versions = currentVersions(harness);

    const result = harness.renderer.applySelectionReplacement({
      ...versions,
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
    });

    expect(result).toEqual({ status: "applied", from: 6, to: 10, insertedLength: 4 });
    expect(changes.at(-1)).toBe("alpha BETA gamma\n");
  });

  it("版本过期时拒绝落地且不改文档", () => {
    const { harness, changes } = createHarness("alpha beta gamma\n");
    const versions = currentVersions(harness);

    const result = harness.renderer.applySelectionReplacement({
      clientId: versions.clientId,
      documentGeneration: versions.documentGeneration,
      contentRevision: versions.contentRevision + 1,
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
    });

    expect(result).toEqual({ status: "stale", reason: "document" });
    expect(changes).toHaveLength(0);
  });

  it("原文不匹配时拒绝落地（别处已改过同一段文本）", () => {
    const { harness, changes } = createHarness("alpha beta gamma\n");
    const versions = currentVersions(harness);

    const result = harness.renderer.applySelectionReplacement({
      ...versions,
      from: 6,
      to: 10,
      originalText: "beto",
      replacement: "BETA",
    });

    expect(result).toEqual({ status: "stale", reason: "original-text" });
    expect(changes).toHaveLength(0);
  });

  it("范围越界时拒绝落地", () => {
    const { harness, changes } = createHarness("alpha\n");
    const versions = currentVersions(harness);

    const result = harness.renderer.applySelectionReplacement({
      ...versions,
      from: 2,
      to: 999,
      originalText: "pha",
      replacement: "PHA",
    });

    expect(result).toEqual({ status: "stale", reason: "selection" });
    expect(changes).toHaveLength(0);
  });

  it("组合输入（IME）进行中推迟落地，不打断上屏", () => {
    const { harness, changes } = createHarness("alpha beta gamma\n");
    const versions = currentVersions(harness);
    harness.startComposition();

    const result = harness.renderer.applySelectionReplacement({
      ...versions,
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
    });

    expect(result).toEqual({ status: "composing" });
    expect(changes).toHaveLength(0);
  });

  it("紧邻的用户输入不会被一起撤销：一次撤销只回退替换本身", () => {
    const { harness, changes } = createHarness("alpha beta gamma\n");
    // 先制造一次真实的相邻用户输入历史，再回到原文本作为“替换前”状态。
    // （同文本替换现在按无正文变化处理、不再发布 change，不能再用它充当历史锚点。）
    harness.replaceAsUser("alpha beta gamma!\n");
    harness.replaceAsUser("alpha beta gamma\n");
    const typed = changes.at(-1);
    expect(typed).toBe("alpha beta gamma\n");
    const versions = currentVersions(harness);

    expect(
      harness.renderer.applySelectionReplacement({
        ...versions,
        from: 6,
        to: 10,
        originalText: "beta",
        replacement: "BETA",
      }).status,
    ).toBe("applied");
    expect(changes.at(-1)).toBe("alpha BETA gamma\n");

    expect(harness.undo()).toBe(true);
    expect(changes.at(-1)).toBe(typed);
    expect(changes.at(-1)).toBe("alpha beta gamma\n");
  });
});
