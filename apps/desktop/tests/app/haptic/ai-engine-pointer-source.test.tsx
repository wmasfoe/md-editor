// @vitest-environment jsdom
/**
 * @file ai-engine-pointer-source.test.tsx
 * @description AI 引擎卡片将手势跟踪器结果传给 toggle source；脚本/键盘/k空事件为 false。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { DEFAULT_AI_SETTINGS, updateCloudAiEnabled, updateLocalAiEnabled } from "@md-editor/ai";

const gesture = vi.hoisted(() => {
  let nextConsume = false;
  return {
    setNextConsume(value: boolean) {
      nextConsume = value;
    },
    tracker: {
      recordPointerDown: vi.fn(),
      recordClick: vi.fn(),
      recordBlur: vi.fn(),
      cancel: vi.fn(),
      consume: vi.fn(() => {
        const value = nextConsume;
        nextConsume = false;
        return value;
      }),
    },
  };
});

vi.mock("../../../src/app/haptic/pointer-gesture", () => ({
  createTrustedPointerGestureTracker: () => gesture.tracker,
}));

import { CloudAiEngineCard } from "../../../src/components/settings/CloudAiEngineCard";
import { LocalAiEngineCard } from "../../../src/components/settings/LocalAiEngineCard";
import { EMPTY_LOCAL_AI_DATA_SUMMARY } from "../../../src/app/ai/local-ai-data-summary";
import type { AiEngineToggleSource } from "../../../src/app/ai/ai-settings-beam-types";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  gesture.tracker.recordPointerDown.mockClear();
  gesture.tracker.recordClick.mockClear();
  gesture.tracker.recordBlur.mockClear();
  gesture.tracker.cancel.mockClear();
  gesture.tracker.consume.mockClear();
  gesture.setNextConsume(false);
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function clickInput(testId: string, detail: number): void {
  const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  expect(input).not.toBeNull();
  act(() => {
    input!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  });
}

function dispatchPointerDown(target: Element, button = 0, isPrimary = true): void {
  const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button });
  Object.defineProperty(event, "isPrimary", { value: isPrimary });
  act(() => {
    target.dispatchEvent(event);
  });
}

function dispatchKeyDown(target: Element, key = " "): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
  });
}

describe("AI engine card pointer trust source", () => {
  it("cloud switch forwards trusted pointer result and rejects script/keyboard clicks", () => {
    const onToggleEnabled = vi.fn();
    act(() => {
      root.render(
        createElement(CloudAiEngineCard, {
          aiSettingsDraft: DEFAULT_AI_SETTINGS,
          onChangeAiSettings: vi.fn(),
          onToggleEnabled,
        }),
      );
    });
    const row = container.querySelector('[data-ai-engine-card="cloud"] label')!;
    gesture.setNextConsume(true);
    dispatchPointerDown(row, 0, true);
    expect(gesture.tracker.recordPointerDown).toHaveBeenCalledWith(false, 0, true);
    clickInput("ai-cloud-toggle", 1);
    expect(gesture.tracker.recordClick).toHaveBeenCalledWith(false, 1);
    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    const cloudTrusted = onToggleEnabled.mock.calls[0]?.[1] as AiEngineToggleSource | undefined;
    expect(cloudTrusted?.trustedPointerClick).toBe(true);

    // 无手势的脚本 click / 键盘激活：必须为 false。
    gesture.setNextConsume(false);
    clickInput("ai-cloud-toggle", 0);
    expect(gesture.tracker.recordClick).toHaveBeenLastCalledWith(false, 0);
    expect(onToggleEnabled).toHaveBeenCalledTimes(2);
    const cloudScript = onToggleEnabled.mock.calls[1]?.[1] as AiEngineToggleSource | undefined;
    expect(cloudScript?.trustedPointerClick).toBe(false);

    // Keyboard, pointer cancel, pointer leave and window blur clear; control blur is delegated.
    dispatchKeyDown(row, " ");
    expect(gesture.tracker.cancel).toHaveBeenCalledTimes(1);
    act(() => row.dispatchEvent(new MouseEvent("pointercancel", { bubbles: true })));
    expect(gesture.tracker.cancel).toHaveBeenCalledTimes(2);
    act(() =>
      row.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
      ),
    );
    expect(gesture.tracker.cancel).toHaveBeenCalledTimes(3);
    act(() => row.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(gesture.tracker.recordBlur).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new Event("blur")));
    expect(gesture.tracker.cancel).toHaveBeenCalledTimes(4);
  });

  it("tolerates a focused switch blur between pointerdown and label click on both cards", () => {
    const cloudOn = vi.fn();
    act(() => {
      root.render(
        createElement(CloudAiEngineCard, {
          aiSettingsDraft: DEFAULT_AI_SETTINGS,
          onChangeAiSettings: vi.fn(),
          onToggleEnabled: cloudOn,
        }),
      );
    });
    let row = container.querySelector('[data-ai-engine-card="cloud"] label')!;
    gesture.setNextConsume(true);
    dispatchPointerDown(row, 0, true);
    act(() => row.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(gesture.tracker.recordBlur).toHaveBeenCalledTimes(1);
    expect(gesture.tracker.cancel).not.toHaveBeenCalled();
    clickInput("ai-cloud-toggle", 1);
    expect(cloudOn).toHaveBeenCalledTimes(1);
    expect(cloudOn.mock.calls[0]?.[1]?.trustedPointerClick).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    const localOn = vi.fn();
    act(() => {
      root.render(
        createElement(LocalAiEngineCard, {
          aiSettingsDraft: DEFAULT_AI_SETTINGS,
          onChangeAiSettings: vi.fn(),
          onToggleEnabled: localOn,
          isLocalModelActionPending: false,
          onDownloadLocalModel: vi.fn(),
          onCancelLocalModelDownload: vi.fn(),
          onDeleteLocalModel: vi.fn(),
          onClearLocalData: vi.fn(),
          localDataSummary: EMPTY_LOCAL_AI_DATA_SUMMARY,
        }),
      );
    });
    row = container.querySelector('[data-ai-engine-card="local"] label')!;
    gesture.setNextConsume(true);
    dispatchPointerDown(row, 0, true);
    act(() => row.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(gesture.tracker.recordBlur).toHaveBeenCalledTimes(2);
    expect(gesture.tracker.cancel).not.toHaveBeenCalled();
    clickInput("ai-local-toggle", 1);
    expect(localOn).toHaveBeenCalledTimes(1);
    expect(localOn.mock.calls[0]?.[1]?.trustedPointerClick).toBe(true);
  });

  it("does not consume pointer gesture on 1→0 disable for either card", () => {
    const cloudOff = vi.fn();
    act(() => {
      root.render(
        createElement(CloudAiEngineCard, {
          aiSettingsDraft: updateCloudAiEnabled(DEFAULT_AI_SETTINGS, true),
          onChangeAiSettings: vi.fn(),
          onToggleEnabled: cloudOff,
        }),
      );
    });
    const row = container.querySelector('[data-ai-engine-card="cloud"] label')!;
    dispatchPointerDown(row, 0, true);
    clickInput("ai-cloud-toggle", 1);
    expect(gesture.tracker.consume).not.toHaveBeenCalled();
    expect(gesture.tracker.cancel).toHaveBeenCalled();
    expect(cloudOff).toHaveBeenCalledWith(
      false,
      expect.objectContaining({ trustedPointerClick: false }),
    );

    act(() => root.unmount());
    root = createRoot(container);
    const localOff = vi.fn();
    act(() => {
      root.render(
        createElement(LocalAiEngineCard, {
          aiSettingsDraft: updateLocalAiEnabled(DEFAULT_AI_SETTINGS, true),
          onChangeAiSettings: vi.fn(),
          onToggleEnabled: localOff,
          isLocalModelActionPending: false,
          onDownloadLocalModel: vi.fn(),
          onCancelLocalModelDownload: vi.fn(),
          onDeleteLocalModel: vi.fn(),
          onClearLocalData: vi.fn(),
          localDataSummary: EMPTY_LOCAL_AI_DATA_SUMMARY,
        }),
      );
    });
    const localRow = container.querySelector('[data-ai-engine-card="local"] label')!;
    dispatchPointerDown(localRow, 0, true);
    clickInput("ai-local-toggle", 1);
    expect(gesture.tracker.consume).not.toHaveBeenCalled();
    expect(gesture.tracker.cancel).toHaveBeenCalled();
    expect(localOff).toHaveBeenCalledWith(
      false,
      expect.objectContaining({ trustedPointerClick: false }),
    );
  });

  it("local switch follows the same trusted pointer contract", () => {
    const onToggleEnabled = vi.fn();
    act(() => {
      root.render(
        createElement(LocalAiEngineCard, {
          aiSettingsDraft: DEFAULT_AI_SETTINGS,
          onChangeAiSettings: vi.fn(),
          onToggleEnabled,
          isLocalModelActionPending: false,
          onDownloadLocalModel: vi.fn(),
          onCancelLocalModelDownload: vi.fn(),
          onDeleteLocalModel: vi.fn(),
          onClearLocalData: vi.fn(),
          localDataSummary: EMPTY_LOCAL_AI_DATA_SUMMARY,
        }),
      );
    });
    const row = container.querySelector('[data-ai-engine-card="local"] label')!;
    gesture.setNextConsume(true);
    dispatchPointerDown(row, 0, true);
    expect(gesture.tracker.recordPointerDown).toHaveBeenCalledWith(false, 0, true);
    clickInput("ai-local-toggle", 1);
    expect(gesture.tracker.recordClick).toHaveBeenCalledWith(false, 1);
    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    const localTrusted = onToggleEnabled.mock.calls[0]?.[1] as AiEngineToggleSource | undefined;
    expect(localTrusted?.trustedPointerClick).toBe(true);

    gesture.setNextConsume(false);
    clickInput("ai-local-toggle", 0);
    expect(gesture.tracker.recordClick).toHaveBeenLastCalledWith(false, 0);
    expect(onToggleEnabled).toHaveBeenCalledTimes(2);
    const localScript = onToggleEnabled.mock.calls[1]?.[1] as AiEngineToggleSource | undefined;
    expect(localScript?.trustedPointerClick).toBe(false);
  });
});
