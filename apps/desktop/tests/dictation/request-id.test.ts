import { afterEach, describe, expect, it, vi } from "vitest";
import { createDictationRequestId } from "../../src/dictation/request-id";

describe("createDictationRequestId", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("produces non-zero safe integers that differ across calls and module reloads", async () => {
    const first = createDictationRequestId();
    const second = createDictationRequestId();
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    expect(first).not.toBe(second);
    expect(Number.isSafeInteger(first)).toBe(true);
    expect(Number.isSafeInteger(second)).toBe(true);

    vi.resetModules();
    const reloaded = await import("../../src/dictation/request-id");
    const afterReload = reloaded.createDictationRequestId();
    expect(afterReload).toBeGreaterThan(0);
    expect(afterReload).not.toBe(first);
    expect(afterReload).not.toBe(second);
  });

  it("falls back to timestamp/counter IDs when crypto is unavailable", () => {
    vi.stubGlobal("crypto", undefined);
    const first = createDictationRequestId();
    const second = createDictationRequestId();
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(Number.isSafeInteger(second)).toBe(true);
  });
});
