// @vitest-environment jsdom
/**
 * @file settings-titlebar-beam.test.tsx
 * @description 设置页标题栏必须位于光晕折射目标内部，而光晕覆盖层/Toast/确认框留在目标外部并同尺寸对齐。
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as AppUiModule from "@md-editor/app-ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const refractionRef = { current: null as HTMLElement | null };
  return {
    refractionRef,
    clearCardTriggers: vi.fn(),
    handleCloudComplete: vi.fn(),
    handleLocalComplete: vi.fn(),
    beamTrigger: {
      id: "beam-titlebar-layout",
      originX: 12,
      originY: 20,
      intensity: "full" as const,
    },
    ctrl: null as Record<string, unknown> | null,
  };
});

function EmptySettingsPanel() {
  return null;
}

vi.mock("@md-editor/app-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof AppUiModule>()),
  ConfirmActionDialog: ({ confirmation }: { readonly confirmation: unknown }) =>
    confirmation ? createElement("div", { "data-confirm-dialog-stub": "" }) : null,
}));

vi.mock("@md-editor/app-ui/settings", () => ({
  SettingsShell: ({
    title,
    onSelectTab,
    onClose,
    onSave,
  }: {
    readonly title?: string;
    readonly onSelectTab?: (index: number) => void;
    readonly onClose?: () => void;
    readonly onSave?: () => void;
  }) =>
    createElement(
      "div",
      { "data-settings-shell-stub": "", "data-title": title },
      createElement("button", {
        "data-testid": "shell-select-tab",
        onClick: () => onSelectTab?.(0),
      }),
      createElement("button", {
        "data-testid": "shell-close",
        onClick: () => onClose?.(),
      }),
      createElement("button", {
        "data-testid": "shell-save",
        onClick: () => onSave?.(),
      }),
    ),
  EditorSettingsPanel: EmptySettingsPanel,
  AppearanceSettingsPanel: EmptySettingsPanel,
  PluginSettingsPanel: EmptySettingsPanel,
  ShortcutSettingsPanel: EmptySettingsPanel,
  GeneralSettingsPanel: EmptySettingsPanel,
}));

vi.mock("@md-editor/app-ui/ai-beam", () => ({
  AiActivationBeamOverlay: ({ trigger }: { readonly trigger: unknown }) =>
    trigger ? createElement("div", { "data-ai-beam-state": "running" }) : null,
}));

vi.mock("../../src/app/ai/use-ai-settings-beam", () => ({
  useAiSettingsBeam: () => ({
    fullTrigger: mocks.beamTrigger,
    cloudTrigger: null,
    localTrigger: null,
    cancelToken: 0,
    refractionTargetRef: mocks.refractionRef,
    notifyEngineToggle: vi.fn(),
    handleFullComplete: vi.fn(),
    handleCloudComplete: mocks.handleCloudComplete,
    handleLocalComplete: mocks.handleLocalComplete,
    clearCardTriggers: mocks.clearCardTriggers,
  }),
}));

vi.mock("../../src/app/controller/useSettingsController", () => ({
  useSettingsController: () => mocks.ctrl,
}));

vi.mock("../../src/app/controller/useToast", () => ({
  useToast: () => ({
    toast: { id: 1, message: "toast" },
    showToast: vi.fn(),
  }),
}));

vi.mock("../../src/app/AppWindowChrome", () => ({
  EditorToast: () => createElement("div", { "data-toast-marker": "" }),
}));

vi.mock("../../src/app/settings/settings-target-navigation", () => ({
  subscribeToSettingsTarget: () => () => {},
}));

vi.mock("../../src/app/updates/presentation", () => ({
  isVersionSkipped: () => false,
}));

vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: { shortcuts: [] },
    updateStatus: { currentVersion: "0.30.0", state: "idle" },
    skipUpdateVersion: vi.fn(),
    updatePromptState: {},
    lastCheckedAt: null,
  }),
}));

import { SettingsPage } from "../../src/components/SettingsDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const themeDraft = {
  mode: "light",
  light: { source: "builtin", builtinTheme: "paper-light", customCssPath: null },
  dark: { source: "builtin", builtinTheme: "charcoal-dark", customCssPath: null },
};

function makeController(): Record<string, unknown> {
  const noop = vi.fn();
  return {
    themeDraft,
    aiSettingsDraft: {
      cloudEnabled: false,
      localModel: { enabled: false },
    },
    pendingConfirmation: { title: "确认", description: "说明", confirmLabel: "确认" },
    resolvePendingConfirmation: noop,
    closeSettings: noop,
    hideSettingsWindowAfterRollback: noop,
    saveSettings: noop,
    isSavingSettings: false,
    settingsErrorMessage: null,
    editorSettingsDraft: {
      wysiwygFontSize: 17,
      proseFontFamily: "",
      codeFontFamily: "",
      showCodeBlockLineNumbers: false,
      showInlineStyleMarkers: false,
      enableMarkdownLint: true,
    },
    setEditorSettingsDraft: noop,
    assetsDirectoryDraft: "assets",
    setAssetsDirectoryDraft: noop,
    dictationDraft: { enabled: false, locale: null, hapticFeedback: true },
    setDictationDraft: noop,
    pluginsDraft: { enabled: {} },
    togglePluginDraft: noop,
    setThemeDraft: noop,
    setAiSettingsDraft: noop,
    allModelStatuses: {},
    systemSpecs: null,
    isCheckingModelUpdates: false,
    isLocalModelActionPending: false,
    downloadLocalModel: noop,
    cancelLocalModelDownload: noop,
    deleteLocalModel: noop,
    checkLocalModelUpdates: noop,
    localAiRuntimeStatus: null,
    isLocalRuntimeActionPending: false,
    isCheckingRuntimeUpdate: false,
    isRuntimeAutoDownloading: false,
    checkLocalRuntimeUpdate: noop,
    downloadLocalRuntime: noop,
    cancelLocalRuntimeDownload: noop,
    deleteLocalRuntime: noop,
    localDataSummary: {
      hasData: false,
      hasKnownSize: false,
      sizeBytes: 0,
      runtimeInstalled: false,
      downloadedModelIds: [],
      hasProfile: false,
    },
    isClearingLocalData: false,
    clearLocalData: noop,
    setMcpBridgeDraft: noop,
    shortcutDrafts: {},
    captureShortcutDraft: noop,
    resetShortcutDraft: noop,
    updateSettingsDraft: {},
    setUpdateSettingsDraft: noop,
    runUpdateCheck: noop,
    installUpdate: noop,
    languageDraft: "zh",
    setLanguageDraft: noop,
    errorReportingDraft: { enabled: false },
    setErrorReportingDraft: noop,
    chooseThemeCss: noop,
    clearThemeCss: noop,
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  mocks.clearCardTriggers.mockClear();
  mocks.handleCloudComplete.mockClear();
  mocks.handleLocalComplete.mockClear();
  mocks.ctrl = makeController();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderPage(titleBar: ReactNode) {
  await act(async () => {
    root.render(
      createElement(SettingsPage, {
        surface: "settings-window",
        showTitleHeader: false,
        titleBar,
      }),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("SettingsPage titlebar beam layout", () => {
  it("renders titleBar inside the refraction target and keeps overlay/toast/confirm outside", async () => {
    await renderPage(
      createElement("div", {
        "data-tauri-drag-region": "",
        "data-testid": "host-title-bar",
      }),
    );

    const rootEl = container.firstElementChild as HTMLElement;
    expect(rootEl.className).toContain("relative");
    expect(rootEl.className).toContain("flex");
    expect(rootEl.className).toContain("h-full");
    expect(rootEl.className).toContain("w-full");
    expect(rootEl.className).toContain("flex-col");
    expect(rootEl.className).toContain("overflow-hidden");

    const target = container.querySelector<HTMLElement>("[data-ai-refraction-target]");
    expect(target).not.toBeNull();
    expect(target?.className).toContain("relative");
    expect(target?.className).toContain("h-full");
    expect(target?.parentElement).toBe(rootEl);

    const titleBar = container.querySelector<HTMLElement>('[data-testid="host-title-bar"]');
    const shell = container.querySelector<HTMLElement>("[data-settings-shell-stub]");
    expect(titleBar).not.toBeNull();
    expect(shell).not.toBeNull();
    // 标题栏先于设置骨架，且都位于折射目标内部（从 y=0 覆盖标题栏与内容区）。
    expect(target?.contains(titleBar)).toBe(true);
    expect(target?.contains(shell)).toBe(true);
    expect(target?.children[0]).toBe(titleBar);
    expect(target?.children[1]).toBe(shell);

    // 激活后的光晕覆盖层挂在同尺寸的 relative 根节点下，而不是折射目标内部（避免滤镜反噬自身）。
    const overlay = container.querySelector<HTMLElement>('[data-ai-beam-state="running"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.parentElement).toBe(rootEl);
    expect(target?.contains(overlay)).toBe(false);

    // Toast 与确认对话框同样留在折射目标外部，避免被 SVG 位移滤镜扭曲。
    const toast = container.querySelector<HTMLElement>("[data-toast-marker]");
    const confirm = container.querySelector<HTMLElement>("[data-confirm-dialog-stub]");
    expect(toast).not.toBeNull();
    expect(confirm).not.toBeNull();
    expect(target?.contains(toast)).toBe(false);
    expect(target?.contains(confirm)).toBe(false);
  });

  describe("SettingsPage card beam trigger cleanup", () => {
    it("clears card triggers when selecting a tab, closing, or saving", async () => {
      await renderPage(undefined);
      const selectTab = container.querySelector<HTMLButtonElement>(
        '[data-testid="shell-select-tab"]',
      );
      const close = container.querySelector<HTMLButtonElement>('[data-testid="shell-close"]');
      const save = container.querySelector<HTMLButtonElement>('[data-testid="shell-save"]');
      expect(selectTab).not.toBeNull();
      expect(close).not.toBeNull();
      expect(save).not.toBeNull();

      act(() => selectTab?.click());
      expect(mocks.clearCardTriggers).toHaveBeenCalledTimes(1);
      act(() => close?.click());
      expect(mocks.clearCardTriggers).toHaveBeenCalledTimes(2);
      act(() => save?.click());
      expect(mocks.clearCardTriggers).toHaveBeenCalledTimes(3);
    });
  });
});
