// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: tauriMocks.isTauri,
  invoke: tauriMocks.invoke,
}));

import {
  WEBVIEW_SNAPSHOT_HEADER_BYTES,
  WEBVIEW_SNAPSHOT_MAGIC,
  captureSelfWebviewSnapshot,
  hasSensitiveSnapshotBlocker,
  isGpuBeamSnapshotDisabled,
  parseWebviewSnapshotPacket,
  readSettingsBeamMode,
} from "../../src/desktop/webview-snapshot";

function makePacket(width: number, height: number, fillByte = 180): ArrayBuffer {
  const pixelBytes = width * height * 4;
  const buf = new ArrayBuffer(WEBVIEW_SNAPSHOT_HEADER_BYTES + pixelBytes);
  const view = new DataView(buf);
  view.setUint32(0, WEBVIEW_SNAPSHOT_MAGIC, true);
  view.setUint32(4, width, true);
  view.setUint32(8, height, true);
  new Uint8Array(buf, WEBVIEW_SNAPSHOT_HEADER_BYTES).fill(fillByte);
  return buf;
}

function mockVisibleRect(el: Element, width = 120, height = 32): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      width,
      height,
      top: 10,
      left: 10,
      right: 10 + width,
      bottom: 10 + height,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    }),
  });
}

beforeEach(() => {
  tauriMocks.isTauri.mockReturnValue(true);
  tauriMocks.invoke.mockReset();
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
  });
  delete window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__;
  delete window.__INKPOINT_SETTINGS_BEAM_MODE__;
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__;
  delete window.__INKPOINT_SETTINGS_BEAM_MODE__;
  document.body.innerHTML = "";
});

describe("parseWebviewSnapshotPacket", () => {
  it("parses a valid little-endian IKSN binary packet without copying pixels", () => {
    const packet = makePacket(3, 2, 210);
    const parsed = parseWebviewSnapshotPacket(packet);
    expect(parsed).not.toBeNull();
    expect(parsed?.width).toBe(3);
    expect(parsed?.height).toBe(2);
    expect(parsed?.premultiplied).toBe(true);
    expect(parsed?.pixels.byteLength).toBe(24);
    expect(parsed?.pixels[0]).toBe(210);
  });

  it("rejects JSON/string/plain-object fallbacks and malformed headers or lengths", () => {
    expect(parseWebviewSnapshotPacket('{"width":2,"height":2}')).toBeNull();
    expect(parseWebviewSnapshotPacket({ width: 2, height: 2, pixels: [] })).toBeNull();
    expect(parseWebviewSnapshotPacket([1, 2, 3, 4])).toBeNull();
    expect(parseWebviewSnapshotPacket(null)).toBeNull();

    // Wrong magic
    const badMagic = makePacket(2, 2);
    new DataView(badMagic).setUint32(0, 0x12345678, true);
    expect(parseWebviewSnapshotPacket(badMagic)).toBeNull();

    // Truncated payload
    expect(parseWebviewSnapshotPacket(makePacket(2, 2).slice(0, 20))).toBeNull();

    // Trailing extra bytes
    const extra = new Uint8Array(makePacket(2, 2).byteLength + 4);
    extra.set(new Uint8Array(makePacket(2, 2)), 0);
    expect(parseWebviewSnapshotPacket(extra)).toBeNull();

    // Zero dimensions
    const zeroDim = new ArrayBuffer(12);
    const zeroView = new DataView(zeroDim);
    zeroView.setUint32(0, WEBVIEW_SNAPSHOT_MAGIC, true);
    zeroView.setUint32(4, 0, true);
    zeroView.setUint32(8, 2, true);
    expect(parseWebviewSnapshotPacket(zeroDim)).toBeNull();

    // Exceeds 800k total pixel cap
    const overCap = new ArrayBuffer(12);
    const overView = new DataView(overCap);
    overView.setUint32(0, WEBVIEW_SNAPSHOT_MAGIC, true);
    overView.setUint32(4, 1024, true);
    overView.setUint32(8, 800, true);
    expect(parseWebviewSnapshotPacket(overCap)).toBeNull();
  });
});

