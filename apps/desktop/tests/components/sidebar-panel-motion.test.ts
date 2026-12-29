// @vitest-environment jsdom
/**
 * @file sidebar-panel-motion.test.ts
 * @description 折叠 / 展开动效编排器（`sidebar-panel-motion`）的几何与可中断契约（DESIGN.md §4.3）。
 *
 * 锁住七条：
 * 1. FLIP 位移 = 旧位置 − 新位置；内容列取左缘、标题块取中心（居中排版移动的是中心）；
 * 2. 只有内容列宽度真的变了才 FLIP；窄窗抽屉不做 FLIP；
 * 3. 展开宽度解析与 CSS 夹取规则一致（`[220, 420]`；窄窗 `min(声明, 100vw−64)`）；
 * 4. t0 一次性切布局：aside 脱流成覆盖层、主区用 `padding-left` 撑出侧栏的槽；
 * 5. 收起 = aside `translateX(0→−W)` + 主区 / 标题 FLIP，全部 `--motion-ease-panel`；
 * 6. 再次触发调 `reverse()` 并翻转 target（保留当前进度），结束后把布局对齐到新 target；
 * 7. 动画收尾必须清干净内联 `position / width / z-index / will-change / transform` 与
 *    `padding-left`，并在 store 里置 `active: false`（aside 才能解除 inert）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PANEL_COLLAPSE_MS,
  PANEL_EXPAND_MS,
  PANEL_EXPAND_OPACITY_MS,
  PANEL_REDUCED_MOTION_MS,
  capturePanelSnapshot,
  resolveFlipDelta,
  resolvePanelWidth,
  shouldRunFlip,
  sidebarPanelMotion,
} from "../../src/components/AppSidebar/sidebar-panel-motion";
import { EASE_OUT, EASE_PANEL } from "../../src/components/AppSidebar/sidebar-reveal-geometry";
import { useSidebarMotionStore } from "../../src/app/stores/sidebar-motion-store";

interface RectInit {
  readonly left: number;
  readonly width: number;
  readonly top?: number;
  readonly height?: number;
}

interface RecordedAnimation {
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  readonly element: Element;
  cancelled: boolean;
  reversed: boolean;
  readonly handle: { onfinish: (() => void) | null };
}

const records: RecordedAnimation[] = [];
let originalAnimate: unknown;

function stubRect(element: Element, rect: RectInit): void {
  element.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top ?? 0,
      width: rect.width,
      height: rect.height ?? 600,
      right: rect.left + rect.width,
      bottom: (rect.top ?? 0) + (rect.height ?? 600),
      x: rect.left,
      y: rect.top ?? 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

interface Fixture {
  readonly aside: HTMLElement;
  readonly parent: HTMLElement;
  readonly content: HTMLElement;
  readonly title: HTMLElement;
}

/**
 * 建一个与实机等价的最小 DOM：
 * 父级 flex 容器 + `<aside data-sidebar-surface>` + 内容列 + 顶栏标题块。
 *
 * jsdom 不做排版，所以这里按编排器真正依赖的三条规则算出矩形：
 * - aside 在文档流里 → 主区从 aside 右缘开始；
 * - aside 脱流 + 父级 `padding-left` → 主区从 padding 处开始（展开动画的 t0 槽）；
 * - aside 脱流 + 无 padding → 主区铺满（收起动画的 t0 终态）。
 */
