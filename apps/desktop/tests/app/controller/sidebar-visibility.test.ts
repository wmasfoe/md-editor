// @vitest-environment jsdom
/**
 * @file sidebar-visibility.test.ts
 * @description 侧栏显隐唯一入口的「飞 / 不飞」判定契约（spec §6 / §7.4 / §9）。
 *
 * 锁住六条：
 * 1. 主动收起（顶栏按钮 / 快捷键 / 菜单）起飞，起点取收起按钮中心；
 * 2. 拖拽 <140px、窗口缩小自动收起、抽屉遮罩关闭不飞，只停驻淡入；
 * 3. 首次收起停留 2400ms 并写盘 `sidebarRevealHintSeen`，之后 900ms；
 * 4. 距上一次显隐切换 <1500ms 不飞（快速连按不堆叠 ghost）；
 * 5. reduced-motion 不飞；
 * 6. 展开：打断飞行；只有「把手展开」请求把焦点交给侧栏，快捷键 / 菜单不抢焦点。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  setSidebarVisible,
  toggleSidebarVisible,
} from "../../../src/app/controller/sidebar-visibility";
import { useSidebarChromeStore } from "../../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../../src/app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../../src/app/stores/sidebar-store";
import {
  RAPID_TOGGLE_MS,
  REVEAL_HINT_SEEN_STORAGE_KEY,
  REVEAL_HOLD_FIRST_MS,
  REVEAL_HOLD_MS,
} from "../../../src/components/AppSidebar/sidebar-reveal-geometry";
import { installMemoryLocalStorage } from "../../support/memory-local-storage";

function mountCollapseButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.setAttribute("data-sidebar-collapse-button", "");
  // jsdom 不做排版：直接给一个与真实顶栏按钮一致的 28×28 矩形。
  button.getBoundingClientRect = () =>
    ({ left: 284, top: 8, width: 28, height: 28, x: 284, y: 8 }) as DOMRect;
  document.body.append(button);
  return button;
}

function collapseHoldDuration(): number {
  const hold = useSidebarChromeStore.getState().hold;
  expect(hold).not.toBeNull();
  // 两个时刻都由 `performance.now()` 派生，相减会带浮点尾数（899.9999999999999），
  // 毫秒级时长取整后再比较。
  return Math.round((hold?.until ?? 0) - (hold?.from ?? 0));
}

beforeEach(() => {
  document.body.innerHTML = "";
  installMemoryLocalStorage();
  useSidebarStore.setState({ isSidebarVisible: true });
  useSidebarChromeStore.setState({
    flight: null,
    hold: null,
    announcementId: 0,
    lastToggleAt: Number.NEGATIVE_INFINITY,
    focusInSidebar: false,
    revealFocusRequest: 0,
  });
  useSidebarMotionStore.setState({ request: null, active: false });
  vi.unstubAllGlobals();
});

describe("收起判定", () => {
  it("点顶栏收起按钮：起飞，起点为按钮中心", () => {
    mountCollapseButton();
    setSidebarVisible(false, "top-bar-toggle");

    const { flight, hold, announcementId } = useSidebarChromeStore.getState();
    expect(flight).not.toBeNull();
    expect(flight?.originX).toBe(298);
    expect(flight?.originY).toBe(22);
    // 落地后才进入停留窗口，且必须是瞬时交接（不允许淡入）
    expect(hold?.instant).toBe(true);
    expect(collapseHoldDuration()).toBe(REVEAL_HOLD_FIRST_MS);
    expect(announcementId).toBe(1);
    expect(useSidebarStore.getState().isSidebarVisible).toBe(false);
  });

  it("快捷键与菜单同样起飞", () => {
    mountCollapseButton();
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).not.toBeNull();

    useSidebarStore.setState({ isSidebarVisible: true });
    useSidebarChromeStore.setState({
      flight: null,
      hold: null,
      lastToggleAt: Number.NEGATIVE_INFINITY,
    });
    mountCollapseButton();
    toggleSidebarVisible("menu");
    expect(useSidebarChromeStore.getState().flight).not.toBeNull();
  });

  it("拖拽折叠 / 窗口缩小 / 抽屉关闭不飞，只停驻淡入", () => {
    mountCollapseButton();
    for (const intent of ["resizer", "viewport", "drawer"] as const) {
      // 每次都是「本机第一次收起」，验证停驻时长与来源无关
      installMemoryLocalStorage();
      useSidebarStore.setState({ isSidebarVisible: true });
      useSidebarChromeStore.setState({
        flight: null,
        hold: null,
        lastToggleAt: Number.NEGATIVE_INFINITY,
      });
      setSidebarVisible(false, intent);
      const { flight, hold } = useSidebarChromeStore.getState();
      // 每条来源都不飞、都只停驻淡入
      expect({ intent, flying: flight !== null }).toEqual({ intent, flying: false });
      expect({ intent, instant: hold?.instant }).toEqual({ intent, instant: false });
      expect({ intent, holdMs: collapseHoldDuration() }).toEqual({
        intent,
        holdMs: REVEAL_HOLD_FIRST_MS,
      });
    }
  });

  it("首次提示 2400ms 并写盘，之后每次 900ms", () => {
    mountCollapseButton();
    setSidebarVisible(false, "shortcut");
    expect(collapseHoldDuration()).toBe(REVEAL_HOLD_FIRST_MS);
    expect(window.localStorage.getItem(REVEAL_HINT_SEEN_STORAGE_KEY)).toBe("1");

    useSidebarStore.setState({ isSidebarVisible: true });
    useSidebarChromeStore.setState({ lastToggleAt: Number.NEGATIVE_INFINITY });
    setSidebarVisible(false, "shortcut");
    expect(collapseHoldDuration()).toBe(REVEAL_HOLD_MS);
  });

  it("距上一次切换 <1500ms 不飞，超过则恢复飞行", () => {
    mountCollapseButton();
    const now = performance.now();
    useSidebarChromeStore.setState({ lastToggleAt: now - (RAPID_TOGGLE_MS - 100) });
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).toBeNull();
    expect(useSidebarChromeStore.getState().hold?.instant).toBe(false);

    useSidebarStore.setState({ isSidebarVisible: true });
    useSidebarChromeStore.setState({
      flight: null,
      hold: null,
      lastToggleAt: performance.now() - (RAPID_TOGGLE_MS + 100),
    });
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).not.toBeNull();
  });

  it("reduced-motion 不飞", () => {
    mountCollapseButton();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).toBeNull();
    expect(useSidebarChromeStore.getState().hold?.instant).toBe(false);
  });

  it("收起按钮不在 DOM 里（读不到起点）时退化为停驻提示", () => {
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).toBeNull();
    expect(useSidebarChromeStore.getState().hold).not.toBeNull();
  });

  it("同值调用是 no-op（不重复播报、不重置停留窗口）", () => {
    mountCollapseButton();
    setSidebarVisible(true, "shortcut");
    expect(useSidebarChromeStore.getState().announcementId).toBe(0);
    expect(useSidebarChromeStore.getState().flight).toBeNull();
  });
});

describe("展开判定", () => {
  it("展开打断飞行并清空停留窗口", () => {
    mountCollapseButton();
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().flight).not.toBeNull();

    setSidebarVisible(true, "reveal");
    expect(useSidebarChromeStore.getState().flight).toBeNull();
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });

  it("只有把手展开请求焦点，快捷键 / 菜单展开不抢焦点", () => {
    setSidebarVisible(false, "shortcut");
    setSidebarVisible(true, "reveal");
    expect(useSidebarChromeStore.getState().revealFocusRequest).toBe(1);

    setSidebarVisible(false, "shortcut");
    setSidebarVisible(true, "shortcut");
    expect(useSidebarChromeStore.getState().revealFocusRequest).toBe(1);

    setSidebarVisible(false, "menu");
    setSidebarVisible(true, "menu");
    expect(useSidebarChromeStore.getState().revealFocusRequest).toBe(1);
  });

  it("收起瞬间焦点在侧栏内时记录 focusInSidebar（用于把焦点交还编辑器）", () => {
    const aside = document.createElement("aside");
    aside.setAttribute("data-sidebar-surface", "");
    const button = document.createElement("button");
    aside.append(button);
    document.body.append(aside);
    button.focus();

    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().focusInSidebar).toBe(true);
  });

  it("焦点不在侧栏内时不动焦点", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();

    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().focusInSidebar).toBe(false);
  });
});

describe("折叠 / 展开的动效请求", () => {
  it("两个方向都发运动请求（方向 + t0 快照），并置 active 让 aside 先 inert", () => {
    mountCollapseButton();
    setSidebarVisible(false, "shortcut");

    const collapseRequest = useSidebarMotionStore.getState().request;
    expect(collapseRequest?.direction).toBe("collapse");
    expect(collapseRequest?.reducedMotion).toBe(false);
    // 快照在改状态之前拍：jsdom 下没有 aside 也必须是可用的对象（宽度退回声明默认值）
    expect(collapseRequest?.snapshot.panelWidth).toBe(272);
    expect(useSidebarMotionStore.getState().active).toBe(true);

    setSidebarVisible(true, "reveal");
    expect(useSidebarMotionStore.getState().request?.direction).toBe("expand");
  });

  it("reduced-motion 写进请求，供编排器只做 opacity", () => {
    mountCollapseButton();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    setSidebarVisible(false, "shortcut");
    expect(useSidebarMotionStore.getState().request?.reducedMotion).toBe(true);
  });

  it("同值调用不发新请求（不重播动画）", () => {
    mountCollapseButton();
    setSidebarVisible(true, "shortcut");
    expect(useSidebarMotionStore.getState().request).toBeNull();
  });
});
