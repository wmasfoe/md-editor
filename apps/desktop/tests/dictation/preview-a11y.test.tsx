// @vitest-environment jsdom
/**
 * @file preview-a11y.test.tsx
 * @description 听写浮条的 ARIA 契约。
 *
 * 浮条常态是纯展示（状态由 `dictation-live` 播报），因此对读屏器隐藏；
 * 但权限/可用性错误态里有一个**可聚焦**的「打开设置」按钮——可聚焦内容不能落在
 * `aria-hidden="true"` 容器内，否则违反 ARIA 规范，读屏器也拿不到那个按钮。
 *
 * 这里逐条钉住：纯展示态隐藏、错误态可见可访问、以及点击按钮会先关掉浮条。
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DictationController } from "../../src/dictation/controller";
import type { DictationEditorAdapter } from "../../src/dictation/editor-adapter";
import type { DictationBridge, DictationPrepareStatus } from "../../src/dictation/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class StubBridge implements DictationBridge {
  prepareImpl: () => Promise<DictationPrepareStatus> = async () => "ready";
  prepare(input: { locale: string; requestAccess: boolean }) {
    void input;
    return this.prepareImpl();
  }
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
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

function mount(controller: DictationController, onOpenSettings?: () => void) {
  act(() => {
    root.render(<DictationPreviewHost controller={controller} onOpenSettings={onOpenSettings} />);
  });
}

function DictationPreviewHost({
  controller,
  onOpenSettings,
}: {
  readonly controller: DictationController;
  readonly onOpenSettings?: () => void;
}) {
  const { DictationPreview } = previewModule;
  return (
    <>
      <div data-dictation-overlay-root />
      <DictationPreview controller={controller} onOpenSettings={onOpenSettings} />
    </>
  );
}

let previewModule: PreviewModule;

type PreviewModule = {
  readonly DictationPreview: (props: {
    readonly controller: DictationController;
    readonly onOpenSettings?: () => void;
  }) => ReactElement;
};

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

const previewBar = () => container.querySelector<HTMLElement>('[data-testid="dictation-preview"]');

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

describe("dictation preview ARIA", () => {
  it("keeps the purely visual bar aria-hidden when there is no focusable action", async () => {
    const bridge = new StubBridge();
    const controller = new DictationController({ bridge, editor, format: (input) => input.text });
    controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    await act(async () => {
      await flush();
    });
    // 没有 onOpenSettings ⇒ 即使错误态也没有按钮，浮条保持纯展示语义。
    bridge.prepareImpl = async () => "speechDenied";
    await act(async () => {
      await controller.refreshPermission(false);
      await flush();
    });
    mount(controller);
    await act(async () => {
      controller.handleHoldStart("body");
      await flush();
    });
    const bar = previewBar();
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("data-phase")).toBe("error");
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector('[data-testid="dictation-open-settings"]')).toBeNull();
  });

  it("exposes an accessible Open Settings button and closes the bar on click", async () => {
    const bridge = new StubBridge();
    const controller = new DictationController({ bridge, editor, format: (input) => input.text });
    controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    await act(async () => {
      await flush();
    });
    bridge.prepareImpl = async () => "microphoneDenied";
    await act(async () => {
      await controller.refreshPermission(false);
      await flush();
    });
    const opened: string[] = [];
    mount(controller, () => opened.push("settings"));
    await act(async () => {
      controller.handleHoldStart("body");
      await flush();
    });

    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="dictation-open-settings"]',
    );
    expect(button).not.toBeNull();
    expect(button?.tagName).toBe("BUTTON");
    expect(button?.textContent).toBe("打开设置");
    // 按钮必须真的可聚焦，且不在 aria-hidden 子树里。
    expect(button?.closest('[aria-hidden="true"]')).toBeNull();
    button?.focus();
    expect(document.activeElement).toBe(button);

    act(() => button?.click());
    await act(async () => {
      await flush();
    });
    expect(opened).toEqual(["settings"]);
    // 点击后浮条立刻消失。
    expect(previewBar()).toBeNull();
    expect(controller.getState().phase).toBe("idle");
  });
});
