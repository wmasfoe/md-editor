// @vitest-environment jsdom
/**
 * @file collapsed-sidebar-reveal.test.ts
 * @description 折叠态左缘把手（`CollapsedSidebarReveal`）的交互契约（spec §3 / §6 / §8.1 / §9）。
 *
 * 锁住十条：
 * 1. 只在折叠时挂载；容器贴窗口左缘、有标题栏时从 40px 起，视觉盒 32×60（2× 定稿档）；
 * 2. **指针命中走 window 级 `pointermove` + 热区矩形复检**，不依赖 `pointerenter`
 *    （元素在静止指针下出现时浏览器不补发）—— 热区挂载时、动画结束时都复检；
 * 3. 指针进入 120ms 后才显现（滤掉沿左缘路过），离开 240ms 后才消失；
 * 4. 显现是 opacity + `translateX(-6px)→0`，消失只有 opacity（不做位移回缩）；
 * 5. 键盘聚焦即显现，focus 环内收不被窗口边裁掉；
 * 6. 点击/回车只调用一次 `onReveal`，之后指针离开热区之前不再闪回；**再次折叠必须清零抑制**；
 * 7. 停留窗口（`hold.from → until`）里以 120ms 淡入的提示相位常显，窗口结束才淡出；
 * 8. 侧栏动画进行中（`isPanelAnimating`）点热区仍能展开（window 级命中接住，不吞点击）；
 * 9. 展开时 100ms 淡出 + `scale(0.96)` 后卸载，不飞回顶行；
 * 10. 感应热区**不参与命中测试**（`pointer-events: none`）：静息态点左缘落到正文，
 *     只有侧栏动画进行中的「点左缘 = 再次展开」由 window 级 pointerdown + 矩形命中接住；
 * 11. 收起后没有编辑器接手时（欢迎页），播报区请求的焦点回落到这把手上（§9）；
 * 12. 鼠标收起落焦不点亮箭头，但焦点已经在把手上再按任意键要把它升级成键盘焦态
 *     （Chrome 在 keydown 那一刻才让 `:focus-visible` 为真，而 `onFocus` 早已跑过）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollapsedSidebarReveal } from "../../src/components/AppSidebar/CollapsedSidebarReveal";
import { MAIN_EDITOR_TITLE_BAR_TOP_CLASS } from "../../src/app/window-chrome-metrics";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../src/app/stores/sidebar-motion-store";
import { capturePanelSnapshot } from "../../src/components/AppSidebar/sidebar-panel-motion";
import {
  REVEAL_HANDLE_RADIUS,
  REVEAL_HIT_INSET_Y,
  REVEAL_TRIGGER_WIDTH,
} from "../../src/components/AppSidebar/sidebar-reveal-geometry";

const mocks = vi.hoisted(() => ({
  settings: { shortcuts: [] as readonly { id: string; key: string; defaultKey: string }[] },
}));

vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({ settings: mocks.settings }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * jsdom 不做排版：热区恒为 `32 × min(240, 50%)` 贴窗口左缘、垂直居中。
 * 组件只读 `getBoundingClientRect()`，所以这里给所有元素一个与实机一致的矩形。
 */
const TRIGGER_RECT = {
  left: 0,
  top: 200,
  right: REVEAL_TRIGGER_WIDTH,
  bottom: 440,
  width: REVEAL_TRIGGER_WIDTH,
  height: 240,
  x: 0,
  y: 200,
};
const INSIDE = { x: 16, y: 320 };
const OUTSIDE = { x: 900, y: 320 };

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let originalRect: (() => DOMRect) | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function waitForPhase(
  read: () => string | null | undefined,
  expected: string,
  timeoutMs = 700,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (read() === expected) {
      return;
    }
    await act(async () => sleep(20));
  }
  expect(read()).toBe(expected);
}

/** 合成一次 window 级 pointermove（组件只读坐标，不需要真实命中链） */
async function movePointer(x: number, y: number): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
  });
}

const moveInside = () => movePointer(INSIDE.x, INSIDE.y);
const moveOutside = () => movePointer(OUTSIDE.x, OUTSIDE.y);

interface RenderOptions {
  readonly hasTitleBar?: boolean;
  readonly isCollapsed?: boolean;
  readonly onReveal?: () => void;
}

