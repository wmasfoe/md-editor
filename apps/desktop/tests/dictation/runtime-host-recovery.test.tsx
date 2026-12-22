// @vitest-environment jsdom
/**
 * @file runtime-host-recovery.test.tsx
 * @description 听写宿主在窗口恢复/下一次交互时触发合并的停止确认对账。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  controller: null as null | {
    reconcileStoppedSessions: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  },
  reconcile: vi.fn(() => Promise.resolve()),
  bridge: {
    prepare: vi.fn(async () => "ready" as const),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => true),
    confirmStopped: vi.fn(async () => []),
  },
}));

vi.mock("../../src/dictation/platform", () => ({
  loadDictationBridge: vi.fn(async () => hoisted.bridge),
}));
vi.mock("../../src/dictation/controller", () => ({
  DictationController: class {
    constructor() {
      hoisted.controller = this as never;
    }
    getState = () => ({
      enabled: true,
      permissionStatus: "ready",
      phase: "idle",
    });
    subscribe = () => () => {};
    setUiLocale = vi.fn();
    syncExternalConfig = vi.fn();
    refreshPermission = vi.fn(async () => {});
    canArm = () => true;
    handleHoldStart = () => false;
    handleRelease = vi.fn();
    cancelActive = () => false;
    isApplying = false;
    isActiveTargetValid = () => true;
    reconcileStoppedSessions = hoisted.reconcile;
    dispose = vi.fn();
  },
}));
vi.mock("../../src/dictation/format-dictation", () => ({ formatDictation: vi.fn() }));
vi.mock("../../src/dictation/editor-adapter", () => ({
  createDesktopDictationEditor: vi.fn(() => ({})),
}));
vi.mock("../../src/dictation/desktop-editor", () => ({
  isDesktopDictationBlocked: () => false,
  readDesktopDocumentKey: () => "doc",
  readDesktopSelectionKey: () => "selection",
  subscribeDesktopDictationBlocking: () => () => {},
  subscribeDesktopDocumentChanges: () => () => {},
}));
vi.mock("../../src/app/runtime/editor-runtime", () => ({
  runtime: { document: { getSnapshot: () => ({}) } },
}));
vi.mock("../../src/dictation/gesture", () => ({
  DictationGesture: class {
    destroy() {}
  },
}));
vi.mock("../../src/dictation/DictationPreview", () => ({
  DictationPreview: () => null,
}));
vi.mock("../../src/dictation/use-dictation-selector", () => ({
  useDictationSelector: () => "idle",
}));
vi.mock("../../src/dictation/activity-store", () => ({
  setDictationActive: vi.fn(),
}));
vi.mock("../../src/app/sound/dictation-audio-mute", () => ({
  publishDictationAudioMute: vi.fn(),
}));
vi.mock("../../src/dictation/blocking-dialogs", () => ({
  watchVisibleDialogs: () => () => {},
}));
vi.mock("../../src/app/settings/settings-target-navigation", () => ({
  openSettingsTarget: vi.fn(),
}));
vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({ openSettings: vi.fn() }),
}));
vi.mock("@md-editor/app-ui", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@md-editor/app-ui");
  return {
    ...actual,
    useEditorUiActions: () => ({ getRendererPorts: () => ({ status: "unavailable" }) }),
  };
});
vi.mock("@md-editor/i18n", () => ({
  getCurrentLocale: () => "zh",
  useTranslation: () => ({ i18n: { language: "zh" }, t: (key: string) => key }),
}));

import { DictationRuntimeHost } from "../../src/dictation/DictationRuntimeHost";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let editorRoot: HTMLDivElement;

beforeEach(() => {
  hoisted.reconcile.mockClear();
  editorRoot = document.createElement("div");
  editorRoot.setAttribute("data-dictation-editor-root", "");
  document.body.append(editorRoot);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  editorRoot.remove();
});

describe("DictationRuntimeHost recovery reconciliation", () => {
  it("triggers coalesced reconciliation on focus and next pointer/key interaction, and cleans listeners on unmount", async () => {
    await act(async () => {
      root.render(
        createElement(DictationRuntimeHost, {
          config: { enabled: true, locale: null, hapticFeedback: true },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hoisted.reconcile).toHaveBeenCalledTimes(0);
    expect(hoisted.controller).not.toBeNull();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(hoisted.reconcile).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(hoisted.reconcile).toHaveBeenCalledTimes(2);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    });
    expect(hoisted.reconcile).toHaveBeenCalledTimes(3);

    act(() => root.unmount());
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pointerdown"));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    });
    expect(hoisted.reconcile).toHaveBeenCalledTimes(3);
    expect(hoisted.controller?.dispose).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });
});
