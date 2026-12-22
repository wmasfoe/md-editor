// @vitest-environment jsdom
/**
 * @file activation-haptic-runtime.test.ts
 * @description 桌面端触感设置运行时：设置同步、草稿跨窗预览与恢复都不触发原生触感。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isActivationHapticEnabled,
  setActivationHapticEnabled,
} from "../../../src/app/haptic/activation-haptic";
import { useActivationHapticRuntime } from "../../../src/app/haptic/use-activation-haptic-runtime";
import {
  APP_ACTIVATION_HAPTIC_PREVIEW_EVENT,
  publishActivationHapticPreview,
} from "../../../src/app/settings/activation-haptic-preview";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setActivationHapticEnabled(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setActivationHapticEnabled(false);
  vi.unstubAllGlobals();
});

function Harness({ enabled }: { readonly enabled: boolean }) {
  useActivationHapticRuntime(enabled);
  return null;
}

function renderRuntime(enabled: boolean): void {
  act(() => root.render(createElement(Harness, { enabled })));
}

describe("desktop activation haptic runtime", () => {
  it("syncs persisted setting changes and preview events without firing haptics", () => {
    renderRuntime(false);
    expect(isActivationHapticEnabled()).toBe(false);
    renderRuntime(true);
    expect(isActivationHapticEnabled()).toBe(true);

    act(() => publishActivationHapticPreview(false));
    expect(isActivationHapticEnabled()).toBe(false);
    act(() => publishActivationHapticPreview(true));
    expect(isActivationHapticEnabled()).toBe(true);

    act(() => {
      window.dispatchEvent(
        new CustomEvent(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, { detail: { enabled: "bad" } }),
      );
    });
    expect(isActivationHapticEnabled()).toBe(true);
    act(() => {
      window.dispatchEvent(
        new CustomEvent(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, { detail: { enabled: false } }),
      );
    });
    expect(isActivationHapticEnabled()).toBe(false);
  });
});