async function render(options: RenderOptions = {}) {
  const props = {
    hasTitleBar: options.hasTitleBar ?? true,
    isCollapsed: options.isCollapsed ?? true,
    onReveal: options.onReveal ?? vi.fn(),
  };
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => root!.render(createElement(CollapsedSidebarReveal, props)));
  return {
    props,
    rerender: async (next: Partial<RenderOptions>) =>
      act(async () => root!.render(createElement(CollapsedSidebarReveal, { ...props, ...next }))),
    handle: () =>
      container!.querySelector<HTMLButtonElement>('[data-testid="sidebar-reveal-handle"]'),
    ring: () => container!.querySelector<HTMLElement>('[data-testid="sidebar-reveal-focus-ring"]'),
    trigger: () => container!.querySelector<HTMLElement>('[data-testid="sidebar-reveal-trigger"]'),
    phase: () =>
      container!
        .querySelector<HTMLElement>('[data-testid="sidebar-reveal-handle"]')
        ?.getAttribute("data-reveal-phase"),
  };
}

/** 开始一次「收起提示」停留窗口（与 `beginCollapse` 的结果同形：from 就是当下） */
function startHold(durationMs = 900): void {
  const now = performance.now();
  useSidebarChromeStore.setState({ hold: { id: 1, from: now, until: now + durationMs } });
}

/** 侧栏动画开始的同步请求，React 此时可能尚未提交。 */
function startPanelMotion(direction: "collapse" | "expand" = "collapse"): void {
  useSidebarMotionStore.getState().requestMotion({
    direction,
    reducedMotion: false,
    snapshot: capturePanelSnapshot(),
  });
}

beforeEach(() => {
  useSidebarChromeStore.setState({ hold: null, announcementId: 0, handleFocusRequest: 0 });
  useSidebarMotionStore.setState({ active: false, request: null });
  mocks.settings = { shortcuts: [] };
  // 所有元素都给热区矩形（组件只关心「指针坐标 vs 热区矩形」）
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () => ({ ...TRIGGER_RECT }) as DOMRect;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  if (originalRect) {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
  }
});