function mountFixture(): Fixture {
  document.body.innerHTML = "";
  const parent = document.createElement("div");
  const aside = document.createElement("aside");
  aside.setAttribute("data-sidebar-surface", "");
  aside.style.setProperty("--app-sidebar-width", "272px");
  aside.innerHTML = "<div data-sidebar-panel-content></div>";
  const content = document.createElement("div");
  content.setAttribute("data-sidebar-flip-content", "");
  const title = document.createElement("span");
  title.setAttribute("data-sidebar-flip-title", "");
  parent.append(aside, content, title);
  document.body.append(parent);

  const viewport = 1024;
  /** 主区左缘：脱流时看 padding，在流里时看 aside 宽度 */
  const mainLeft = () => {
    const isOutOfFlow = aside.style.position === "absolute";
    if (isOutOfFlow) {
      return Number.parseFloat(parent.style.paddingLeft || "0");
    }
    return aside.getBoundingClientRect().width;
  };
  stubRect(aside, { left: 0, width: 272 });
  content.getBoundingClientRect = () => {
    const left = mainLeft();
    return {
      left,
      top: 44,
      width: viewport - left,
      height: 600,
      right: viewport,
      bottom: 644,
      x: left,
      y: 44,
      toJSON: () => ({}),
    } as DOMRect;
  };
  // 标题块：左侧固定留 128，右侧留 200（模拟左右工具区），中间是 flex-1
  title.getBoundingClientRect = () => {
    const left = mainLeft() + 128;
    return {
      left,
      top: 0,
      width: viewport - left - 200,
      height: 44,
      right: viewport - 200,
      bottom: 44,
      x: left,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
  return { aside, parent, content, title };
}

function installAnimateMock(): void {
  records.length = 0;
  originalAnimate = (Element.prototype as { animate?: unknown }).animate;
  (Element.prototype as unknown as { animate: unknown }).animate = function (
    this: Element,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions,
  ) {
    const handle: { onfinish: (() => void) | null } = { onfinish: null };
    const record: RecordedAnimation = {
      keyframes,
      options,
      element: this,
      cancelled: false,
      reversed: false,
      handle,
    };
    records.push(record);
    return {
      get onfinish() {
        return handle.onfinish;
      },
      set onfinish(value: (() => void) | null) {
        handle.onfinish = value;
      },
      finished: new Promise<void>(() => undefined),
      cancel: () => {
        record.cancelled = true;
      },
      reverse: () => {
        record.reversed = true;
      },
    } as unknown as Animation;
  };
}

/** 让主（第一条）动画「播完」——编排器会在这里落终态 */
function finishPrimary(): void {
  records[0]!.handle.onfinish?.();
}

beforeEach(() => {
  installAnimateMock();
  useSidebarMotionStore.setState({ request: null, active: false });
});

afterEach(() => {
  sidebarPanelMotion.cancelToTerminal();
  document.body.innerHTML = "";
  if (originalAnimate) {
    (Element.prototype as unknown as { animate: unknown }).animate = originalAnimate;
  } else {
    delete (Element.prototype as { animate?: unknown }).animate;
  }
});

describe("纯几何", () => {
  it("FLIP 位移 = 旧位置 − 新位置（左缘 / 中心两种锚点）", () => {
    const before = { left: 272, width: 400 };
    const after = { left: 0, width: 672 };
    expect(resolveFlipDelta(before, after)).toBe(272);
    // 居中排版：容器变宽时可见文字移动的是中心，左缘会多推半个宽度
    expect(resolveFlipDelta(before, after, "center")).toBe(272 - 136);
    expect(resolveFlipDelta({ left: 0, width: 100 }, { left: 0, width: 100 }, "center")).toBe(0);
    // 事实上编：1280 窗口、侧栏 272 → 内容列中心从 776 移到 640
    expect(resolveFlipDelta({ left: 272, width: 1008 }, { left: 0, width: 1280 }, "center")).toBe(
      136,
    );
  });

  it("内容列宽度没变（或拿不到矩形）就不做 FLIP", () => {
    expect(shouldRunFlip({ left: 0, width: 400 }, { left: 10, width: 400 })).toBe(false);
    expect(shouldRunFlip({ left: 0, width: 400 }, { left: 0, width: 400.2 })).toBe(false);
    expect(shouldRunFlip({ left: 0, width: 400 }, { left: 0, width: 672 })).toBe(true);
    expect(shouldRunFlip(null, { left: 0, width: 672 })).toBe(false);
  });

  it("展开宽度夹取：桌面 [220, 420]，窄窗 min(声明, 100vw − 64)", () => {
    expect(resolvePanelWidth(272, 1280)).toBe(272);
    expect(resolvePanelWidth(120, 1280)).toBe(220);
    expect(resolvePanelWidth(600, 1280)).toBe(420);
    // 非法声明退回默认值
    expect(resolvePanelWidth(Number.NaN, 1280)).toBe(272);
    // 窄窗抽屉：扣掉 64 的窗口边距
    expect(resolvePanelWidth(272, 800)).toBe(272);
    expect(resolvePanelWidth(272, 320)).toBe(256);
    expect(resolvePanelWidth(120, 959.5)).toBe(120);
    expect(resolvePanelWidth(120, 960)).toBe(220);
  });

  it("t0 快照读实际宽度；收起态量不到宽度时退回声明宽度", () => {
    const { aside } = mountFixture();
    expect(capturePanelSnapshot()).toMatchObject({
      isDrawer: false,
      panelShown: true,
      panelWidth: 272,
    });

    // 已折叠：aside 宽度 0 → 用 --app-sidebar-width 解析
    stubRect(aside, { left: 0, width: 0 });
    stubRect(document.querySelector("[data-sidebar-flip-content]")!, { left: 0, width: 1024 });
    const collapsed = capturePanelSnapshot();
    expect(collapsed.panelShown).toBe(false);
    expect(collapsed.panelWidth).toBe(272);
  });
});

describe("收起", () => {
  it("t0 一次性切布局：aside 脱流 + 主区 FLIP，动画只有 transform", () => {
    const { aside, parent, content, title } = mountFixture();
    const snapshot = capturePanelSnapshot();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({ id: 1, direction: "collapse", reducedMotion: false, snapshot });

    // aside 变成覆盖层，宽度仍是 W（不再插值 width）
    expect(aside.style.position).toBe("absolute");
    expect(aside.style.width).toBe("272px");
    expect(aside.style.zIndex).toBe("30");
    expect(aside.style.willChange).toBe("transform");
    // 主区在 t0 就拿到终态宽度（收起 = 铺满）
    expect(parent.style.paddingLeft).toBe("0px");
    // FLIP：居中可读列按中心对齐 —— 半个侧栏宽（内容列 + 标题块都是 136）
    expect(content.style.transform).toBe("translateX(136px)");
    expect(title.style.transform).toBe("translateX(136px)");

    const asideAnimation = records.find((record) => record.element === aside)!;
    expect(asideAnimation.keyframes).toEqual([
      { transform: "translateX(0px)" },
      { transform: "translateX(-272px)" },
    ]);
    expect(asideAnimation.options.duration).toBe(PANEL_COLLAPSE_MS);
    expect(asideAnimation.options.easing).toBe(EASE_PANEL);
    // 内容列 / 标题块同曲线同节拍
    const contentAnimation = records.find((record) => record.element === content)!;
    expect(contentAnimation.keyframes).toEqual([
      { transform: "translateX(136px)" },
      { transform: "translateX(0px)" },
    ]);
    expect(contentAnimation.options.easing).toBe(EASE_PANEL);
    expect(records.some((record) => record.element === title)).toBe(true);
  });

  it("动画结束清干净内联样式并在 store 里落 idle", () => {
    const { aside, parent, content, title } = mountFixture();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 1,
      direction: "collapse",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });

    finishPrimary();

    expect(aside.style.position).toBe("");
    expect(aside.style.width).toBe("");
    expect(aside.style.zIndex).toBe("");
    expect(aside.style.willChange).toBe("");
    expect(aside.style.transform).toBe("");
    expect(aside.style.opacity).toBe("");
    expect(content.style.transform).toBe("");
    expect(content.style.willChange).toBe("");
    expect(title.style.transform).toBe("");
    expect(parent.style.paddingLeft).toBe("");
    expect(useSidebarMotionStore.getState().active).toBe(false);
    expect(records.every((record) => record.cancelled)).toBe(true);
  });
});

