// @vitest-environment jsdom
/**
 * uTools AI 设置渐进式披露、光晕触发/打断与连接测试回归。
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsModal } from "../../src/components/SettingsModal";
import { UtoolsAiSettingsPanel } from "../../src/components/UtoolsAiSettingsPanel";
import { DEFAULT_UTOOLS_SETTINGS, type UtoolsSettings } from "../../src/utools/db-storage";
import { utoolsAiService } from "../../src/utools/ai-service";

const soundMock = vi.hoisted(() => ({
  play: vi.fn(),
  setEnabled: vi.fn(),
}));

vi.mock("@md-editor/app-ui/sound", () => ({
  playOperationSound: soundMock.play,
  setOperationSoundEnabled: soundMock.setEnabled,
  playOperationSoundForAiSuggestion: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let nowMs = 1000;
let nextFrameId = 1;
const pendingFrames = new Map<number, FrameRequestCallback>();

function installFrameScheduler(): void {
  nowMs = 1000;
  nextFrameId = 1;
  pendingFrames.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId;
    nextFrameId += 1;
    pendingFrames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    pendingFrames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
}

function installMediaPreferences(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function stepFrames(durationMs: number, stepMs = 16): void {
  const end = nowMs + durationMs;
  while (nowMs < end) {
    nowMs = Math.min(end, nowMs + stepMs);
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    for (const callback of callbacks) callback(nowMs);
  }
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

interface SettingsModalHarnessProps {
  readonly initialSettings?: UtoolsSettings;
}

function SettingsModalHarness({
  initialSettings = DEFAULT_UTOOLS_SETTINGS,
}: SettingsModalHarnessProps) {
  const [settings, setSettings] = useState<UtoolsSettings>(initialSettings);
  const handleUpdateSettings = (
    updater: Partial<UtoolsSettings> | ((prev: UtoolsSettings) => UtoolsSettings),
  ) => {
    setSettings((prev) =>
      typeof updater === "function" ? updater(prev) : { ...prev, ...updater },
    );
  };
  return createElement(SettingsModal, {
    isOpen: true,
    onCancel: vi.fn(),
    onSave: vi.fn(),
    settings,
    onUpdateSettings: handleUpdateSettings,
    onOpenDisclaimer: vi.fn(),
  });
}

function renderModal(initialSettings: UtoolsSettings = DEFAULT_UTOOLS_SETTINGS): void {
  act(() => {
    root.render(createElement(SettingsModalHarness, { initialSettings }));
  });
}

function selectAiTab(): void {
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  const aiTab = tabs.find((tab) => tab.textContent?.trim().startsWith("AI"));
  expect(aiTab, "AI tab should exist").toBeTruthy();
  act(() => {
    aiTab!.click();
  });
}

function getCloudSwitch(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('[data-testid="utools-ai-cloud-switch"]');
  expect(input).not.toBeNull();
  return input!;
}

function getPanelState(): string | undefined {
  return container.querySelector<HTMLElement>('[data-testid="utools-ai-cloud-panel"]')?.dataset
    .state;
}

function getCapabilitiesState(): string | undefined {
  return container.querySelector<HTMLElement>('[data-testid="utools-ai-capabilities-region"]')
    ?.dataset.state;
}

beforeEach(() => {
  soundMock.play.mockClear();
  soundMock.setEnabled.mockClear();
  installFrameScheduler();
  installMediaPreferences();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null as never);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches("section[aria-labelledby='settings-shell-title']")) {
      return makeRect(100, 80, 880, 640);
    }
    if (this.matches("input[data-testid='utools-ai-cloud-switch']")) {
      return makeRect(900, 200, 36, 20);
    }
    return makeRect(0, 0, 0, 0);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  pendingFrames.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.classList.remove("dark", "light");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("uTools AI settings progressive disclosure", () => {
  it("新用户默认云端 AI 关闭，云端配置与写作能力均保持收起且不触发光晕", () => {
    renderModal();
    selectAiTab();

    expect(getCloudSwitch().checked).toBe(false);
    expect(getPanelState()).toBe("closed");
    expect(getCapabilitiesState()).toBe("closed");
    expect(container.querySelector("[data-ai-beam-state]")).toBeNull();
    expect(container.querySelector('[data-testid="editor-activation-haptic-switch"]')).toBeNull();
    expect(container.textContent).not.toContain("开启 AI 时提供触感反馈");
  });

  it("开启云端 AI 后平滑展开配置与写作能力，并触发 full 光晕", () => {
    renderModal();
    selectAiTab();

    act(() => {
      getCloudSwitch().click();
    });

    expect(getCloudSwitch().checked).toBe(true);
    expect(getPanelState()).toBe("open");
    expect(getCapabilitiesState()).toBe("open");

    const beam = container.querySelector<HTMLElement>("[data-ai-beam-state]");
    expect(beam).not.toBeNull();
    expect(beam!.getAttribute("data-ai-beam-state")).toBe("running");
    const beamHost = beam!.parentElement;
    expect(beamHost?.style.left).toBe("100px");
    expect(beamHost?.style.top).toBe("80px");
    expect(beamHost?.style.width).toBe("880px");
    expect(beamHost?.style.height).toBe("640px");

    const editing = container.querySelector<HTMLInputElement>(
      '[data-testid="utools-ai-feature-editing"]',
    );
    expect(editing).not.toBeNull();
    expect(editing!.checked).toBe(true);
    act(() => {
      editing!.click();
    });
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="utools-ai-feature-editing"]')!
        .checked,
    ).toBe(false);
  });

  it("中途关闭云端 AI 时光晕在 180ms 内柔和淡出打断", () => {
    renderModal();
    selectAiTab();

    act(() => {
      getCloudSwitch().click();
    });
    act(() => {
      stepFrames(300);
    });
    expect(
      container.querySelector("[data-ai-beam-state]")?.getAttribute("data-ai-beam-state"),
    ).toBe("running");

    act(() => {
      getCloudSwitch().click();
    });
    expect(getPanelState()).toBe("closed");
    expect(getCapabilitiesState()).toBe("closed");

    act(() => {
      stepFrames(96);
    });
    expect(
      container.querySelector("[data-ai-beam-state]")?.getAttribute("data-ai-beam-state"),
    ).toBe("running");

    act(() => {
      stepFrames(112);
    });
    expect(
      container.querySelector("[data-ai-beam-state]")?.getAttribute("data-ai-beam-state"),
    ).toBe("idle");
  });

  it("测试连接显式指定 targetOverride: cloud", async () => {
    const ai = {
      ...DEFAULT_UTOOLS_SETTINGS.ai,
      cloudEnabled: true,
      enabled: true,
    };
    act(() => {
      root.render(
        createElement(UtoolsAiSettingsPanel, {
          aiSettings: ai,
          onChangeAiSettings: vi.fn(),
          onOpenDisclaimer: vi.fn(),
        }),
      );
    });
    const spy = vi.spyOn(utoolsAiService, "testConnection").mockResolvedValue({
      ok: true,
      message: "连接成功",
      latencyMs: 8,
    });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="utools-ai-test-connection"]',
    );
    expect(button).not.toBeNull();

    await act(async () => {
      button!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ targetOverride: "cloud" });
  });

  it("操作音效开关与云端 AI 0→1 Soft thump 在 uTools 设置中生效", () => {
    renderModal();
    expect(soundMock.play).not.toHaveBeenCalled();
    const soundSwitch = container.querySelector<HTMLInputElement>(
      '[data-testid="editor-operation-sound-switch"]',
    );
    expect(soundSwitch).not.toBeNull();
    expect(soundSwitch!.checked).toBe(false);
    expect(container.textContent).toContain("接受 AI 补全、应用 AI 修复或开启 AI 时播放提示音");
    act(() => {
      soundSwitch!.click();
    });
    expect(soundMock.setEnabled).toHaveBeenLastCalledWith(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="editor-operation-sound-switch"]')!
        .checked,
    ).toBe(true);

    selectAiTab();
    act(() => {
      getCloudSwitch().click();
    });
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(soundMock.play).toHaveBeenLastCalledWith("soft-thump", {
      actionId: expect.stringMatching(/^utools-ai-cloud-/),
    });
    act(() => {
      getCloudSwitch().click();
    });
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    act(() => {
      getCloudSwitch().click();
    });
    expect(soundMock.play).toHaveBeenCalledTimes(2);
  });
});
