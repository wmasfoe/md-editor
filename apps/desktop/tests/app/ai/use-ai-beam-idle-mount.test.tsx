// @vitest-environment jsdom
/**
 * @file use-ai-beam-idle-mount.test.tsx
 * @description 光束懒加载分包的空闲预热挂载：requestIdleCallback 优先，回退 250ms，激活时立即挂载，卸载可取消。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAiBeamIdleMount } from "../../../src/app/ai/use-ai-beam-idle-mount";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function Probe({ active }: { readonly active: boolean }) {
  const shouldMount = useAiBeamIdleMount(active);
  return createElement("span", { "data-testid": "mounted" }, String(shouldMount));
}

function render(active: boolean): void {
  act(() => {
    root.render(createElement(Probe, { active }));
  });
}

function mounted(): string | null {
  return container.querySelector('[data-testid="mounted"]')?.textContent ?? null;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useAiBeamIdleMount", () => {
  it("schedules a requestIdleCallback preload when idle and mounts after callback fires", () => {
    let idleCallback: (() => void) | null = null;
    const cancelIdleCallback = vi.fn();
    const requestIdleCallback = vi.fn((callback: () => void) => {
      idleCallback = callback;
      return 7;
    });
    vi.stubGlobal("requestIdleCallback", requestIdleCallback);
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

    render(false);
    expect(mounted()).toBe("false");
    expect(requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(requestIdleCallback.mock.calls[0]?.[1]).toEqual({ timeout: 1200 });

    act(() => idleCallback?.());
    expect(mounted()).toBe("true");
  });

  it("falls back to setTimeout(..., 250) when requestIdleCallback is unavailable", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.stubGlobal("cancelIdleCallback", undefined);

    render(false);
    expect(mounted()).toBe("false");
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(mounted()).toBe("false");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mounted()).toBe("true");
  });

  it("mounts immediately when active and cancels pending idle work on unmount", () => {
    let idleCallback: (() => void) | null = null;
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn((callback: () => void) => {
        idleCallback = callback;
        return 11;
      }),
    );
    vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

    render(false);
    expect(mounted()).toBe("false");
    render(true);
    expect(mounted()).toBe("true");
    expect(cancelIdleCallback).toHaveBeenCalledWith(11);

    // 激活后即使 trigger 清空，常驻挂载标记仍保留。
    render(false);
    expect(mounted()).toBe("true");
    act(() => idleCallback?.());
    expect(mounted()).toBe("true");
  });
});