describe("几何与挂载", () => {
  it("把手打上统一的「切换后卸载」焦点标记（sidebar-focus.ts）", async () => {
    // 展开后这把手下场：判定「这次切换会不会让焦点失所」只看这一个标记。
    const ui = await render();
    expect(ui.handle()!.hasAttribute("data-sidebar-focus-vacates")).toBe(true);
  });

  it("收起后没有编辑器接手：把手消费焦点请求并接住焦点", async () => {
    const ui = await render();
    // 侧栏刚折叠：DOM 先挂载，播报区的焦点请求可能在挂载后一拍才到
    await act(async () => {
      useSidebarChromeStore.getState().requestHandleFocus();
    });
    const handle = ui.handle()!;
    const deadline = Date.now() + 600;
    while (Date.now() < deadline && document.activeElement !== handle) {
      await act(async () => sleep(20));
    }
    expect(document.activeElement).toBe(handle);
    // 聚焦即显现：键盘用户能看见焦点环落在哪里
    expect(ui.phase()).toBe("reveal");
  });

  it("展开态只保留不接收指针事件的热区几何", async () => {
    const ui = await render({ isCollapsed: false });
    expect(ui.handle()).toBeNull();
    expect(ui.trigger()).not.toBeNull();
    expect(ui.trigger()!.classList.contains("pointer-events-none")).toBe(true);
  });

  it("折叠态：容器贴窗口左缘、有标题栏从 40px 起，视觉盒 32×60", async () => {
    const ui = await render();
    const rootNode = container!.querySelector<HTMLElement>(
      '[data-testid="collapsed-sidebar-reveal"]',
    )!;
    expect(rootNode.className).toMatch(/\bfixed\b/u);
    expect(rootNode.className).toMatch(/\bleft-0\b/u);
    expect(rootNode.classList.contains(MAIN_EDITOR_TITLE_BAR_TOP_CLASS)).toBe(true);
    expect(rootNode.getAttribute("data-has-title-bar")).toBe("true");

    const handle = ui.handle()!;
    expect(handle.style.width).toBe("32px");
    expect(handle.style.height).toBe("60px");
    expect(handle.style.marginLeft).toBe("0.5px");
    const path = handle.querySelector("svg path")!;
    expect(path.getAttribute("fill")).toBe("currentColor");
    // 2× 墨迹：SVG 盒子 32×40（Tailwind h-10 w-8），viewBox 仍是 1× 坐标
    const svg = handle.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 16 20");
    expect(svg.classList.contains("h-10")).toBe(true);
    expect(svg.classList.contains("w-8")).toBe(true);
    expect(svg.classList.contains("-scale-x-100")).toBe(false);
  });

  it("无标题栏时贴顶（top-0），不侵占拖拽区", async () => {
    const ui = await render({ hasTitleBar: false });
    const rootNode = container!.querySelector<HTMLElement>(
      '[data-testid="collapsed-sidebar-reveal"]',
    )!;
    expect(rootNode.className).toMatch(/\btop-0\b/u);
    expect(rootNode.getAttribute("data-has-title-bar")).toBe("false");
    expect(ui.handle()).not.toBeNull();
  });

  it("感应触发区与按钮分离：32px 宽、高度取 240 与 50% 的较小值", async () => {
    const ui = await render();
    const trigger = ui.trigger()!;
    expect(REVEAL_TRIGGER_WIDTH).toBe(32);
    expect(trigger.style.width).toBe("32px");
    expect(trigger.style.height).toBe("min(240px, 50%)");
    expect(trigger.contains(ui.handle())).toBe(true);
  });

  it("热区不参与命中（pointer-events: none），否则会吞掉正文最左侧的点击", async () => {
    const ui = await render();
    const className = ui.trigger()!.className;
    expect(className).toMatch(/\bpointer-events-none\b/u);
    expect(className).not.toMatch(/\bpointer-events-auto\b/u);
    // 没有任何点击处理：热区只是一块几何区域
    expect(ui.trigger()!.hasAttribute("onclick")).toBe(false);
  });

  it("透明命中区宽度跟随视觉盒、上下各外扩 18px（不向右侵入正文）", async () => {
    const ui = await render();
    const className = ui.handle()!.className;
    expect(REVEAL_HIT_INSET_Y).toBe(18);
    // Tailwind 任意值必须是字面量：常量改了这里必须一起改，单测负责把两边钉在一起
    expect(className).toContain("after:-top-[18px]");
    expect(className).toContain("after:-bottom-[18px]");
    expect(className).toContain("after:inset-x-0");
    expect(className).not.toContain("after:-right-2");
  });
});

describe("window 级指针追踪（不依赖 pointerenter）", () => {
  it("热区挂载时指针已在热区内：直接命中，不要求先移出再进入", async () => {
    // 收起之前指针就停在（未来的）热区上，之后一次都不再移动
    const ui = await render({ isCollapsed: false });
    expect(ui.handle()).toBeNull();
    await moveInside();

    // 折叠 → 热区在这一帧才出现（浏览器不会补发 pointerenter）
    await ui.rerender({ isCollapsed: true });
    await waitForPhase(ui.phase, "reveal");
  });

  it("指针在热区外时，挂载不会凭空显现", async () => {
    const ui = await render({ isCollapsed: false });
    await moveOutside();
    await ui.rerender({ isCollapsed: true });
    await act(async () => sleep(200));
    expect(ui.phase()).toBe("hidden");
  });
});

