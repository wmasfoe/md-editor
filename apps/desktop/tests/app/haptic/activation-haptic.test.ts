// @vitest-environment jsdom
/**
 * @file activation-haptic.test.ts
 * @description 纯模拟原生入口验证触感门控：平台/窗口/可信指针/动作去重/失败静默。
 */
import { describe, expect, it, vi } from "vitest";
import {
  createActivationHapticController,
  resolveActivationHapticSupport,
} from "../../../src/app/haptic/activation-haptic";
import {
  createTrustedPointerGestureTracker,
  TRUSTED_POINTER_GESTURE_MAX_AGE_MS,
} from "../../../src/app/haptic/pointer-gesture";

describe("activation haptic support scope", () => {
  it("only enables macOS Tauri inside the trusted settings window", () => {
    expect(
      resolveActivationHapticSupport({ isTauri: true, isMac: true, isSettingsWindow: true }),
    ).toBe(true);
    expect(
      resolveActivationHapticSupport({ isTauri: true, isMac: true, isSettingsWindow: false }),
    ).toBe(false);
    expect(
      resolveActivationHapticSupport({ isTauri: true, isMac: false, isSettingsWindow: true }),
    ).toBe(false);
    // Web / uTools / 非原生环境 hidden.
    expect(
      resolveActivationHapticSupport({ isTauri: false, isMac: true, isSettingsWindow: true }),
    ).toBe(false);
    expect(
      resolveActivationHapticSupport({ isTauri: false, isMac: false, isSettingsWindow: false }),
    ).toBe(false);
  });
});

function setup(
  overrides: {
    readonly supported?: boolean;
    readonly active?: boolean;
    readonly invokeImpl?: () => Promise<void> | void;
  } = {},
) {
  const invoke = vi.fn(overrides.invokeImpl ?? (() => Promise.resolve()));
  const controller = createActivationHapticController({
    isSupported: () => overrides.supported ?? true,
    isWindowActive: () => overrides.active ?? true,
    invokeNative: invoke,
  });
  return { controller, invoke };
}

describe("activation haptic controller", () => {
  it("defaults off, ignores non-pointer gestures and never exposes arguments", () => {
    const { controller, invoke } = setup();
    expect(controller.isEnabled()).toBe(false);
    expect(controller.trigger({ actionId: "a1", trustedPointerClick: true })).toBe(false);
    expect(invoke).not.toHaveBeenCalled();

    controller.setEnabled(true);
    expect(controller.trigger({ actionId: "a1", trustedPointerClick: false })).toBe(false);
    expect(invoke).not.toHaveBeenCalled();

    expect(controller.trigger({ actionId: "a1", trustedPointerClick: true })).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]).toEqual([]);
  });

  it("dedupes the same action id with the shared Soft thump action id", () => {
    const { controller, invoke } = setup();
    controller.setEnabled(true);
    expect(controller.trigger({ actionId: "beam-1", trustedPointerClick: true })).toBe(true);
    expect(controller.trigger({ actionId: "beam-1", trustedPointerClick: true })).toBe(false);
    expect(controller.trigger({ actionId: "beam-2", trustedPointerClick: true })).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("requires supported platform, active window and enabled setting", () => {
    const unsupported = setup({ supported: false });
    unsupported.controller.setEnabled(true);
    expect(unsupported.controller.trigger({ actionId: "a1", trustedPointerClick: true })).toBe(
      false,
    );
    expect(unsupported.invoke).not.toHaveBeenCalled();

    const inactive = setup({ active: false });
    inactive.controller.setEnabled(true);
    expect(inactive.controller.trigger({ actionId: "a1", trustedPointerClick: true })).toBe(false);
    expect(inactive.invoke).not.toHaveBeenCalled();

    const disabled = setup();
    disabled.controller.setEnabled(true);
    disabled.controller.setEnabled(false);
    expect(disabled.controller.trigger({ actionId: "a1", trustedPointerClick: true })).toBe(false);
    expect(disabled.invoke).not.toHaveBeenCalled();
  });

  it("silently absorbs rejected or throwing native invocations without replay", async () => {
    const rejected = setup({ invokeImpl: () => Promise.reject(new Error("NotAllowed")) });
    rejected.controller.setEnabled(true);
    expect(rejected.controller.trigger({ actionId: "r1", trustedPointerClick: true })).toBe(true);
    await Promise.resolve();
    expect(rejected.invoke).toHaveBeenCalledTimes(1);

    const throwing = setup({
      invokeImpl: () => {
        throw new Error("ipc failed");
      },
    });
    throwing.controller.setEnabled(true);
    expect(throwing.controller.trigger({ actionId: "t1", trustedPointerClick: true })).toBe(false);
    expect(throwing.invoke).toHaveBeenCalledTimes(1);
    expect(throwing.controller.trigger({ actionId: "t1", trustedPointerClick: true })).toBe(false);
  });
});

