// @vitest-environment jsdom
/**
 * @file sidebar-collapse-announcer.test.ts
 * @description 收起侧栏的无障碍收尾（`SidebarCollapseAnnouncer`）：礼貌播报 + 焦点交还 + 打断。
 *
 * 收起不再播飞行动效，但这两件事仍然只在「真的收起了一次」时发生（§9）：
 * 1. 播报「侧栏已收起，可从窗口左缘展开」，而且**每次都真的重新播报**
 *    （live region 文本必须经历「文案 → 空 → 文案」）；同一个 `announcementId` 只播一次，
 *    语言切换 / 重渲染不重播；
 * 2. 切换会让焦点失所 → 把焦点交还编辑器；**没有编辑器（欢迎页）时回落到左缘把手**；
 * 3. 焦点不会失所 → 不抢焦点，也不因回调身份变化再交还一次；
 * 4. 展开 / 任意打断 → 立刻取消停留窗口。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarCollapseAnnouncer } from "../../src/components/AppSidebar/SidebarCollapseAnnouncer";
import { changeLanguage, t } from "@md-editor/i18n";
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

const ANNOUNCEMENT = "侧栏已收起，可从窗口左缘展开";

async function render(props: { readonly onRestoreEditorFocus?: () => boolean } = {}) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(SidebarCollapseAnnouncer, props)));
}

function beginCollapse(focusVacatesOnToggle = false) {
  useSidebarChromeStore.getState().beginCollapse({ holdMs: 900, focusVacatesOnToggle });
  useSidebarStore.setState({ isSidebarVisible: false });
}

/**
 * 把播报区的每一次文本变化按发生顺序记下来。
 *
 * 读屏是靠「live region 文本变了」触发的，只看最终值无法区分「真的重播了」和
 * 「React 写回同一个字符串被 bail out」——两次收起后终值完全一样，必须看中间态。
 */
function recordAnnouncementChanges(node: Element): string[] {
  const changes: string[] = [];
  const observer = new MutationObserver(() => changes.push(node.textContent ?? ""));
  observer.observe(node, { childList: true, characterData: true, subtree: true });
  return changes;
}

const status = () =>
  container?.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? null;

beforeEach(async () => {
  await changeLanguage("zh");
  useSidebarStore.setState({ isSidebarVisible: true });
  useSidebarChromeStore.setState({
    hold: null,
    announcementId: 0,
    focusVacatesOnToggle: false,
    revealFocusRequest: 0,
    handleFocusRequest: 0,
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
    // 先清空、下一帧再写文案：播报晚一帧，但保证 live region 真的变化
    await waitFor(() => status() === ANNOUNCEMENT);
  });

  it("连续收起两次都重新播报：文本经历「文案 → 空 → 文案」", async () => {
    await render();
    const changes = recordAnnouncementChanges(
      container!.querySelector('[role="status"]') as Element,
    );

    await act(async () => beginCollapse());
    await waitFor(() => status() === ANNOUNCEMENT);
    await act(async () => sleep(20)); // 让 MutationObserver 回调落账
    expect(changes).toEqual([ANNOUNCEMENT]);

    await act(async () => beginCollapse());
    await waitFor(() => changes.length >= 3 && status() === ANNOUNCEMENT);
    // 中间必须真的空过一帧：直接写回同一个字符串会被 React bail out，
    // 节点文本不再变化，读屏第二次就不会播报了。
    expect(changes).toEqual([ANNOUNCEMENT, "", ANNOUNCEMENT]);
  });

  it("语言变化不重播：同一个 announcementId 只播一次，切语言也不改写播报区", async () => {
    await render();
    const changes = recordAnnouncementChanges(
      container!.querySelector('[role="status"]') as Element,
    );
    await act(async () => beginCollapse());
    await waitFor(() => status() === ANNOUNCEMENT);
    await act(async () => sleep(20));
    expect(changes).toEqual([ANNOUNCEMENT]);

    // 设置窗口里逐个点语言预览：`t` 的返回值与身份都会变，但这次收起已经播过了
    await act(async () => {
      await changeLanguage("en");
    });
    await act(async () => sleep(60));
    expect(t("sidebar.collapsedAnnouncement")).not.toBe(ANNOUNCEMENT);
    expect(status()).toBe(ANNOUNCEMENT);
    expect(changes).toEqual([ANNOUNCEMENT]);
  });

  it("播报区对读屏可见、视觉上不可见", async () => {
    await render();
    const node = container!.querySelector<HTMLElement>('[role="status"]');
    expect(node?.getAttribute("aria-live")).toBe("polite");
    expect(node?.className).toMatch(/\bsr-only\b/u);
  });
});

