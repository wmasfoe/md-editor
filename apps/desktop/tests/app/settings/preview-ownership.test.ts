// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewEventGate } from "../../../src/app/settings/preview-ownership";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("settings preview ownership", () => {
  it("keeps allocating newer editing sequences after reloading the same WebView", async () => {
    vi.stubGlobal("__INKPOINT_SETTINGS_WINDOW_GENERATION__", 42);
    const before = await import("../../../src/app/settings/preview-ownership");
    expect(before.nextPreviewOwnership()).toEqual({ windowGeneration: 42, editingSequence: 1 });
    expect(before.nextPreviewOwnership()).toEqual({ windowGeneration: 42, editingSequence: 2 });
    vi.resetModules();
    const reloaded = await import("../../../src/app/settings/preview-ownership");
    expect(reloaded.nextPreviewOwnership()).toEqual({ windowGeneration: 42, editingSequence: 3 });
  });

  it("orders in-process controllers without touching storage when there is no native generation", async () => {
    const { nextPreviewOwnership } = await import("../../../src/app/settings/preview-ownership");
    const first = nextPreviewOwnership();
    expect(first).toEqual({ windowGeneration: 0, editingSequence: expect.any(Number) });
    expect(nextPreviewOwnership()).toEqual({
      windowGeneration: 0,
      editingSequence: first!.editingSequence + 1,
    });
    expect(sessionStorage.length).toBe(0);
  });

  it("orders editing sessions within a WebView and retains ownership after clearing", () => {
    const decide = createPreviewEventGate();
    const older = {
      sessionId: "z",
      sequence: 8,
      ownership: { windowGeneration: 40, editingSequence: 3 },
    };
    const newer = {
      sessionId: "a",
      sequence: 2,
      ownership: { windowGeneration: 40, editingSequence: 4 },
    };
    expect(decide(newer, false)).toBe("preview");
    expect(decide(older, false)).toBe("ignore");
    expect(decide(older, true)).toBe("ignore");
    expect(decide({ ...newer, sequence: 1 }, true)).toBe("ignore");
    expect(decide({ ...newer, sequence: 3, sessionId: "different" }, false)).toBe("ignore");
    expect(decide({ ...newer, sequence: 3 }, true)).toBe("end");
    expect(decide({ ...newer, sequence: 4 }, false)).toBe("ignore");
    expect(decide({ sessionId: "embedded", sequence: 10 }, false)).toBe("ignore");
    expect(
      decide({ ...older, ownership: { windowGeneration: 39, editingSequence: 100 } }, false),
    ).toBe("ignore");
    expect(decide(older, true)).toBe("ignore");
  });
});