describe("显现 / 消失时序", () => {
  it("进入 120ms 前不出现，之后显现", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ui = await render();
      expect(ui.phase()).toBe("hidden");
      await moveInside();
      await act(async () => {
        vi.advanceTimersByTime(119);
      });
      expect(ui.phase()).toBe("hidden");
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(ui.phase()).toBe("reveal");
    } finally {
      vi.useRealTimers();
    }
  });

  it("离开 240ms 后才消失，且消失只动 opacity（不位移回缩）", async () => {
    const ui = await render();
    await moveInside();
    await waitForPhase(ui.phase, "reveal");

    await moveOutside();
    // 离开延迟 240ms：取 150ms 之前的采样点，仍应保持显现
    await act(async () => sleep(120));
    expect(ui.phase()).toBe("reveal");

    await waitForPhase(ui.phase, "fading");
    const handle = ui.handle()!;
    expect(handle.className).toMatch(/transition-\[opacity\]/u);
    expect(handle.className).toMatch(/translate-x-0/u);

    await waitForPhase(ui.phase, "hidden");
  });

  it("静止态：宽窗隐藏、窄窗 32% 常驻（可点击）且不被推出窗口左缘", async () => {
    const ui = await render();
    const className = ui.handle()!.className;
    expect(className).toMatch(/\bopacity-0\b/u);
    expect(className).toMatch(/max-\[960px\]:opacity-\[0\.32\]/u);
    expect(className).toMatch(/max-\[960px\]:translate-x-0/u);
    expect(className).toMatch(/max-\[960px\]:pointer-events-auto/u);
  });

  it("显现时从 translateX(-6px) 滑入", async () => {
    const ui = await render();
    expect(ui.handle()!.className).toMatch(/-translate-x-1\.5/u);
    await moveInside();
    await waitForPhase(ui.phase, "reveal");
    expect(ui.handle()!.className).toMatch(/transition-\[opacity,transform\]/u);
    expect(ui.handle()!.className).toMatch(/duration-160/u);
  });
});

