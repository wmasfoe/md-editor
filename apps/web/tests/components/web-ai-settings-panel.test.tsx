// @vitest-environment jsdom
/**
 * Web 端 AI 设置渐进式披露、光晕触发/打断与云端连接测试回归。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSettingsDialog } from "../../src/components/WebSettingsDialog";
import { DEFAULT_WEB_SETTINGS, type WebSettings } from "../../src/lib/web-settings";
import { webAiService } from "../../src/lib/web-ai-service";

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

function renderDialog(settings: WebSettings = DEFAULT_WEB_SETTINGS): void {
  act(() => {
    root.render(
      <WebSettingsDialog open onClose={vi.fn()} settings={settings} onSaveSettings={vi.fn()} />,
    );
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
  const input = container.querySelector<HTMLInputElement>('[data-testid="web-ai-cloud-switch"]');
  expect(input).not.toBeNull();
  return input!;
}

function getPanelState(): string | undefined {
  return container.querySelector<HTMLElement>('[data-testid="web-ai-cloud-panel"]')?.dataset.state;
}

function getCapabilitiesState(): string | undefined {
  return container.querySelector<HTMLElement>('[data-testid="web-ai-capabilities-region"]')?.dataset
    .state;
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
    if (this.matches("input[data-testid='web-ai-cloud-switch']")) {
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
  document.documentElement.removeAttribute("data-theme-scheme");
  document.documentElement.classList.remove("dark", "light");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Web AI settings progressive disclosure", () => {
  it("新用户默认云端 AI 关闭，云端配置与写作能力均保持收起且不触发光晕", () => {
    renderDialog();
    selectAiTab();

    expect(getCloudSwitch().checked).toBe(false);
    expect(getPanelState()).toBe("closed");
    expect(getCapabilitiesState()).toBe("closed");
    expect(container.querySelector("[data-ai-beam-state]")).toBeNull();
    expect(container.querySelector('[data-testid="editor-activation-haptic-switch"]')).toBeNull();
    expect(container.textContent).not.toContain("开启 AI 时提供触感反馈");
  });

  it("开启云端 AI 后平滑展开配置与写作能力，并触发 full 光晕", () => {
    renderDialog();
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
    // 光晕覆盖在设置弹窗容器几何范围内（相对弹窗 rect 定位）。
    const beamHost = beam!.parentElement;
    expect(beamHost?.style.left).toBe("100px");
    expect(beamHost?.style.top).toBe("80px");
    expect(beamHost?.style.width).toBe("880px");
    expect(beamHost?.style.height).toBe("640px");

    // 写作能力卡片内的两个子开关可用。
    const editing = container.querySelector<HTMLInputElement>(
      '[data-testid="web-ai-feature-editing"]',
    );
    expect(editing).not.toBeNull();
    expect(editing!.checked).toBe(true);
    act(() => {
      editing!.click();
    });
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="web-ai-feature-editing"]')!.checked,
    ).toBe(false);
  });

  it("中途关闭云端 AI 时递增 cancelToken，180ms 柔和淡出打断光晕", () => {
    renderDialog();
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

    // 180ms 淡出期间不硬切。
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
    const settings: WebSettings = {
      ...DEFAULT_WEB_SETTINGS,
      ai: {
        ...DEFAULT_WEB_SETTINGS.ai,
        cloudEnabled: true,
        enabled: true,
        endpoints: {
          ...DEFAULT_WEB_SETTINGS.ai.endpoints,
          openai: {
            ...DEFAULT_WEB_SETTINGS.ai.endpoints.openai,
            apiKey: "sk-test",
          },
        },
      },
    };
    renderDialog(settings);
    selectAiTab();

    const spy = vi.spyOn(webAiService, "testConnection").mockResolvedValue({
      ok: true,
      message: "连接成功",
      latencyMs: 12,
    });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="web-ai-test-connection"]',
    );
    expect(button).not.toBeNull();

    await act(async () => {
      button!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0].cloudEnabled).toBe(true);
    expect(spy.mock.calls[0]?.[1]).toEqual({ targetOverride: "cloud" });
  });

  it("操作音效默认关闭、草稿拨动即时生效并在取消时恢复为持久化值", () => {
    renderDialog();
    expect(soundMock.play).not.toHaveBeenCalled();
    const switchInput = container.querySelector<HTMLInputElement>(
      '[data-testid="editor-operation-sound-switch"]',
    );
    expect(switchInput).not.toBeNull();
    expect(switchInput!.checked).toBe(false);
    expect(container.textContent).toContain("接受 AI 补全、应用 AI 修复或开启 AI 时播放提示音");

    act(() => {
      switchInput!.click();
    });
    expect(soundMock.setEnabled).toHaveBeenLastCalledWith(true);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="editor-operation-sound-switch"]')!
        .checked,
    ).toBe(true);

    const cancelButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "取消",
    );
    expect(cancelButton).toBeTruthy();
    act(() => {
      cancelButton!.click();
    });
    expect(soundMock.setEnabled).toHaveBeenLastCalledWith(false);
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="editor-operation-sound-switch"]')!
        .checked,
    ).toBe(false);
    expect(soundMock.play).not.toHaveBeenCalled();
  });

  it("重置演示统一回滚未保存音效与设置草稿，重开后回到持久化状态", () => {
    const onClose = vi.fn();
    const onReset = vi.fn();
    const onSaveSettings = vi.fn();
    const persisted = DEFAULT_WEB_SETTINGS;
    act(() => {
      root.render(
        <WebSettingsDialog
          open
          onClose={onClose}
          settings={persisted}
          onSaveSettings={onSaveSettings}
          onReset={onReset}
        />,
      );
    });
    const soundSwitch = () =>
      container.querySelector<HTMLInputElement>('[data-testid="editor-operation-sound-switch"]')!;
    expect(soundSwitch().checked).toBe(false);

    act(() => {
      soundSwitch().click();
    });
    expect(soundMock.setEnabled).toHaveBeenLastCalledWith(true);
    expect(soundSwitch().checked).toBe(true);

    const selectTab = (prefix: string) => {
      const tab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
        item.textContent?.trim().startsWith(prefix),
      );
      expect(tab, `tab ${prefix}`).toBeTruthy();
      act(() => tab!.click());
    };
    selectTab("通用");
    const resetButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "恢复初始演示内容",
    );
    expect(resetButton).toBeTruthy();
    act(() => {
      resetButton!.click();
    });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSaveSettings).not.toHaveBeenCalled();
    expect(soundMock.setEnabled).toHaveBeenLastCalledWith(false);
    selectTab("编辑器");
    expect(soundSwitch().checked).toBe(false);

    // 重开弹窗（父级未保存设置）：本地草稿与真实音效开关都回到持久化关闭状态。
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <WebSettingsDialog
          open
          onClose={vi.fn()}
          settings={persisted}
          onSaveSettings={vi.fn()}
          onReset={vi.fn()}
        />,
      );
    });
    expect(soundSwitch().checked).toBe(false);
  });

  it("开启云端 AI 的 0→1 只响一次 Soft thump；关闭与再次开启按新的 0→1 计数", () => {
    renderDialog();
    selectAiTab();
    expect(soundMock.play).not.toHaveBeenCalled();

    act(() => {
      getCloudSwitch().click();
    });
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(soundMock.play).toHaveBeenLastCalledWith("soft-thump", {
      actionId: expect.stringMatching(/^web-ai-cloud-/),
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
