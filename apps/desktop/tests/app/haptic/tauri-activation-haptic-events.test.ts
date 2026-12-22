// @vitest-environment jsdom
/**
 * @file tauri-activation-haptic-events.test.ts
 * @description Tauri 事件分支：触感草稿预览只 emit/listen 布尔值，不调用原生触感命令。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  return {
    listeners,
    emit: vi.fn(async () => undefined),
    listen: vi.fn(async (event: string, handler: (payload: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return () => {};
    }),
    setEnabled: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ emit: mocks.emit, listen: mocks.listen }));
vi.mock("../../../src/app/haptic/activation-haptic", () => ({
  setActivationHapticEnabled: mocks.setEnabled,
  triggerActivationHaptic: vi.fn(),
}));
vi.mock("../../../src/desktop/safe-unlisten", () => ({ safeUnlisten: vi.fn() }));

import {
  APP_ACTIVATION_HAPTIC_PREVIEW_EVENT,
  listenToActivationHapticPreviewChanged,
  publishActivationHapticPreview,
} from "../../../src/app/settings/activation-haptic-preview";

beforeEach(() => {
  mocks.listeners.clear();
  mocks.emit.mockClear();
  mocks.listen.mockClear();
  mocks.setEnabled.mockClear();
});

describe("Tauri activation haptic preview events", () => {
  it("publishes only the boolean switch and applies valid listener payloads", async () => {
    const received: boolean[] = [];
    const dispose = listenToActivationHapticPreviewChanged((enabled) => received.push(enabled));
    await Promise.resolve();
    expect(mocks.listen).toHaveBeenCalledWith(
      APP_ACTIVATION_HAPTIC_PREVIEW_EVENT,
      expect.any(Function),
    );

    publishActivationHapticPreview(true);
    expect(mocks.setEnabled).toHaveBeenCalledWith(true);
    expect(mocks.emit).toHaveBeenCalledWith(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, {
      enabled: true,
    });

    const handler = mocks.listeners.get(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT)!;
    handler({ payload: { enabled: false } });
    handler({ payload: { enabled: "bad" } });
    expect(received).toEqual([false]);
    dispose?.();
  });
});
