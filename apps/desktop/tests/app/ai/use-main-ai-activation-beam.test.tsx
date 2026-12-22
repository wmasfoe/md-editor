// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeBeamBackdrop, type AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";

const mocks = vi.hoisted(() => ({
  onTrigger: null as ((trigger: AiActivationBeamTrigger) => void) | null,
  onCancel: null as (() => void) | null,
  stopListen: vi.fn(),
  captureSelfWebviewSnapshot: vi.fn(),
  isGpuBeamSnapshotDisabled: vi.fn(() => false),
  isMacosWebviewSnapshotSupported: vi.fn(() => true),
  traceAiBeamDev: vi.fn(),
}));

vi.mock("../../../src/desktop/ai-activation-beam", () => ({
  listenToCrossWindowAiBeam: (handlers: {
    readonly onTrigger: (trigger: AiActivationBeamTrigger) => void;
    readonly onCancel?: () => void;
  }) => {
    mocks.onTrigger = handlers.onTrigger;
    mocks.onCancel = handlers.onCancel ?? null;
    return mocks.stopListen;
  },
}));

vi.mock("../../../src/desktop/webview-snapshot", () => ({
  WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH: 1024,
  captureSelfWebviewSnapshot: mocks.captureSelfWebviewSnapshot,
  isGpuBeamSnapshotDisabled: mocks.isGpuBeamSnapshotDisabled,
  isMacosWebviewSnapshotSupported: mocks.isMacosWebviewSnapshotSupported,
}));

vi.mock("../../../src/desktop/ai-beam-trace", () => ({
  traceAiBeamDev: mocks.traceAiBeamDev,
  readBeamSinceClickMsDev: () => 15,
  clearBeamEmittedAtDev: vi.fn(),
}));

import {
  useMainAiActivationBeam,
  type MainAiActivationBeamState,
} from "../../../src/app/ai/use-main-ai-activation-beam";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let latest!: MainAiActivationBeamState;

function Harness({ themeMode = "light" }: { readonly themeMode?: string }) {
  latest = useMainAiActivationBeam({ themeMode });
  return createElement("div", { ref: latest.contentRef });
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.onTrigger = null;
  mocks.onCancel = null;
  mocks.stopListen.mockClear();
  mocks.captureSelfWebviewSnapshot.mockReset();
  mocks.isGpuBeamSnapshotDisabled.mockReturnValue(false);
  mocks.isMacosWebviewSnapshotSupported.mockReturnValue(true);
  mocks.traceAiBeamDev.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useMainAiActivationBeam", () => {
  it("captures backdrop within delay budget, deducts elapsed time, and starts GPU beam", async () => {
    let perfNow = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => perfNow);
    const backdrop = { width: 4, height: 4, pixels: new Uint8Array(64), premultiplied: true };
    mocks.captureSelfWebviewSnapshot.mockImplementation(async () => {
      perfNow += 30;
      return { backdrop, reason: "ok", durationMs: 30 };
    });

    await act(async () => root?.render(createElement(Harness)));
    await vi.waitFor(() => expect(mocks.onTrigger).not.toBeNull());

    await act(async () => {
      mocks.onTrigger?.({
        id: "evt-1",
        originX: -40,
        originY: 100,
        intensity: "full",
        delayMs: 95,
        receiveLagMs: 12,
      });
      await flushMicrotasks();
    });

    await vi.waitFor(() =>
      expect(latest.trigger).toMatchObject({
        id: "evt-1",
        delayMs: 65,
      }),
    );
    expect("backdrop" in (latest.trigger ?? {})).toBe(false);
    expect(typeof latest.trigger?.backdropToken).toBe("string");
    expect(takeBeamBackdrop(latest.trigger?.backdropToken)).toEqual(backdrop);
    expect(mocks.captureSelfWebviewSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        maxPixelWidth: 1024,
        timeoutMs: 140,
      }),
    );
  });

  it("falls back to SVG when resize, scroll, or theme change occurs during capture", async () => {
    const backdrop = { width: 4, height: 4, pixels: new Uint8Array(64), premultiplied: true };
    let resolveCapture!: (value: {
      backdrop: typeof backdrop;
      reason: "ok";
      durationMs: number;
    }) => void;
    mocks.captureSelfWebviewSnapshot.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCapture = resolve;
        }),
    );

    await act(async () => root?.render(createElement(Harness, { themeMode: "light" })));
    await vi.waitFor(() => expect(mocks.onTrigger).not.toBeNull());

    await act(async () => {
      mocks.onTrigger?.({
        id: "evt-resize",
        originX: 10,
        originY: 20,
        intensity: "full",
        delayMs: 60,
      });
      await vi.waitFor(() => expect(resolveCapture).toBeTypeOf("function"));
      window.dispatchEvent(new Event("resize"));
      resolveCapture({ backdrop, reason: "ok", durationMs: 25 });
      await flushMicrotasks();
    });

    await vi.waitFor(() =>
      expect(latest.trigger).toMatchObject({
        id: "evt-resize",
        backdropToken: null,
      }),
    );
    expect("backdrop" in (latest.trigger ?? {})).toBe(false);
  });

  it("discards late snapshot results when canceled or superseded by a newer trigger", async () => {
    const backdrop = { width: 4, height: 4, pixels: new Uint8Array(64), premultiplied: true };
    let resolveFirst!: (value: {
      backdrop: typeof backdrop;
      reason: "ok";
      durationMs: number;
    }) => void;
    mocks.captureSelfWebviewSnapshot.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    await act(async () => root?.render(createElement(Harness)));
    await vi.waitFor(() => expect(mocks.onTrigger).not.toBeNull());

    await act(async () => {
      mocks.onTrigger?.({
        id: "evt-canceled",
        originX: 10,
        originY: 20,
        intensity: "full",
        delayMs: 60,
      });
      await vi.waitFor(() => expect(resolveFirst).toBeTypeOf("function"));
      mocks.onCancel?.();
      resolveFirst({ backdrop, reason: "ok", durationMs: 40 });
      await flushMicrotasks();
    });

    expect(latest.trigger).toBeNull();
    expect(latest.cancelToken).toBe(1);
  });

  it("skips snapshot capture when prefers-reduced-motion: reduce is active", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    await act(async () => root?.render(createElement(Harness)));
    await vi.waitFor(() => expect(mocks.onTrigger).not.toBeNull());

    await act(async () => {
      mocks.onTrigger?.({
        id: "evt-reduced-motion",
        originX: 10,
        originY: 20,
        intensity: "full",
        delayMs: 80,
      });
    });

    expect(mocks.captureSelfWebviewSnapshot).not.toHaveBeenCalled();
    expect(latest.trigger).toMatchObject({
      id: "evt-reduced-motion",
      backdropToken: null,
    });
  });
});
