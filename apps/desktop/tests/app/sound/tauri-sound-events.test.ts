// @vitest-environment jsdom
/**
 * @file tauri-sound-events.test.ts
 * @description 桌面端 Tauri 事件分支：设置草稿预览与听写静音的跨窗 emit/listen 契约。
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
    setSuspended: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ emit: mocks.emit, listen: mocks.listen }));
vi.mock("@md-editor/app-ui/sound", () => ({
  setOperationSoundEnabled: mocks.setEnabled,
  setOperationSoundsSuspended: mocks.setSuspended,
}));
vi.mock("../../../src/desktop/safe-unlisten", () => ({ safeUnlisten: vi.fn() }));

import {
  APP_OPERATION_SOUND_PREVIEW_EVENT,
  listenToOperationSoundPreviewChanged,
  publishOperationSoundPreview,
} from "../../../src/app/settings/operation-sound-preview";
import {
  DICTATION_AUDIO_MUTE_EVENT,
  listenToDictationAudioMute,
  publishDictationAudioMute,
} from "../../../src/app/sound/dictation-audio-mute";

beforeEach(() => {
  mocks.listeners.clear();
  mocks.emit.mockClear();
  mocks.listen.mockClear();
  mocks.setEnabled.mockClear();
  mocks.setSuspended.mockClear();
});

describe("Tauri cross-window sound events", () => {
  it("publishes preview locally and emits to all windows; listeners apply valid payloads", async () => {
    const received: boolean[] = [];
    const dispose = listenToOperationSoundPreviewChanged((enabled) => received.push(enabled));
    await Promise.resolve();
    expect(mocks.listen).toHaveBeenCalledWith(
      APP_OPERATION_SOUND_PREVIEW_EVENT,
      expect.any(Function),
    );

    publishOperationSoundPreview(true);
    expect(mocks.setEnabled).toHaveBeenCalledWith(true);
    expect(mocks.emit).toHaveBeenCalledWith(APP_OPERATION_SOUND_PREVIEW_EVENT, { enabled: true });

    const handler = mocks.listeners.get(APP_OPERATION_SOUND_PREVIEW_EVENT)!;
    handler({ payload: { enabled: false } });
    handler({ payload: { enabled: "bad" } });
    expect(received).toEqual([false]);
    dispose?.();
  });

  it("publishes dictation mute and listener applies only boolean payloads", async () => {
    const dispose = listenToDictationAudioMute();
    await Promise.resolve();
    expect(mocks.listen).toHaveBeenCalledWith(DICTATION_AUDIO_MUTE_EVENT, expect.any(Function));

    publishDictationAudioMute(true);
    expect(mocks.setSuspended).toHaveBeenCalledWith(true);
    expect(mocks.emit).toHaveBeenCalledWith(DICTATION_AUDIO_MUTE_EVENT, {
      active: true,
      emittedAt: expect.any(Number),
    });

    const handler = mocks.listeners.get(DICTATION_AUDIO_MUTE_EVENT)!;
    handler({ payload: { active: false } });
    handler({ payload: { active: "bad" } });
    expect(mocks.setSuspended.mock.calls.map((call) => call[0])).toEqual([true, false]);
    dispose?.();
  });
});