describe("命中与交互", () => {
  it("只在收起请求开始后拦截左缘，即使 React 尚未挂载把手", async () => {
    const onReveal = vi.fn();
    const ui = await render({ isCollapsed: false, onReveal });
    const dispatchEdgePointerDown = () => {
      const event = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: INSIDE.x,
        clientY: INSIDE.y,
      });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };

    await act(async () => {
      expect(dispatchEdgePointerDown()).toBe(false);
      startPanelMotion("expand");
      expect(dispatchEdgePointerDown()).toBe(false);
      startPanelMotion("collapse");
      expect(ui.handle()).toBeNull();
      expect(dispatchEdgePointerDown()).toBe(true);
    });
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("点击左键触发展开，并在指针离开热区前不再闪回", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    await moveInside();
    await act(async () => sleep(150));

    await act(async () =>
      ui.handle()!.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: INSIDE.x,
          clientY: INSIDE.y,
        }),
      ),
    );
    expect(onReveal).toHaveBeenCalledTimes(1);

    // 指针还留在热区里，但把手已被抑制 → 不再显现
    await act(async () => sleep(200));
    expect(ui.phase()).not.toBe("reveal");
  });

  it("再次折叠会清零抑制（不能跨折叠周期残留）", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    await moveInside();
    await act(async () => sleep(150));
    await act(async () =>
      ui.handle()!.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: INSIDE.x,
          clientY: INSIDE.y,
        }),
      ),
    );
    expect(onReveal).toHaveBeenCalledTimes(1);
    await act(async () => sleep(200));
    expect(ui.phase()).not.toBe("reveal");

    // 展开 → 再折叠：上一轮的抑制必须清零，指针一直在热区，仍然应该显现
    await ui.rerender({ isCollapsed: false });
    await ui.rerender({ isCollapsed: true });
    await waitForPhase(ui.phase, "reveal");
  });

  it("中键 / 右键不触发展开", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    await act(async () =>
      ui.handle()!.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 2,
          clientX: INSIDE.x,
          clientY: INSIDE.y,
        }),
      ),
    );
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("侧栏动画进行中点热区也能展开：不能吞掉点击", async () => {
    const onReveal = vi.fn();
    await render({ onReveal });
    startPanelMotion();
    await act(async () => sleep(0));

    // 热区不再接收指针事件，打断路径改由 window 级 pointerdown + 几何命中接管
    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: INSIDE.x,
          clientY: INSIDE.y,
        }),
      );
    });
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("动画中点把手不会重复展开（window 拦截跳过把手自己处理的点击）", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    startPanelMotion();
    await act(async () => sleep(0));

    await act(async () => {
      ui.handle()!.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: INSIDE.x,
          clientY: INSIDE.y,
        }),
      );
    });
    // 只有把手自己的 onPointerDown 生效一次
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("动画中热区外的点击不拦截（交给正文）", async () => {
    const onReveal = vi.fn();
    await render({ onReveal });
    startPanelMotion();
    await act(async () => sleep(0));

    let defaultPrevented = false;
    await act(async () => {
      const event = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 900,
        clientY: INSIDE.y,
      });
      document.body.dispatchEvent(event);
      defaultPrevented = event.defaultPrevented;
    });
    expect(onReveal).not.toHaveBeenCalled();
    expect(defaultPrevented).toBe(false);
  });

  it("静息态点左缘不拦截：事件必须落到正文（能放光标 / 选词）", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    expect(ui.phase()).toBe("hidden");

    let defaultPrevented = false;
    await act(async () => {
      const event = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: INSIDE.x,
        clientY: INSIDE.y,
      });
      document.body.dispatchEvent(event);
      defaultPrevented = event.defaultPrevented;
    });
    expect(onReveal).not.toHaveBeenCalled();
    expect(defaultPrevented).toBe(false);
  });

  it("键盘聚焦即显现；失焦后按 240ms 延迟消失", async () => {
    const ui = await render();
    await act(async () => ui.handle()!.focus());
    // 聚焦不走 120ms 进入延迟（§3.5「聚焦即显现」）
    await act(async () => sleep(30));
    expect(ui.phase()).toBe("reveal");

    await act(async () => ui.handle()!.blur());
    await act(async () => sleep(60));
    expect(ui.phase()).not.toBe("hidden");
  });

  it("焦点环是把手内部的专用叠层：内收 2px、四边完整、不进 AX、不拦指针", async () => {
    // WKWebView 把父级 outline 画在子元素背景之下，button 自己画环会被 chrome 面盖成只剩圆角弧
    // （原生验收实测）。环改由 button 内的专用叠层绘制，这里锁住它的可见样式与无障碍契约。
    const ui = await render();
    const ring = ui.ring()!;
    expect(ring).not.toBeNull();
    expect(ring.getAttribute("aria-hidden")).toBe("true");
    expect(ring.className).toMatch(/\bpointer-events-none\b/u);
    // 内收 2px（等价 outline-offset: -2px）+ 同心圆角 12px（跟随 2× 视觉盒）
    expect(ring.className).toMatch(/inset-0/u);
    expect(ring.className).toContain(`rounded-r-[${REVEAL_HANDLE_RADIUS}px]`);
    expect(ring.className).toMatch(/\bborder-2\b/u);
    expect(ring.className).toMatch(/border-\[var\(--theme-primary\)\]/u);
    // 只有键盘焦点才显现（group-focus-visible），默认透明
    expect(ring.className).toMatch(/\bopacity-0\b/u);
    expect(ring.className).toMatch(/group-focus-visible\/handle:opacity-100/u);
    // forced-colors 下自定义色会被系统覆盖：留系统焦点色兜底
    expect(ring.className).toMatch(/forced-colors:border-\[CanvasText\]/u);
  });

  it("button 自己不再画 outline（避免 WebKit 下被 chrome 面遮住的双份环）", async () => {
    const ui = await render();
    const className = ui.handle()!.className;
    expect(className).toMatch(/\boutline-none\b/u);
    expect(className).not.toMatch(/focus-visible:outline-2/u);
    expect(className).not.toMatch(/focus-visible:outline-offset/u);
  });

  it("焦点环为独立叠层（DOM 顺序紧接在图标之前）", async () => {
    const ui = await render();
    const button = ui.handle()!;
    const ids = [...button.children].map(
      (child) => child.getAttribute("data-testid") ?? child.tagName,
    );
    expect(ids).toEqual(["sidebar-reveal-focus-ring", "SPAN"]);
  });

  it("键盘聚焦/失焦由按钮驱动，环自身不是焦点停靠点", async () => {
    const ui = await render();
    const button = ui.handle()!;
    await act(async () => button.focus());
    expect(document.activeElement).toBe(button);
    expect(ui.ring()!.getAttribute("tabindex")).toBeNull();
    expect(ui.phase()).toBe("reveal");
    await act(async () => button.blur());
    expect(document.activeElement).not.toBe(button);
  });
});

describe("文案与无标题栏", () => {
  it("aria-label 走 sidebar.showSidebar，tooltip 附实际快捷键", async () => {
    mocks.settings = {
      shortcuts: [
        { id: "view.toggleSidebarPrimary", key: "Mod-Shift-B", defaultKey: "Mod-Shift-B" },
      ],
    };
    const ui = await render();
    const handle = ui.handle()!;
    expect(handle.getAttribute("aria-label")).toBe("显示侧栏");
    expect(handle.getAttribute("title")?.startsWith("显示侧栏")).toBe(true);
    expect(handle.getAttribute("title")).toContain("Shift");
    expect(handle.getAttribute("title")).toContain("B");
  });

  it("没有绑定时 tooltip 只显示动作名（不伪造快捷键）", async () => {
    const ui = await render();
    expect(ui.handle()!.getAttribute("title")).toBe("显示侧栏");
  });
});