describe("trusted pointer gesture tracker", () => {
  it("requires a trusted primary pointerdown followed by a trusted detail >= 1 click", () => {
    const now = 1000;
    const tracker = createTrustedPointerGestureTracker(() => now);

    // No pointerdown: trusted click (keyboard / forwarded) or script click never arms.
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(false);
    tracker.recordClick(false, 1);
    expect(tracker.consume()).toBe(false);

    // Non-primary / secondary button / untrusted pointerdown never arm.
    for (const args of [
      [false, 0, true],
      [true, 2, true],
      [true, 0, false],
    ] as const) {
      tracker.recordPointerDown(...args);
      tracker.recordClick(true, 1);
      expect(tracker.consume()).toBe(false);
    }

    // Real pointer click: pointerdown + detail=1 click confirms exactly once.
    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(true);
    expect(tracker.consume()).toBe(false);
  });

  it("tolerates control blur during an active pointerdown but clears without pending press", () => {
    const tracker = createTrustedPointerGestureTracker(() => 1000);

    // Focused switch blurring after label pointerdown before click keeps gesture.
    tracker.recordPointerDown(true, 0, true);
    tracker.recordBlur();
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(true);
    expect(tracker.consume()).toBe(false);

    // Gesture without a pending pointerdown is still cleared by blur.
    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 0); // WebKit keyboard/forward click clears pending down
    tracker.recordBlur();
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(false);
  });

  it("keeps a confirmed pointer click across forwarded WebKit/Chromium clicks", () => {
    const tracker = createTrustedPointerGestureTracker(() => 1000);
    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    // WebKit: label(detail=1) -> label(detail=0) -> input(detail=0) -> change.
    tracker.recordClick(true, 0);
    tracker.recordClick(true, 0);
    expect(tracker.consume()).toBe(true);
    expect(tracker.consume()).toBe(false);

    // Chromium: inner span(detail=1) -> forwarded input(detail=1) -> change.
    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(true);
    expect(tracker.consume()).toBe(false);
  });

  it("rejects detail=0 keyboard clicks, cancel, untrusted clicks, and stale gestures", () => {
    let now = 1000;
    const tracker = createTrustedPointerGestureTracker(() => now);

    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 0);
    expect(tracker.consume()).toBe(false);

    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    tracker.cancel();
    expect(tracker.consume()).toBe(false);

    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    tracker.recordClick(false, 1);
    expect(tracker.consume()).toBe(false);

    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    now += TRUSTED_POINTER_GESTURE_MAX_AGE_MS + 1;
    expect(tracker.consume()).toBe(false);

    // A later pointerdown replaces any pending gesture from the previous interaction.
    tracker.recordPointerDown(true, 0, true);
    tracker.recordPointerDown(true, 0, true);
    tracker.recordClick(true, 1);
    expect(tracker.consume()).toBe(true);
  });
});
