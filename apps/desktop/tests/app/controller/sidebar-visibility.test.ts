// @vitest-environment jsdom
/**
 * @file sidebar-visibility.test.ts
 * @description 侧栏显隐唯一入口的契约（spec §5.2.1 / §9）。
 *
 * 锁住五条：
 * 1. **收起不再产生任何飞行请求**（store 里没有 `flight` 字段），所有来源（按钮 / 快捷键 /
 *    菜单 / 拖拽 / 窗口缩小 / 抽屉）都只开始一次「左缘把手停留窗口」，`from` 就是当下；
 * 2. 首次收起停留 2400ms 并写盘 `sidebarRevealHintSeen`，之后 900ms；
 * 3. 每次收起都会播报（`announcementId` 自增）并记录「这次切换会不会让焦点失所」；
 * 4. 展开立刻取消停留窗口；焦点去向只看「会不会失所」（把手上 / 侧栏内 → 交给侧栏，
 *    焦点本来就在编辑器里 → 不抢），不再按来源分叉；
 * 5. 展开 / 收起都发运动请求（方向 + t0 快照 + reduced-motion），同值调用不发请求。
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
  REVEAL_HINT_SEEN_STORAGE_KEY,
  REVEAL_HOLD_FIRST_MS,
  REVEAL_HOLD_MS,
} from "../../../src/components/AppSidebar/sidebar-reveal-geometry";
import { installMemoryLocalStorage } from "../../support/memory-local-storage";

function collapseHold(): { from: number; until: number; durationMs: number } {
  const hold = useSidebarChromeStore.getState().hold;
  expect(hold).not.toBeNull();
  return {
    from: hold!.from,
    until: hold!.until,
    // 两个时刻都由 `performance.now()` 派生，相减会带浮点尾数（899.9999999999999），
    // 毫秒级时长取整后再比较。
    durationMs: Math.round(hold!.until - hold!.from),
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
  installMemoryLocalStorage();
  useSidebarStore.setState({ isSidebarVisible: true });
  useSidebarChromeStore.setState({
    hold: null,
    announcementId: 0,
    focusVacatesOnToggle: false,
    revealFocusRequest: 0,
    handleFocusRequest: 0,
  });
  useSidebarMotionStore.setState({ request: null, active: false });
  vi.unstubAllGlobals();
});

describe("收起：只有停留窗口，没有飞行", () => {
  it("store 里已经没有 flight 字段（飞行请求彻底下线）", () => {
    expect(Object.hasOwn(useSidebarChromeStore.getState(), "flight")).toBe(false);
    setSidebarVisible(false, "top-bar-toggle");
    expect(Object.hasOwn(useSidebarChromeStore.getState(), "flight")).toBe(false);
  });

  it("store 里没有 lastToggleAt（随「快速连按不飞」一起下线的节流时间戳）", () => {
    expect(Object.hasOwn(useSidebarChromeStore.getState(), "lastToggleAt")).toBe(false);
    setSidebarVisible(false, "top-bar-toggle");
    setSidebarVisible(true, "reveal");
    expect(Object.hasOwn(useSidebarChromeStore.getState(), "lastToggleAt")).toBe(false);
  });

  it("停留窗口从**当下**开始（不放映、不等交接），时长取首次 2400ms", () => {
    const before = performance.now();
    setSidebarVisible(false, "top-bar-toggle");

    const hold = collapseHold();
    // 起点就是「收起那一刻」：既不晚一个动画时长，也不提前
    expect(hold.from).toBeGreaterThanOrEqual(before);
    expect(hold.from - before).toBeLessThan(50);
    expect(hold.durationMs).toBe(REVEAL_HOLD_FIRST_MS);
    expect(useSidebarStore.getState().isSidebarVisible).toBe(false);
  });

  it("所有来源表现一致：按钮 / 快捷键 / 菜单 / 拖拽 / 窗口缩小 / 抽屉", () => {
    const intents = [
      "top-bar-toggle",
      "shortcut",
      "menu",
      "resizer",
      "viewport",
      "drawer",
    ] as const;
    let previousAnnouncementId = useSidebarChromeStore.getState().announcementId;
    for (const intent of intents) {
      // 每次都是「本机第一次收起」，验证停留时长与来源无关
      installMemoryLocalStorage();
      useSidebarStore.setState({ isSidebarVisible: true });
      useSidebarChromeStore.setState({
        hold: null,
      });
      setSidebarVisible(false, intent);
      expect({ intent, holdMs: collapseHold().durationMs }).toEqual({
        intent,
        holdMs: REVEAL_HOLD_FIRST_MS,
      });
      // 每次收起都播报一次（播报序号自增，不累加重置）
      expect(useSidebarChromeStore.getState().announcementId).toBe(previousAnnouncementId + 1);
      previousAnnouncementId = useSidebarChromeStore.getState().announcementId;
    }
  });

  it("首次提示 2400ms 并写盘，之后每次 900ms", () => {
    setSidebarVisible(false, "shortcut");
    expect(collapseHold().durationMs).toBe(REVEAL_HOLD_FIRST_MS);
    expect(window.localStorage.getItem(REVEAL_HINT_SEEN_STORAGE_KEY)).toBe("1");

    useSidebarStore.setState({ isSidebarVisible: true });
    useSidebarChromeStore.setState({ hold: null });
    setSidebarVisible(false, "shortcut");
    expect(collapseHold().durationMs).toBe(REVEAL_HOLD_MS);
  });

  it("同值调用是 no-op（不重复播报、不重置停留窗口）", () => {
    setSidebarVisible(true, "shortcut");
    expect(useSidebarChromeStore.getState().announcementId).toBe(0);
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });
});

describe("展开判定", () => {
  it("展开立刻取消停留窗口", () => {
    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().hold).not.toBeNull();

    setSidebarVisible(true, "reveal");
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });

  it("焦点本来不在会卸载的控件上：只有把手展开请求焦点，快捷键 / 菜单展开不抢焦点", () => {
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

  it("收起瞬间焦点在侧栏内时记录 focusVacatesOnToggle（用于把焦点交还编辑器）", () => {
    const aside = document.createElement("aside");
    aside.setAttribute("data-sidebar-surface", "");
    const button = document.createElement("button");
    aside.append(button);
    document.body.append(aside);
    button.focus();

    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().focusVacatesOnToggle).toBe(true);
  });

  it("三处会在切换时卸载的控件（顶栏收起按钮 / 窄窗抽屉遮罩 / 左缘把手）都算焦点失所", () => {
    // 判定不按入口枚举，只看 `data-sidebar-focus-vacates`：三处控件都不在 `[data-sidebar-surface]`
    // 里，靠「侧栏内」判定会全部漏掉 —— 收起 / 展开后焦点掉回 body，Tab 从页面开头重来。
    for (const label of ["top-bar", "drawer-overlay", "reveal-handle"] as const) {
      document.body.innerHTML = "";
      document.body.append(document.createElement("div"));
      const control = document.createElement("button");
      control.setAttribute("data-sidebar-focus-vacates", "");
      document.body.append(control);
      control.focus();

      useSidebarStore.setState({ isSidebarVisible: true });
      useSidebarChromeStore.setState({ hold: null, focusVacatesOnToggle: false });
      setSidebarVisible(false, "top-bar-toggle");

      expect({ label, vacates: useSidebarChromeStore.getState().focusVacatesOnToggle }).toEqual({
        label,
        vacates: true,
      });
    }
  });

  it("焦点在把手上用快捷键 / 菜单展开：同样把焦点交给侧栏", () => {
    // 把手在折叠态挂载；用户 Tab 到它以后按 ⌘⇧B / 走菜单，展开会让把手卸载，
    // 所以不能因为「不是点把手展开」就不安排焦点。（A2）
    for (const intent of ["shortcut", "menu"] as const) {
      document.body.innerHTML = "";
      useSidebarStore.setState({ isSidebarVisible: false });
      useSidebarChromeStore.setState({ hold: null, revealFocusRequest: 0 });

      const handle = document.createElement("button");
      handle.setAttribute("data-sidebar-focus-vacates", "");
      document.body.append(handle);
      handle.focus();

      setSidebarVisible(true, intent);

      expect({ intent, requests: useSidebarChromeStore.getState().revealFocusRequest }).toEqual({
        intent,
        requests: 1,
      });
    }
  });

  it("焦点不在侧栏内时不动焦点", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();

    setSidebarVisible(false, "shortcut");
    expect(useSidebarChromeStore.getState().focusVacatesOnToggle).toBe(false);
  });

  it("toggleSidebarVisible 走同一个入口", () => {
    toggleSidebarVisible("shortcut");
    expect(useSidebarStore.getState().isSidebarVisible).toBe(false);
    expect(useSidebarChromeStore.getState().hold).not.toBeNull();
    toggleSidebarVisible("shortcut");
    expect(useSidebarStore.getState().isSidebarVisible).toBe(true);
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });

  it("file-tree 展开：不抢焦点，但同样发展开运动请求", () => {
    setSidebarVisible(false, "shortcut");
    const before = useSidebarChromeStore.getState().revealFocusRequest;

    setSidebarVisible(true, "file-tree");

    expect(useSidebarChromeStore.getState().revealFocusRequest).toBe(before);
    expect(useSidebarMotionStore.getState().request?.direction).toBe("expand");
    expect(useSidebarChromeStore.getState().hold).toBeNull();
  });
});

describe("折叠 / 展开的动效请求", () => {
  it("两个方向都发运动请求（方向 + t0 快照），并置 active 让 aside 先 inert", () => {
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
    setSidebarVisible(true, "shortcut");
    expect(useSidebarMotionStore.getState().request).toBeNull();
  });
});