describe("展开", () => {
  it("主区在 t0 就被撑出侧栏的槽，aside 以覆盖层从 -W 进入", () => {
    const { aside, parent, content } = mountFixture();
    // 先切到折叠态的 DOM（aside 0 宽、内容列从 0 开始铺满）
    stubRect(aside, { left: 0, width: 0 });
    const snapshot = capturePanelSnapshot();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({ id: 2, direction: "expand", reducedMotion: false, snapshot });

    expect(parent.style.paddingLeft).toBe("272px");
    expect(aside.style.transform).toBe("translateX(-272px)");
    // 内容列从折叠态的位置开始，滑到展开后的自然位置（居中列 = 半个侧栏宽）
    expect(content.style.transform).toBe("translateX(-136px)");

    const asideAnimations = records.filter((record) => record.element === aside);
    const slide = asideAnimations.find((record) => record.options.duration === PANEL_EXPAND_MS)!;
    expect(slide.keyframes).toEqual([
      { transform: "translateX(-272px)" },
      { transform: "translateX(0px)" },
    ]);
    expect(slide.options.easing).toBe(EASE_PANEL);
    // 整块淡入 100ms，只为不在窗口边缘硬冒一条深色边
    const fade = asideAnimations.find(
      (record) => record.options.duration === PANEL_EXPAND_OPACITY_MS,
    )!;
    expect(fade.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(fade.options.easing).toBe(EASE_OUT);
    // 内容容器整块浮入（不逐行 stagger）
    const asideContent = document.querySelector("[data-sidebar-panel-content]")!;
    const contentFloat = records.find((record) => record.element === asideContent)!;
    expect(contentFloat.options.delay).toBe(60);
    expect(contentFloat.options.duration).toBe(180);
  });

  it("结束：去掉 padding 与覆盖层，aside 回到文档流（与覆盖层同像素，无跳变）", () => {
    const { aside, parent } = mountFixture();
    stubRect(aside, { left: 0, width: 0 });
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 3,
      direction: "expand",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });
    finishPrimary();
    expect(parent.style.paddingLeft).toBe("");
    expect(aside.style.position).toBe("");
    expect(aside.style.width).toBe("");
  });
});

