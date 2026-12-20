import { describe, expect, it } from "vitest";
import { createInitialDictationState, mergeDictationState } from "../../src/dictation/view-state";

describe("dictation view state", () => {
  it("starts idle with unknown permission and the configured locale", () => {
    const state = createInitialDictationState({ locale: "en-US", enabled: true });
    expect(state).toMatchObject({
      phase: "idle",
      permissionStatus: "unknown",
      permissionErrorCode: null,
      locale: "en-US",
      enabled: true,
      partial: "",
      level: 0,
      errorCode: null,
      caretRect: null,
    });
  });

  it("reports no change for patches that keep every observable field identical", () => {
    const state = createInitialDictationState({ locale: "zh-CN", enabled: false });
    expect(mergeDictationState(state, { level: 0, partial: "" }).changed).toBe(false);
  });

  it("reports a change for every observable field, including level and caret", () => {
    const state = createInitialDictationState({ locale: "zh-CN", enabled: false });
    const patches = [
      { phase: "listening" as const },
      { permissionStatus: "ready" as const },
      { permissionErrorCode: "failed" as const },
      { locale: "en-US" as const },
      { enabled: true },
      { partial: "你好" },
      { level: 0.4 },
      { errorCode: "timeout" as const },
      { caretRect: { top: 1, bottom: 2, left: 3, right: 4 } },
    ];
    for (const patch of patches) {
      expect(mergeDictationState(state, patch).changed).toBe(true);
    }
  });

  it("keeps the merged state frozen and does not mutate the previous one", () => {
    const state = createInitialDictationState({ locale: "zh-CN", enabled: false });
    const merged = mergeDictationState(state, { level: 0.5 }).state;
    expect(Object.isFrozen(merged)).toBe(true);
    expect(state.level).toBe(0);
  });
});
