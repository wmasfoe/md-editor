// @vitest-environment jsdom
/**
 * @file ai-engine-pointer-source.test.tsx
 * @description AI 引擎卡片将手势跟踪器结果传给 toggle source；脚本点击无手势时为 false。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { DEFAULT_AI_SETTINGS } from "@md-editor/ai";

const gesture = vi.hoisted(() => {
  let nextConsume = false;
  return {
    setNextConsume(value: boolean) {
      nextConsume = value;
    },
    tracker: {
      recordClick: vi.fn(),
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
  gesture.tracker.recordClick.mockClear();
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

function clickCheckbox(testId: string, detail: number): void {
  const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  expect(input).not.toBeNull();
  act(() => {
    input!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  });
}

describe("AI engine card pointer trust source", () => {
  it("cloud switch forwards trusted tracker result and resets to false for script clicks", () => {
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
    gesture.setNextConsume(true);
    clickCheckbox("ai-cloud-toggle", 1);
    expect(gesture.tracker.recordClick).toHaveBeenCalledWith(false, 1);
    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    expect(onToggleEnabled.mock.calls[0]?.[0]).toBe(true);
    const cloudTrusted = onToggleEnabled.mock.calls[0]?.[1] as AiEngineToggleSource | undefined;
    expect(cloudTrusted?.trustedPointerClick).toBe(true);

    // 无手势的脚本 click / 键盘激活：必须为 false（键盘 click detail 为 0）。
    gesture.setNextConsume(false);
    clickCheckbox("ai-cloud-toggle", 0);
    expect(gesture.tracker.recordClick).toHaveBeenLastCalledWith(false, 0);
    expect(onToggleEnabled).toHaveBeenCalledTimes(2);
    const cloudScript = onToggleEnabled.mock.calls[1]?.[1] as AiEngineToggleSource | undefined;
    expect(cloudScript?.trustedPointerClick).toBe(false);

    // cancel 不会污染下一次手势状态。
    gesture.tracker.cancel();
    expect(gesture.tracker.cancel).toHaveBeenCalledTimes(1);
  });

  it("local switch follows the same trusted pointer click contract", () => {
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
    gesture.setNextConsume(true);
    clickCheckbox("ai-local-toggle", 1);
    expect(gesture.tracker.recordClick).toHaveBeenCalledWith(false, 1);
    expect(onToggleEnabled).toHaveBeenCalledTimes(1);
    const localTrusted = onToggleEnabled.mock.calls[0]?.[1] as AiEngineToggleSource | undefined;
    expect(localTrusted?.trustedPointerClick).toBe(true);

    gesture.setNextConsume(false);
    clickCheckbox("ai-local-toggle", 0);
    expect(gesture.tracker.recordClick).toHaveBeenLastCalledWith(false, 0);
    expect(onToggleEnabled).toHaveBeenCalledTimes(2);
    const cloudScript = onToggleEnabled.mock.calls[1]?.[1] as AiEngineToggleSource | undefined;
    expect(cloudScript?.trustedPointerClick).toBe(false);
  });
});
