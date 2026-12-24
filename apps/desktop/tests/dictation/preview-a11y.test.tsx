// @vitest-environment jsdom
/**
 * @file preview-a11y.test.tsx
 * @description 听写浮条的动作分流与 ARIA 契约。
 *
 * 浮条常态是纯展示（状态由 `dictation-live` 播报），因此对读屏器隐藏；
 * 但权限/可用性错误态里有一个**可聚焦**的动作按钮——可聚焦内容不能落在
 * `aria-hidden="true"` 容器内，否则违反 ARIA 规范，读屏器也拿不到那个按钮。
 *
 * 这里逐条钉住：纯展示态隐藏、系统级错误直达 macOS 系统设置且携带精确 target、
 * 应用内授权/语言错误跳 Inkpoint 编辑器设置、以及点击按钮会先关掉浮条。
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DictationController } from "../../src/dictation/controller";
import type { DictationEditorAdapter } from "../../src/dictation/editor-adapter";
import { dictationErrorAction } from "../../src/dictation/messages";
import type {
  DictationBridge,
  DictationPrepareStatus,
  DictationSystemSettingsTarget,
} from "../../src/dictation/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class StubBridge implements DictationBridge {
  prepareImpl: () => Promise<DictationPrepareStatus> = async () => "ready";
  prepare(input: { locale: string; requestAccess: boolean }) {
    void input;
    return this.prepareImpl();
  }
  async start(): Promise<void> {}
  async stop(): Promise<boolean> {
    return true;
  }
}

const editor: DictationEditorAdapter = {
  canArm: () => true,
  capture: () => ({ ok: false, reason: "blocked" }),
  isTargetValid: () => false,
  resolveContext: () => "prose",
  commit: () => ({ status: "stale" }),
};

let root: Root;
let container: HTMLDivElement;

function mount(
  controller: DictationController,
  handlers: {
    readonly onOpenSettings?: () => void;
    readonly onOpenSystemSettings?: (target: DictationSystemSettingsTarget) => void;
  } = {},
) {
  act(() => {
    root.render(
      <DictationPreviewHost
        controller={controller}
        onOpenSettings={handlers.onOpenSettings}
        onOpenSystemSettings={handlers.onOpenSystemSettings}
      />,
    );
  });
}

function DictationPreviewHost({
  controller,
  onOpenSettings,
  onOpenSystemSettings,
}: {
  readonly controller: DictationController;
  readonly onOpenSettings?: () => void;
  readonly onOpenSystemSettings?: (target: DictationSystemSettingsTarget) => void;
}) {
  const { DictationPreview } = previewModule;
  return (
    <>
      <div data-dictation-overlay-root />
      <DictationPreview
        controller={controller}
        onOpenSettings={onOpenSettings}
        onOpenSystemSettings={onOpenSystemSettings}
      />
    </>
  );
}

let previewModule: PreviewModule;

type PreviewModule = {
  readonly DictationPreview: (props: {
    readonly controller: DictationController;
    readonly onOpenSettings?: () => void;
    readonly onOpenSystemSettings?: (target: DictationSystemSettingsTarget) => void;
  }) => ReactElement;
};

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

const previewBar = () => container.querySelector<HTMLElement>('[data-testid="dictation-preview"]');
const actionButton = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="dictation-open-settings"]');

async function setupError(code: DictationPrepareStatus): Promise<DictationController> {
  const bridge = new StubBridge();
  const controller = new DictationController({ bridge, editor, format: (input) => input.text });
  controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
  await act(async () => {
    await flush();
  });
  bridge.prepareImpl = async () => code;
  await act(async () => {
    await controller.refreshPermission(false);
    await flush();
  });
  return controller;
}

beforeEach(async () => {
  previewModule = await import("../../src/dictation/DictationPreview");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("dictation error action routing", () => {
  it("maps each failure code to the exact settings destination or none", () => {
    expect(dictationErrorAction("unavailable")).toEqual({
      kind: "systemSettings",
      target: "dictation",
    });
    expect(dictationErrorAction("microphoneDenied")).toEqual({
      kind: "systemSettings",
      target: "microphone",
    });
    expect(dictationErrorAction("speechDenied")).toEqual({
      kind: "systemSettings",
      target: "speechRecognition",
    });
    expect(dictationErrorAction("permissionRequired")).toEqual({ kind: "appSettings" });
    expect(dictationErrorAction("unsupported")).toEqual({ kind: "appSettings" });
    for (const appLevel of [
      "localeUnsupported",
      "resourcesRequired",
      "resourceDownloadFailed",
    ] as const) {
      expect(dictationErrorAction(appLevel)).toEqual({ kind: "appSettings" });
    }
    // macOS 26+ backend/no-device failures must not route to Keyboard Dictation.
    expect(dictationErrorAction("backendUnavailable")).toBeNull();
    expect(dictationErrorAction("noAudioDevice")).toBeNull();
    for (const none of [
      "failed",
      "busy",
      "noSpeech",
      "timeout",
      "cancelled",
      "stale",
      "composing",
      "noEditor",
      "blocked",
      null,
    ] as const) {
      expect(dictationErrorAction(none)).toBeNull();
    }
  });
});

describe("dictation preview ARIA and action buttons", () => {
  it("keeps the purely visual bar aria-hidden when there is no focusable action", async () => {
    // 没有回调 ⇒ 即使错误态也没有按钮，浮条保持纯展示语义。
    const controller = await setupError("speechDenied");
    mount(controller);
    await act(async () => {
      controller.handleHoldStart("body");
      await flush();
    });
    const bar = previewBar();
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("data-phase")).toBe("error");
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
    expect(actionButton()).toBeNull();
  });

  it("routes system-level errors to macOS System Settings with exact targets", async () => {
    const cases: readonly [DictationPrepareStatus, DictationSystemSettingsTarget][] = [
      ["unavailable", "dictation"],
      ["microphoneDenied", "microphone"],
      ["speechDenied", "speechRecognition"],
    ];
    for (const [code, expectedTarget] of cases) {
      const controller = await setupError(code);
      const appSettingsCalls: string[] = [];
      const systemSettingsCalls: DictationSystemSettingsTarget[] = [];
      mount(controller, {
        onOpenSettings: () => appSettingsCalls.push("settings"),
        onOpenSystemSettings: (target) => systemSettingsCalls.push(target),
      });
      await act(async () => {
        controller.handleHoldStart("body");
        await flush();
      });

      const button = actionButton();
      expect(button).not.toBeNull();
      expect(button?.tagName).toBe("BUTTON");
      expect(button?.textContent).toBe("打开系统设置");
      expect(button?.getAttribute("data-action-kind")).toBe("system-settings");
      expect(button?.getAttribute("data-system-settings-target")).toBe(expectedTarget);
      // 按钮必须真的可聚焦，且宿主与按钮都不在 aria-hidden 子树里。
      expect(previewBar()?.closest('[aria-hidden="true"]')).toBeNull();
      expect(button?.closest('[aria-hidden="true"]')).toBeNull();
      button?.focus();
      expect(document.activeElement).toBe(button);

      act(() => button?.click());
      await act(async () => {
        await flush();
      });
      expect(systemSettingsCalls).toEqual([expectedTarget]);
      expect(appSettingsCalls).toEqual([]);
      // 点击后浮条立刻消失。
      expect(previewBar()).toBeNull();
      expect(controller.getState().phase).toBe("idle");
    }
  });

  it("routes app-level permission and language errors to Inkpoint editor settings", async () => {
    for (const code of [
      "permissionRequired",
      "unsupported",
      "localeUnsupported",
      "resourcesRequired",
    ] as const) {
      const controller = await setupError(code);
      const appSettingsCalls: string[] = [];
      const systemSettingsCalls: DictationSystemSettingsTarget[] = [];
      mount(controller, {
        onOpenSettings: () => appSettingsCalls.push("settings"),
        onOpenSystemSettings: (target) => systemSettingsCalls.push(target),
      });
      await act(async () => {
        controller.handleHoldStart("body");
        await flush();
      });

      const button = actionButton();
      expect(button).not.toBeNull();
      expect(button?.textContent).toBe("打开设置");
      expect(button?.getAttribute("data-action-kind")).toBe("app-settings");
      expect(button?.getAttribute("data-system-settings-target")).toBeNull();
      expect(previewBar()?.closest('[aria-hidden="true"]')).toBeNull();
      expect(button?.closest('[aria-hidden="true"]')).toBeNull();

      act(() => button?.click());
      await act(async () => {
        await flush();
      });
      expect(appSettingsCalls).toEqual(["settings"]);
      expect(systemSettingsCalls).toEqual([]);
      expect(previewBar()).toBeNull();
      expect(controller.getState().phase).toBe("idle");
    }
  });

  it("shows macOS 26+ backend/no-device reasons without guiding to Keyboard Dictation", async () => {
    for (const [code, needle] of [
      ["backendUnavailable", "本机听写服务暂不可用"],
      ["noAudioDevice", "未找到麦克风或音频输入设备"],
    ] as const) {
      const controller = await setupError(code);
      mount(controller);
      await act(async () => {
        controller.handleHoldStart("body");
        await flush();
      });
      const bar = previewBar();
      expect(bar?.textContent).toContain(needle);
      expect(bar?.textContent).not.toContain("键盘 > 听写");
      expect(bar?.textContent).not.toContain("Keyboard > Dictation");
      // No actionable destination for these newer reasons.
      expect(actionButton()).toBeNull();
      expect(bar?.getAttribute("aria-hidden")).toBe("true");
      act(() => {
        controller.cancelActive("escape");
      });
      await act(async () => {
        await flush();
      });
    }
  });

  it("does not expose a system settings button when the bridge provides no callback", async () => {
    const controller = await setupError("unavailable");
    const appSettingsCalls: string[] = [];
    mount(controller, { onOpenSettings: () => appSettingsCalls.push("settings") });
    await act(async () => {
      controller.handleHoldStart("body");
      await flush();
    });
    // 系统级错误没有 onOpenSystemSettings 时不能退回打开 Inkpoint 设置。
    expect(actionButton()).toBeNull();
    expect(appSettingsCalls).toEqual([]);
    expect(previewBar()?.getAttribute("aria-hidden")).toBe("true");
  });
});
