// @vitest-environment jsdom
/**
 * @file operation-sound-runtime.test.ts
 * @description 桌面端操作音效运行时：设置同步不播放、草稿预览跨窗事件、听写跨窗静音与关闭不补播。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isOperationSoundEnabled,
  isOperationSoundsSuspended,
  setOperationSoundEnabled,
  setOperationSoundsSuspended,
} from "@md-editor/app-ui/sound";
import { useOperationSoundRuntime } from "../../../src/app/sound/use-operation-sound-runtime";
import {
  APP_OPERATION_SOUND_PREVIEW_EVENT,
  publishOperationSoundPreview,
} from "../../../src/app/settings/operation-sound-preview";
import {
  DICTATION_AUDIO_MUTE_EVENT,
  publishDictationAudioMute,
} from "../../../src/app/sound/dictation-audio-mute";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setOperationSoundEnabled(false);
  setOperationSoundsSuspended(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setOperationSoundEnabled(false);
  setOperationSoundsSuspended(false);
  vi.unstubAllGlobals();
});

function Harness({ enabled }: { readonly enabled: boolean }) {
  useOperationSoundRuntime(enabled);
  return null;
}

function renderRuntime(enabled: boolean): void {
  act(() => root.render(createElement(Harness, { enabled })));
}

describe("desktop operation sound runtime", () => {
  it("syncs persisted setting changes without playing and stops on disable", () => {
    renderRuntime(false);
    expect(isOperationSoundEnabled()).toBe(false);
    renderRuntime(true);
    expect(isOperationSoundEnabled()).toBe(true);
    renderRuntime(false);
    expect(isOperationSoundEnabled()).toBe(false);
  });

  it("applies cross-window draft previews and ignores malformed payloads", () => {
    renderRuntime(false);
    act(() => publishOperationSoundPreview(true));
    expect(isOperationSoundEnabled()).toBe(true);
    act(() => publishOperationSoundPreview(false));
    expect(isOperationSoundEnabled()).toBe(false);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(APP_OPERATION_SOUND_PREVIEW_EVENT, { detail: { enabled: "yes" } }),
      );
    });
    expect(isOperationSoundEnabled()).toBe(false);
  });

  it("publishes dictation mute across windows and releases without replay", () => {
    renderRuntime(true);
    act(() => publishDictationAudioMute(true));
    expect(isOperationSoundsSuspended()).toBe(true);
    act(() => {
      window.dispatchEvent(
        new CustomEvent(DICTATION_AUDIO_MUTE_EVENT, { detail: { active: true } }),
      );
    });
    expect(isOperationSoundsSuspended()).toBe(true);
    act(() => publishDictationAudioMute(false));
    expect(isOperationSoundsSuspended()).toBe(false);
    act(() => {
      window.dispatchEvent(
        new CustomEvent(DICTATION_AUDIO_MUTE_EVENT, { detail: { active: "false" } }),
      );
    });
    expect(isOperationSoundsSuspended()).toBe(false);
  });
});
