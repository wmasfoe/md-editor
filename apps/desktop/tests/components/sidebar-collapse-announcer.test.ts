// @vitest-environment jsdom
/**
 * @file sidebar-collapse-announcer.test.ts
 * @description 收起侧栏的无障碍收尾（`SidebarCollapseAnnouncer`）：礼貌播报 + 焦点交还 + 打断。
 *
 * 收起不再播飞行动效，但这两件事仍然只在「真的收起了一次」时发生（§9）：
 * 1. 播报「侧栏已收起，可从窗口左缘展开」；
 * 2. 收起瞬间焦点在侧栏里 → 把焦点交还编辑器（否则焦点会掉进 body 的黑洞）；
 * 3. 焦点不在侧栏里 → 不抢焦点；
 * 4. 展开 / 任意打断 → 立刻取消停留窗口。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarCollapseAnnouncer } from "../../src/components/AppSidebar/SidebarCollapseAnnouncer";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../src/app/stores/sidebar-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function waitFor(check: () => boolean, timeoutMs = 600): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await act(async () => sleep(20));
  }
  expect(check()).toBe(true);
}

async function render(props: { readonly onRestoreEditorFocus?: () => void } = {}) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(SidebarCollapseAnnouncer, props)));
}

function beginCollapse(focusInSidebar = false) {
  useSidebarChromeStore.getState().beginCollapse({ holdMs: 900, focusInSidebar });
}

const status = () =>
  container?.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? null;

beforeEach(() => {
  useSidebarStore.setState({ isSidebarVisible: true });
  useSidebarChromeStore.setState({
    hold: null,
    announcementId: 0,
    lastToggleAt: Number.NEGATIVE_INFINITY,
    focusInSidebar: false,
    revealFocusRequest: 0,
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("礼貌播报", () => {
  it("收起后播报「侧栏已收起，可从窗口左缘展开」", async () => {
    await render();
    expect(status()).toBe("");
    await act(async () => beginCollapse());
    expect(status()).toBe("侧栏已收起，可从窗口左缘展开");
  });

  it("播报区对读屏可见、视觉上不可见", async () => {
    await render();
    const node = container!.querySelector<HTMLElement>('[role="status"]');
    expect(node?.getAttribute("aria-live")).toBe("polite");
    expect(node?.className).toMatch(/\bsr-only\b/u);
  });
});

describe("焦点交还", () => {
  it("收起前焦点在侧栏内 → 把焦点交还编辑器", async () => {
    const onRestoreEditorFocus = vi.fn();
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(true));
    await waitFor(() => onRestoreEditorFocus.mock.calls.length > 0);
    expect(onRestoreEditorFocus).toHaveBeenCalledTimes(1);
  });

  it("收起前焦点不在侧栏内 → 不抢焦点", async () => {
    const onRestoreEditorFocus = vi.fn();
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(false));
    await act(async () => sleep(60));
    expect(onRestoreEditorFocus).not.toHaveBeenCalled();
  });
});

describe("打断", () => {
  it("展开立刻取消停留窗口", async () => {
    await render();
    // 真实的收起顺序：侧栏先变折叠，再重新展开
    await act(async () => useSidebarStore.setState({ isSidebarVisible: false }));
    await act(async () => beginCollapse());
    expect(useSidebarChromeStore.getState().hold).not.toBeNull();

    await act(async () => useSidebarStore.setState({ isSidebarVisible: true }));
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });
});