describe("焦点去向", () => {
  it("收起会让焦点失所 → 把焦点交还编辑器", async () => {
    const onRestoreEditorFocus = vi.fn(() => true);
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(true));
    await waitFor(() => onRestoreEditorFocus.mock.calls.length > 0);
    expect(onRestoreEditorFocus).toHaveBeenCalledTimes(1);
    // 编辑器接住了焦点，就不该再去抢把手
    expect(useSidebarChromeStore.getState().handleFocusRequest).toBe(0);
  });

  it("没有编辑器接手（欢迎页）→ 请求焦点回落到左缘把手，不能停在 body", async () => {
    const onRestoreEditorFocus = vi.fn(() => false);
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(true));
    await waitFor(() => useSidebarChromeStore.getState().handleFocusRequest === 1);
    expect(onRestoreEditorFocus).toHaveBeenCalledTimes(1);
  });

  it("收起不会弄丢焦点 → 不抢焦点", async () => {
    const onRestoreEditorFocus = vi.fn(() => true);
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(false));
    await act(async () => sleep(60));
    expect(onRestoreEditorFocus).not.toHaveBeenCalled();
  });

  it("主区域解除 inert 后才回焦，用户先接管焦点时取消交接", async () => {
    const onRestoreEditorFocus = vi.fn(() => true);
    await render({ onRestoreEditorFocus });
    const editorRegion = document.createElement("div");
    editorRegion.setAttribute("data-sidebar-editor-region", "");
    editorRegion.setAttribute("inert", "");
    const otherControl = document.createElement("button");
    container!.append(editorRegion, otherControl);

    await act(async () => beginCollapse(true));
    await act(async () => sleep(60));
    expect(onRestoreEditorFocus).not.toHaveBeenCalled();

    otherControl.focus();
    editorRegion.removeAttribute("inert");
    await act(async () => sleep(60));
    expect(document.activeElement).toBe(otherControl);
    expect(onRestoreEditorFocus).not.toHaveBeenCalled();
  });

  it("回调身份变化不触发第二次交还（父级重渲染不抢焦点）", async () => {
    const first = vi.fn(() => true);
    await render({ onRestoreEditorFocus: first });
    await act(async () => beginCollapse(true));
    await waitFor(() => first.mock.calls.length > 0);

    // 父级换了一个新函数引用：不是「又收起了一次」，不能再抢一次焦点
    const second = vi.fn(() => true);
    await act(async () =>
      root!.render(createElement(SidebarCollapseAnnouncer, { onRestoreEditorFocus: second })),
    );
    await act(async () => sleep(60));
    expect(second).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("展开（焦点不失所）不会被当成一次新的交还", async () => {
    const onRestoreEditorFocus = vi.fn(() => true);
    await render({ onRestoreEditorFocus });
    await act(async () => beginCollapse(true));
    await waitFor(() => onRestoreEditorFocus.mock.calls.length === 1);

    // 展开：`markToggled` 会改写焦点标记，但 announcementId 没变 → 不能再交还一次
    await act(async () => {
      useSidebarStore.setState({ isSidebarVisible: true });
      useSidebarChromeStore.getState().markToggled(false);
    });
    await act(async () => sleep(60));
    expect(onRestoreEditorFocus).toHaveBeenCalledTimes(1);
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