describe("hasSensitiveSnapshotBlocker", () => {
  it("skips when a visible password input is focused, and ignores collapsed 0fr or unfocused password inputs", () => {
    const collapsed = document.createElement("div");
    collapsed.setAttribute("inert", "");
    collapsed.setAttribute("aria-hidden", "true");
    collapsed.style.display = "grid";
    collapsed.style.overflow = "hidden";
    mockVisibleRect(collapsed, 300, 0);

    const hiddenPassword = document.createElement("input");
    hiddenPassword.type = "password";
    mockVisibleRect(hiddenPassword, 200, 0);
    collapsed.appendChild(hiddenPassword);
    document.body.appendChild(collapsed);

    // Collapsed 0fr API key input must NOT skip snapshot.
    expect(hasSensitiveSnapshotBlocker(document)).toBe(false);

    // Visible unfocused password input does NOT skip snapshot.
    const visiblePassword = document.createElement("input");
    visiblePassword.type = "password";
    mockVisibleRect(visiblePassword, 200, 32);
    document.body.appendChild(visiblePassword);
    expect(hasSensitiveSnapshotBlocker(document)).toBe(false);

    // Focused visible password input MUST skip snapshot.
    visiblePassword.focus();
    expect(hasSensitiveSnapshotBlocker(document)).toBe(true);
  });

  it("skips only when [data-sensitive-snapshot-block] is actually visible", () => {
    const hiddenBlock = document.createElement("div");
    hiddenBlock.setAttribute("data-sensitive-snapshot-block", "");
    hiddenBlock.setAttribute("aria-hidden", "true");
    mockVisibleRect(hiddenBlock, 100, 0);
    document.body.appendChild(hiddenBlock);
    expect(hasSensitiveSnapshotBlocker(document)).toBe(false);

    const visibleBlock = document.createElement("div");
    visibleBlock.setAttribute("data-sensitive-snapshot-block", "");
    mockVisibleRect(visibleBlock, 100, 40);
    document.body.appendChild(visibleBlock);
    expect(hasSensitiveSnapshotBlocker(document)).toBe(true);
  });
});

describe("captureSelfWebviewSnapshot", () => {
  it("honors A/B runtime flags and rejects non-binary invoke responses", async () => {
    expect(isGpuBeamSnapshotDisabled()).toBe(false);
    expect(readSettingsBeamMode()).toBe("gpu-snapshot");

    window.__INKPOINT_SETTINGS_BEAM_MODE__ = "svg-single";
    expect(readSettingsBeamMode()).toBe("svg-single");

    window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__ = true;
    const disabled = await captureSelfWebviewSnapshot();
    expect(disabled).toMatchObject({ backdrop: null, reason: "disabled" });
    expect(tauriMocks.invoke).not.toHaveBeenCalled();

    delete window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__;
    tauriMocks.invoke.mockResolvedValueOnce('{"unexpected":"json"}');
    const nonBinary = await captureSelfWebviewSnapshot();
    expect(nonBinary).toMatchObject({ backdrop: null, reason: "invalid" });
  });

  it("handles timeout and stale race guard without leaking late results", async () => {
    vi.useFakeTimers();
    let resolveInvoke!: (value: ArrayBuffer) => void;
    tauriMocks.invoke.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveInvoke = resolve;
        }),
    );

    const pending = captureSelfWebviewSnapshot({ timeoutMs: 80 });
    await vi.advanceTimersByTimeAsync(85);
    const timedOut = await pending;
    expect(timedOut).toMatchObject({ backdrop: null, reason: "timeout" });

    // Stale check discards even valid late result.
    let stale = false;
    tauriMocks.invoke.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveInvoke = resolve;
        }),
    );
    const racePending = captureSelfWebviewSnapshot({
      timeoutMs: 120,
      isStale: () => stale,
    });
    stale = true;
    resolveInvoke(makePacket(4, 4));
    const raceResult = await racePending;
    expect(raceResult).toMatchObject({ backdrop: null, reason: "stale" });
  });
});
