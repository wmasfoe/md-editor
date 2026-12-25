import { describe, expect, it, vi } from "vitest";
import { applyMobileFormatting } from "../../src/bridge/editor-formatting.ts";
import type { MarkdownCommand } from "../../src/bridge/contracts.ts";

function ports() {
  return {
    executeFormatting: vi.fn(() => true),
    undo: vi.fn(() => true),
    redo: vi.fn(() => true),
  };
}

describe("native formatting command routing", () => {
  it.each([
    ["bold", "format.bold"],
    ["italic", "format.italic"],
    ["strikethrough", "format.strikethrough"],
    ["inlineCode", "format.inlineCode"],
    ["h1", "format.heading1"],
    ["h2", "format.heading2"],
    ["h3", "format.heading3"],
    ["bulletList", "format.bulletList"],
    ["orderedList", "format.orderedList"],
    ["taskList", "format.taskList"],
    ["quote", "format.blockquote"],
    ["codeBlock", "format.codeBlock"],
  ] as const)("dispatches %s with the standard editor semantics", (native, editor) => {
    const p = ports();
    expect(applyMobileFormatting(p, native)).toBe(true);
    expect(p.executeFormatting).toHaveBeenCalledWith(editor);
    expect(p.executeFormatting).toHaveBeenCalledTimes(1);
  });

  it("preserves the editor outcome and delegates both history actions", () => {
    const p = ports();
    p.executeFormatting.mockReturnValue(false);
    expect(applyMobileFormatting(p, "bold")).toBe(false);
    expect(applyMobileFormatting(p, "undo")).toBe(true);
    expect(applyMobileFormatting(p, "redo")).toBe(true);
    p.undo.mockReturnValue(false);
    expect(applyMobileFormatting(p, "undo")).toBe(false);
    expect(applyMobileFormatting(p, "unknown" as MarkdownCommand)).toBe(false);
    expect(p.executeFormatting).toHaveBeenCalledTimes(1);
    expect(p.redo).toHaveBeenCalledTimes(1);
  });
});