describe("可中断", () => {
  it("再次触发：reverse() 保进度、翻转 target，按新 target 落终态", () => {
    const { aside, parent } = mountFixture();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 1,
      direction: "collapse",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });
    expect(sidebarPanelMotion.getActiveTarget()).toBe("collapsed");

    // 收起途中再次触发（展开）：同一组动画反向播放，不重建
    sidebarPanelMotion.start({
      id: 2,
      direction: "expand",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });
    expect(sidebarPanelMotion.getActiveTarget()).toBe("expanded");
    expect(records.every((record) => record.reversed)).toBe(true);
    // 反向途中布局不变（避免位置跳变），只在结束时对齐
    expect(aside.style.position).toBe("absolute");

    finishPrimary();
    // 落终态：aside 回到文档流、padding 清空
    expect(aside.style.position).toBe("");
    expect(parent.style.paddingLeft).toBe("");
    expect(useSidebarMotionStore.getState().active).toBe(false);
  });

  it("重复同一目标不反向（同帧重复请求 / StrictMode 双调用）", () => {
    mountFixture();
    useSidebarMotionStore.setState({ active: true });
    const snapshot = capturePanelSnapshot();
    sidebarPanelMotion.start({ id: 1, direction: "collapse", reducedMotion: false, snapshot });
    const created = records.length;
    sidebarPanelMotion.start({ id: 2, direction: "collapse", reducedMotion: false, snapshot });
    expect(records.length).toBe(created);
    expect(records.every((record) => record.reversed)).toBe(false);
  });

  it("同帧两连击（收起→展开）不播动画，直接落 idle", () => {
    const { aside } = mountFixture();
    // 两次 request 之间没有提交：DOM 仍是展开态，最终目标也是展开
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 1,
      direction: "expand",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });
    expect(records).toHaveLength(0);
    expect(aside.style.position).toBe("");
    expect(useSidebarMotionStore.getState().active).toBe(false);
  });

  it("窗口 resize：取消动画直接落终态", () => {
    const { aside } = mountFixture();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 1,
      direction: "collapse",
      reducedMotion: false,
      snapshot: capturePanelSnapshot(),
    });
    sidebarPanelMotion.cancelToTerminal();
    expect(aside.style.position).toBe("");
    expect(useSidebarMotionStore.getState().active).toBe(false);
  });
});

describe("prefers-reduced-motion", () => {
  it("只做 opacity 淡化：不位移、不 FLIP", () => {
    const { aside, parent, content } = mountFixture();
    useSidebarMotionStore.setState({ active: true });
    sidebarPanelMotion.start({
      id: 1,
      direction: "collapse",
      reducedMotion: true,
      snapshot: capturePanelSnapshot(),
    });

    expect(records).toHaveLength(1);
    expect(records[0]!.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(records[0]!.options.duration).toBe(PANEL_REDUCED_MOTION_MS);
    expect(aside.style.transform).toBe("translateX(0px)");
    expect(content.style.transform).toBe("");
    expect(parent.style.paddingLeft).toBe("0px");
    finishPrimary();
    expect(aside.style.transform).toBe("");
  });
});

describe("抽屉（<960px）", () => {
  it("媒体查询优先于取整后的 innerWidth", () => {
    const { aside } = mountFixture();
    stubRect(aside, { left: 0, width: 0 });
    vi.stubGlobal("innerWidth", 960);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "not all and (min-width: 960px)",
    }));
    try {
      expect(capturePanelSnapshot()).toMatchObject({ isDrawer: true, panelWidth: 272 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("窄窗不重排主区、不做 FLIP", () => {
    const { content, parent, aside } = mountFixture();
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    try {
      // 抽屉态：aside 是 fixed 覆盖层，内容列本来就铺满
      stubRect(aside, { left: 0, width: 272 });
      const snapshot = capturePanelSnapshot();
      expect(snapshot.isDrawer).toBe(true);

      useSidebarMotionStore.setState({ active: true });
      sidebarPanelMotion.start({ id: 1, direction: "collapse", reducedMotion: false, snapshot });
      expect(parent.style.paddingLeft).toBe("");
      expect(content.style.transform).toBe("");
      finishPrimary();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });
});
