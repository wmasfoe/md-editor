import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  Channel: class {
    onmessage: ((payload: unknown) => void) | null = null;
  },
}));

import { createTauriDictationBridge } from "../../src/dictation/tauri-bridge";

afterEach(() => {
  invokeMock.mockReset();
});

describe("Tauri dictation bridge haptics", () => {
  it("forwards haptic patterns to trigger_haptic_feedback as fire-and-forget", async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    const bridge = createTauriDictationBridge();
    expect(bridge.haptic).toBeTypeOf("function");
    expect(() => bridge.haptic?.("levelChange")).not.toThrow();
    expect(invokeMock).toHaveBeenCalledWith("trigger_haptic_feedback", {
      pattern: "levelChange",
    });
    await Promise.resolve();
  });

  it("swallows rejected haptic invocations so the state machine is never interrupted", async () => {
    invokeMock.mockRejectedValueOnce(new Error("command unavailable"));
    const bridge = createTauriDictationBridge();
    expect(() => bridge.haptic?.("generic")).not.toThrow();
    expect(invokeMock).toHaveBeenCalledWith("trigger_haptic_feedback", { pattern: "generic" });
    await Promise.resolve();
    await Promise.resolve();
  });
});

describe("Tauri dictation bridge system settings", () => {
  it("forwards whitelisted targets to dictation_open_system_settings", async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    const bridge = createTauriDictationBridge();
    expect(bridge.openSystemSettings).toBeTypeOf("function");
    expect(() => bridge.openSystemSettings?.("dictation")).not.toThrow();
    expect(invokeMock).toHaveBeenCalledWith("dictation_open_system_settings", {
      target: "dictation",
    });
    await Promise.resolve();
  });

  it("swallows rejected system settings invocations", async () => {
    invokeMock.mockRejectedValueOnce(new Error("command unavailable"));
    const bridge = createTauriDictationBridge();
    expect(() => bridge.openSystemSettings?.("speechRecognition")).not.toThrow();
    expect(invokeMock).toHaveBeenCalledWith("dictation_open_system_settings", {
      target: "speechRecognition",
    });
    await Promise.resolve();
    await Promise.resolve();
  });
});