describe("停留窗口（收起提示）", () => {
  it("收起即进入提示相位：120ms 淡入（不做位移），不先掉一帧隐藏", async () => {
    const ui = await render();
    startHold(60);
    await act(async () => sleep(0));
    expect(ui.phase()).toBe("hint");
    expect(ui.handle()!.className).toMatch(/transition-\[opacity\]/u);
    expect(ui.handle()!.className).not.toMatch(/transition-\[opacity,transform\]/u);
    expect(ui.handle()!.className).toMatch(/opacity-100/u);

    await waitForPhase(ui.phase, "hidden");
  });

  it("停留窗口结束后指针仍在热区 → 保持显现（不先消失再等重新进入）", async () => {
    const ui = await render();
    await moveInside();
    startHold(80);
    await act(async () => sleep(20));
    expect(ui.handle()!.className).toMatch(/opacity-100/u);

    await act(async () => sleep(120));
    expect(ui.phase()).toBe("reveal");
    expect(ui.handle()!.className).toMatch(/opacity-100/u);
  });

  it("停留窗口结束后指针不在热区 → 淡回静止（120ms 后 hidden）", async () => {
    const ui = await render();
    startHold(60);
    await act(async () => sleep(20));
    expect(ui.phase()).toBe("hint");
    await waitForPhase(ui.phase, "hidden", 1000);
  });
});

describe("展开退场", () => {
  it("展开时 100ms 淡出 + scale(0.96) 后卸载", async () => {
    const ui = await render();
    await act(async () => ui.rerender({ isCollapsed: false }));
    expect(ui.phase()).toBe("exiting");
    const handle = ui.handle()!;
    expect(handle.className).toMatch(/scale-\[0\.96\]/u);
    expect(handle.className).toMatch(/origin-left/u);
    expect(handle.className).toMatch(/duration-100/u);

    await act(async () => sleep(140));
    expect(ui.handle()).toBeNull();
  });
});

describe("键盘焦态升级", () => {
  /**
   * 放在**文件最后**：这条用例要真的派发一次 keydown，而 jsdom 的 `:focus-visible`
   * 是文档级状态（实测「聚焦 + keydown」之后，同一文档里后续用例的 focus 会读成 false），
   * 排在前面会让后面所有依赖焦点显现的用例假失败。同理，将来新增用例请加在它之前。
   */
  it("鼠标落焦不点亮箭头；随后按任意键，箭头跟着焦点环一起出现", async () => {
    const ui = await render();
    const handle = ui.handle()!;
    // jsdom 的 `:focus-visible` 在 focus 后恒为 true，这里只在这一个按钮上模拟浏览器：
    // 鼠标 / 程序化落焦时为 false，keydown 之后才会被浏览器打开。
    let focusVisible = false;
    const originalMatches = handle.matches.bind(handle);
    handle.matches = (selector: string) =>
      selector === ":focus-visible" ? focusVisible : originalMatches(selector);

    await act(async () => handle.focus());
    expect(document.activeElement).toBe(handle);
    await act(async () => sleep(30));
    // 焦点在把手上，但用户是鼠标操作：箭头保持静止（宽窗静止态 = 全隐藏）
    expect(ui.phase()).toBe("hidden");

    // 全局快捷键（⌘⇧B 之类）不是「在用键盘操作这颗按钮」：不点亮箭头
    focusVisible = true;
    await act(async () => {
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "B", metaKey: true, shiftKey: true, bubbles: true }),
      );
    });
    await act(async () => sleep(30));
    expect(ui.phase()).toBe("hidden");

    focusVisible = true; // 浏览器在 keydown 把 `:focus-visible` 打开
    await act(async () => {
      handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => sleep(30));
    // 焦点环出现时箭头也必须出来，否则「聚焦了却看不见焦点在哪」
    expect(ui.phase()).toBe("reveal");
  });
});
