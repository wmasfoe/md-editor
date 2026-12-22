// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DictationGesture, type DictationGestureEnvironment } from "../../src/dictation/gesture";

function pointerEvent(type: string, props: Record<string, unknown> = {}): Event {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true });
  Object.assign(event, {
    pointerId: 1,
    button: 0,
    clientX: 100,
    clientY: 100,
    pointerType: "mouse",
    detail: 1,
    ...props,
  });
  return event;
}

function keyEvent(
  type: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { configurable: true, value: init.keyCode });
  }
  return event;
}

function setup(options: { canArm?: boolean; holdConsumed?: boolean } = {}) {
  document.body.innerHTML = `
    <div data-dictation-editor-root>
      <div class="cm-editor">
        <div class="cm-content">
          <div class="cm-line"><span class="text">alpha</span></div>
        </div>
      </div>
    </div>
  `;
  const editorRoot = document.querySelector<HTMLElement>("[data-dictation-editor-root]")!;
  const line = editorRoot.querySelector<HTMLElement>(".cm-line")!;
  const content = editorRoot.querySelector<HTMLElement>(".cm-content")!;
  Object.assign(editorRoot, {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => true),
  });
  let documentKey = "doc-1";
  let selectionKey = "sel-1";
  const documentListeners = new Set<() => void>();
  const environment: DictationGestureEnvironment = {
    canArm: vi.fn(() => options.canArm ?? true),
    onHoldStart: vi.fn(() => options.holdConsumed ?? true),
    onRelease: vi.fn(),
    onCancel: vi.fn(),
    readDocumentKey: () => documentKey,
    readSelectionKey: () => selectionKey,
    subscribeDocumentChange: (listener) => {
      documentListeners.add(listener);
      return () => documentListeners.delete(listener);
    },
  };
  const gesture = new DictationGesture({
    editorRoot,
    environment,
    now: () => Date.now(),
  });
  return {
    gesture,
    editorRoot,
    content,
    line,
    environment,
    setDocumentKey(key: string) {
      documentKey = key;
    },
    setSelectionKey(key: string) {
      selectionKey = key;
    },
    triggerDocumentChange() {
      for (const listener of documentListeners) listener();
    },
    documentListenerCount: () => documentListeners.size,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function pressBody(env: ReturnType<typeof setup>, props: Record<string, unknown> = {}) {
  env.line.dispatchEvent(pointerEvent("pointerdown", props));
}

function releasePointer(target: EventTarget, props: Record<string, unknown> = {}) {
  target.dispatchEvent(pointerEvent("pointerup", props));
}

function holdBody(env: ReturnType<typeof setup>) {
  pressBody(env);
  vi.advanceTimersByTime(450);
}

describe("body long-press gesture", () => {
  it("starts only at the 450ms threshold and tolerates 6px jitter", () => {
    const env = setup();
    pressBody(env);
    vi.advanceTimersByTime(449);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
    env.line.dispatchEvent(pointerEvent("pointermove", { clientX: 106, clientY: 100 }));
    vi.advanceTimersByTime(1);
    expect(env.environment.onHoldStart).toHaveBeenCalledWith("body");
    expect(env.environment.canArm).toHaveBeenCalledWith("body", expect.anything());
    expect(env.editorRoot.setPointerCapture).toHaveBeenCalledWith(1);
  });

  it("cancels when moving beyond 6px before the threshold", () => {
    const env = setup();
    pressBody(env);
    env.line.dispatchEvent(pointerEvent("pointermove", { clientX: 107, clientY: 100 }));
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
  });

  it("leaves short presses untouched for normal clicks and drags", () => {
    const env = setup();
    pressBody(env);
    expect(env.environment.canArm).toHaveBeenCalledTimes(1);
    releasePointer(env.line);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    env.line.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    vi.advanceTimersByTime(500);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
    expect(env.environment.onCancel).not.toHaveBeenCalled();
  });

  it("bypasses modifiers, non-primary/touch pointers and interactive controls", () => {
    const env = setup();
    pressBody(env, { button: 2 });
    pressBody(env, { shiftKey: true });
    pressBody(env, { metaKey: true });
    pressBody(env, { pointerType: "touch" });
    vi.advanceTimersByTime(450);
    expect(env.environment.canArm).not.toHaveBeenCalled();

    const link = document.createElement("a");
    link.className = "cm-md-link";
    link.href = "#";
    link.textContent = "link";
    env.line.append(link);
    link.dispatchEvent(pointerEvent("pointerdown"));
    const widget = document.createElement("div");
    widget.className = "cm-md-table-widget";
    widget.innerHTML =
      '<div class="cm-md-table-widget__cell-editor" contenteditable="true">cell</div>';
    env.content.append(widget);
    widget.firstElementChild!.dispatchEvent(pointerEvent("pointerdown"));
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    env.line.append(checkbox);
    checkbox.dispatchEvent(pointerEvent("pointerdown"));
    vi.advanceTimersByTime(450);
    expect(env.environment.canArm).not.toHaveBeenCalled();
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
  });

  it("bypasses when the gating callback rejects existing selections or multi-cursor", () => {
    const env = setup({ canArm: false });
    pressBody(env);
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
  });

  it("detects double clicks even when WebKit reports detail 0", () => {
    const env = setup();
    vi.setSystemTime(2_000);
    pressBody(env, { detail: 0 });
    releasePointer(env.line, { detail: 0 });
    vi.advanceTimersByTime(120);
    pressBody(env, { detail: 0 });
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
    expect(env.environment.canArm).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(600);
    pressBody(env, { detail: 0 });
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).toHaveBeenCalledTimes(1);
  });

  it("also skips presses with detail >= 2", () => {
    const env = setup();
    pressBody(env, { detail: 2 });
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
  });

  it("cancels candidate on wheel, dragstart, scroll, force click, extra pointer, cancel and contextmenu", () => {
    const events: Array<readonly [string, (env: ReturnType<typeof setup>) => void]> = [
      ["wheel", () => window.dispatchEvent(new Event("wheel"))],
      ["dragstart", (env) => env.line.dispatchEvent(new Event("dragstart", { bubbles: true }))],
      ["scroll", (env) => env.line.dispatchEvent(new Event("scroll"))],
      [
        "force",
        (env) => env.line.dispatchEvent(new Event("webkitmouseforcedown", { bubbles: true })),
      ],
      ["second-pointer", () => window.dispatchEvent(pointerEvent("pointerdown", { pointerId: 2 }))],
      ["pointercancel", () => window.dispatchEvent(pointerEvent("pointercancel"))],
      [
        "contextmenu",
        (env) => env.line.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
      ],
      ["dblclick", (env) => env.line.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))],
    ];
    for (const [name, trigger] of events) {
      const env = setup();
      pressBody(env);
      trigger(env);
      vi.advanceTimersByTime(450);
      expect(name.length).toBeGreaterThan(0);
      expect(env.environment.onHoldStart).not.toHaveBeenCalled();
      expect(env.documentListenerCount()).toBe(0);
    }
  });

  it("ignores webkitmouseforcewillbegin, which also fires on ordinary presses", () => {
    const env = setup();
    pressBody(env);
    env.line.dispatchEvent(new Event("webkitmouseforcewillbegin", { bubbles: true }));
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).toHaveBeenCalledTimes(1);
  });

  it("cancels candidate on window blur, visibility loss, focus outside and composition start", () => {
    for (const trigger of [
      () => window.dispatchEvent(new Event("blur")),
      () => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
        delete (document as unknown as { visibilityState?: string }).visibilityState;
      },
      () => {
        const outside = document.createElement("button");
        document.body.append(outside);
        outside.focus();
      },
      () => window.dispatchEvent(new Event("compositionstart")),
    ]) {
      const env = setup();
      pressBody(env);
      trigger();
      vi.advanceTimersByTime(450);
      expect(env.environment.onHoldStart).not.toHaveBeenCalled();
      expect(env.documentListenerCount()).toBe(0);
    }
  });

  it("cancels candidate on selection or document change after the click settles", () => {
    const env = setup();
    pressBody(env);
    // A selection change during the initial click is ignored once the baseline is captured.
    vi.advanceTimersByTime(0);
    env.setSelectionKey("sel-2");
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();

    const docEnv = setup();
    pressBody(docEnv);
    docEnv.setDocumentKey("doc-2");
    docEnv.triggerDocumentChange();
    vi.advanceTimersByTime(450);
    expect(docEnv.environment.onHoldStart).not.toHaveBeenCalled();
  });

  it("cancels candidate with Escape without consuming, and suppresses trailing click after a hold", () => {
    const env = setup();
    pressBody(env);
    const escape = keyEvent("keydown", { key: "Escape", code: "Escape" });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(env.environment.onCancel).toHaveBeenCalledWith("body", "escape", {
      escape: true,
      hadSession: false,
    });
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();

    const held = setup();
    holdBody(held);
    releasePointer(held.line);
    expect(held.environment.onRelease).toHaveBeenCalledWith("body");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    held.line.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(801);
    const nextClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    held.line.dispatchEvent(nextClick);
    expect(nextClick.defaultPrevented).toBe(false);
  });

  it("cancels an active holding session on interruptions and reports hadSession", () => {
    const env = setup();
    holdBody(env);
    window.dispatchEvent(new Event("wheel"));
    expect(env.environment.onRelease).not.toHaveBeenCalled();
    expect(env.environment.onCancel).toHaveBeenCalledWith("body", "wheel", {
      escape: false,
      hadSession: true,
    });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    env.line.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it("does not swallow the next independent body click after a canceled hold", () => {
    const interruptionTriggers: Array<(env: ReturnType<typeof setup>) => void> = [
      () => window.dispatchEvent(new Event("wheel")),
      () => window.dispatchEvent(new Event("blur")),
      () => window.dispatchEvent(pointerEvent("pointercancel")),
      () => window.dispatchEvent(keyEvent("keydown", { key: "Escape", code: "Escape" })),
    ];
    for (const trigger of interruptionTriggers) {
      const env = setup();
      holdBody(env);
      trigger(env);
      expect(env.environment.onCancel).toHaveBeenCalled();
      // 取消后没有尾随 click；下一次独立按压必须正常落光标，不能命中旧抑制。
      pressBody(env);
      releasePointer(env.line);
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      env.line.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
    }
  });

  it("cancels holding on lost pointer capture and Escape", () => {
    const captureEnv = setup();
    holdBody(captureEnv);
    window.dispatchEvent(pointerEvent("lostpointercapture"));
    expect(captureEnv.environment.onCancel).toHaveBeenCalledWith("body", "lost-capture", {
      escape: false,
      hadSession: true,
    });

    const escapeEnv = setup();
    holdBody(escapeEnv);
    const escape = keyEvent("keydown", { key: "Escape", code: "Escape" });
    window.dispatchEvent(escape);
    expect(escapeEnv.environment.onCancel).toHaveBeenCalledWith("body", "escape", {
      escape: true,
      hadSession: true,
    });
  });

  it("cancels active selection/document changes and emits nothing if threshold was not consumed", () => {
    const env = setup();
    holdBody(env);
    env.setSelectionKey("sel-3");
    document.dispatchEvent(new Event("selectionchange"));
    expect(env.environment.onCancel).toHaveBeenCalledWith("body", "selection", {
      escape: false,
      hadSession: true,
    });

    const ignored = setup({ holdConsumed: false });
    holdBody(ignored);
    expect(ignored.environment.onHoldStart).toHaveBeenCalledTimes(1);
    releasePointer(ignored.line);
    expect(ignored.environment.onRelease).not.toHaveBeenCalled();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    ignored.line.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it("cleans temporary listeners and document subscriptions on destroy", () => {
    const env = setup();
    pressBody(env);
    expect(env.documentListenerCount()).toBe(1);
    env.gesture.destroy();
    expect(env.documentListenerCount()).toBe(0);
    window.dispatchEvent(new Event("wheel"));
    expect(env.environment.onCancel).not.toHaveBeenCalled();
    vi.mocked(env.environment.canArm).mockClear();
    pressBody(env);
    expect(env.environment.canArm).not.toHaveBeenCalled();
  });
});
describe("body-only trigger surface", () => {
  it("never listens to the removed title-bar button or to Space key holds", () => {
    const env = setup();
    // 顶栏常驻按钮已下线：即使页面里还有同名按钮，手势也不该识别它。
    const stray = document.createElement("button");
    stray.dataset.testid = "dictation-trigger";
    document.body.append(stray);
    stray.dispatchEvent(pointerEvent("pointerdown"));
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
    expect(env.environment.canArm).not.toHaveBeenCalled();

    // 正文里按住 Space 属于普通输入，不是听写触发。
    env.line.dispatchEvent(keyEvent("keydown", { key: " ", code: "Space" }));
    vi.advanceTimersByTime(450);
    expect(env.environment.onHoldStart).not.toHaveBeenCalled();
    expect(env.environment.canArm).not.toHaveBeenCalled();
  });

  it("ignores presses outside the dictation editor root", () => {
    const env = setup();
    const outside = document.createElement("div");
    outside.className = "cm-content";
    const line = document.createElement("div");
    line.className = "cm-line";
    outside.append(line);
    document.body.append(outside);
    line.dispatchEvent(pointerEvent("pointerdown"));
    vi.advanceTimersByTime(450);
    expect(env.environment.canArm).not.toHaveBeenCalled();
  });
});
