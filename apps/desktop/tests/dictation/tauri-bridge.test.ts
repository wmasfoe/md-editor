import { afterEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  Channel: class {
    onmessage: ((payload: unknown) => void) | null = null;
    constructor(handler?: (payload: unknown) => void) {
      // Channel is a Tauri callback carrier, not a DOM EventTarget.
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      if (handler) this.onmessage = handler;
    }
  },
}));

import { createTauriDictationBridge } from "../../src/dictation/tauri-bridge";

afterEach(() => {
  invokeMock.mockReset();
});

describe("Tauri dictation bridge stop confirmation", () => {
  it("forwards stop and returns true only for a native confirmed boolean", async () => {
    invokeMock.mockResolvedValueOnce(true);
    const bridge = createTauriDictationBridge();
    await expect(bridge.stop({ sessionId: "s1", cancel: true })).resolves.toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("dictation_stop", {
      sessionId: "s1",
      cancel: true,
    });
  });

  it("normalizes false or missing native results to unconfirmed stop", async () => {
    invokeMock.mockResolvedValueOnce(false);
    const bridge = createTauriDictationBridge();
    await expect(bridge.stop({ sessionId: "s1", cancel: false })).resolves.toBe(false);
    invokeMock.mockResolvedValueOnce(undefined);
    await expect(bridge.stop({ sessionId: "s2", cancel: true })).resolves.toBe(false);
  });
});

describe("Tauri dictation bridge stop notification and confirmation query", () => {
  it("normalizes session-matched stopped events from the start channel", async () => {
    const received: unknown[] = [];
    invokeMock.mockImplementationOnce(async (command: string, args: Record<string, unknown>) => {
      expect(command).toBe("dictation_start");
      const channel = args.onEvent as { onmessage: (payload: unknown) => void };
      channel.onmessage({ type: "stopped", sessionId: "s1" });
      channel.onmessage({ type: "stopped", sessionId: "" });
      channel.onmessage({ type: "stopped" });
      return undefined;
    });
    const bridge = createTauriDictationBridge();
    await bridge.start({
      sessionId: "s1",
      locale: "zh-CN",
      onEvent: (event) => received.push(event),
    });
    expect(received).toEqual([{ type: "stopped", sessionId: "s1" }]);
  });

  it("forwards pending session ids to dictation_confirm_stopped and filters results", async () => {
    invokeMock.mockResolvedValueOnce(["s1", 42, "s2"]);
    const bridge = createTauriDictationBridge();
    await expect(bridge.confirmStopped?.(["s1", "s2"])).resolves.toEqual(["s1", "s2"]);
    expect(invokeMock).toHaveBeenCalledWith("dictation_confirm_stopped", {
      sessionIds: ["s1", "s2"],
    });
  });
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

describe("Tauri dictation bridge explicit resource downloads", () => {
  it("forwards locale + channel and normalizes progress events", async () => {
    const progress: Array<{ fraction: number | null }> = [];
    invokeMock.mockImplementationOnce(async (command: string, args: Record<string, unknown>) => {
      expect(command).toBe("dictation_download_resources");
      expect(args.locale).toBe("zh-CN");
      expect(args.requestId).toBe(42);
      const channel = args.onEvent as { onmessage: (payload: unknown) => void };
      channel.onmessage({ type: "progress" });
      channel.onmessage({ type: "progress", fraction: 0.75 });
      channel.onmessage({ type: "progress", fraction: "bad" });
      channel.onmessage({ type: "unexpected" });
      return undefined;
    });
    const bridge = createTauriDictationBridge();
    await bridge.downloadResources?.({
      requestId: 42,
      locale: "zh-CN",
      onProgress: (event) => progress.push(event),
    });
    expect(progress).toEqual([{ fraction: null }, { fraction: 0.75 }, { fraction: null }]);
  });

  it("rejects when the native download command rejects", async () => {
    invokeMock.mockRejectedValueOnce(new Error("resourceDownloadFailed"));
    const bridge = createTauriDictationBridge();
    await expect(
      bridge.downloadResources?.({ requestId: 43, locale: "en-US", onProgress: () => {} }),
    ).rejects.toThrow("resourceDownloadFailed");
  });

  it("forwards request-id cancellation to dictation_cancel_resource_download", async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    const bridge = createTauriDictationBridge();
    expect(bridge.cancelDownloadResources).toBeTypeOf("function");
    await bridge.cancelDownloadResources?.({ requestId: 77 });
    expect(invokeMock).toHaveBeenCalledWith("dictation_cancel_resource_download", {
      requestId: 77,
    });
  });
});
