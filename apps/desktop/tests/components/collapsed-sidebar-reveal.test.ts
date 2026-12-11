// @vitest-environment jsdom
/**
 * @file collapsed-sidebar-reveal.test.ts
 * @description 折叠态左缘把手（`CollapsedSidebarReveal`）的交互契约（spec §3 / §6 / §8.1 / §9）。
 *
 * 锁住十条：
 * 1. 只在折叠时挂载；容器贴窗口左缘、有标题栏时从 44px 起，视觉盒 32×60（2× 定稿档）；
 * 2. **指针命中走 window 级 `pointermove` + 热区矩形复检**，不依赖 `pointerenter`
 *    （元素在静止指针下出现时浏览器不补发）—— 热区挂载时、动画结束时都复检；
 * 3. 指针进入 120ms 后才显现（滤掉沿左缘路过），离开 240ms 后才消失；
 * 4. 显现是 opacity + `translateX(-6px)→0`，消失只有 opacity（不做位移回缩）；
 * 5. 键盘聚焦即显现，focus 环内收不被窗口边裁掉；
 * 6. 点击/回车只调用一次 `onReveal`，之后指针离开热区之前不再闪回；**再次折叠必须清零抑制**；
 * 7. 飞行落地交接必须是「瞬时」相位（无过渡），停留结束后才淡出；交接时指针已在热区 → 直接 shown；
 * 8. 侧栏动画进行中（飞行 0–360ms）把手挂载但不可见，点热区仍然能展开（不吞点击）；
 * 9. 展开时 100ms 淡出 + `scale(0.96)` 后卸载，不飞回顶行；
 * 10. 感应热区**不参与命中测试**（`pointer-events: none`）：静息态点左缘落到正文，
 *     只有飞行中的「点左缘 = 再次展开」由 window 级 pointerdown + 矩形命中接住。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollapsedSidebarReveal } from "../../src/components/AppSidebar/CollapsedSidebarReveal";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../src/app/stores/sidebar-motion-store";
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

function startFlight(): void {
  useSidebarChromeStore.setState({
    flight: { id: 1, originX: 298, originY: 22, holdMs: 900 },
    hold: { id: 1, from: performance.now() + 360, until: performance.now() + 1260, instant: true },
  });
}

beforeEach(() => {
  useSidebarChromeStore.setState({ flight: null, hold: null, announcementId: 0 });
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
  it("展开态不挂载 DOM", async () => {
    const ui = await render({ isCollapsed: false });
    expect(ui.handle()).toBeNull();
  });

  it("折叠态：容器贴窗口左缘、有标题栏从 44px 起，视觉盒 32×60", async () => {
    const ui = await render();
    const rootNode = container!.querySelector<HTMLElement>(
      '[data-testid="collapsed-sidebar-reveal"]',
    )!;
    expect(rootNode.className).toMatch(/\bfixed\b/u);
    expect(rootNode.className).toMatch(/\bleft-0\b/u);
    expect(rootNode.className).toMatch(/\btop-11\b/u);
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

  it("飞行中指针进入：交接后直接 shown（不等 120ms 意图延迟、不先闪一下再灭）", async () => {
    const ui = await render();
    startFlight();
    await act(async () => sleep(0));
    // 动画进行中：把手挂载但不可见（flight 相位），不因 hover 提前亮起来
    expect(ui.phase()).toBe("flight");

    await moveInside();
    await act(async () => sleep(30));
    expect(ui.phase()).toBe("flight");

    // ghost 落地（与 hold 起点同一次 store 更新）
    const now = performance.now();
    useSidebarChromeStore.setState({
      flight: null,
      hold: { id: 1, from: now, until: now + 200, instant: true },
    });
    await act(async () => sleep(20));
    expect(ui.phase()).toBe("reveal");
    expect(ui.handle()!.className).toMatch(/opacity-100/u);
  });
});

describe("显现 / 消失时序", () => {
  it("进入 120ms 前不出现，之后显现", async () => {
    const ui = await render();
    expect(ui.phase()).toBe("hidden");

    await moveInside();
    // 采样点取 60ms（120ms 延迟的一半）：CI 上 `sleep()` 可能被事件循环拖后，
    // 贴着 120ms 采样会把「定时器抖动」误判成「延迟没生效」。
    await act(async () => sleep(60));
    expect(ui.phase()).toBe("hidden");

    await waitForPhase(ui.phase, "reveal");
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
    expect(className).toMatch(/max-\[959px\]:opacity-\[0\.32\]/u);
    expect(className).toMatch(/max-\[959px\]:translate-x-0/u);
    expect(className).toMatch(/max-\[959px\]:pointer-events-auto/u);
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

  it("动画进行中（flight 相位）点热区也能展开：不能吞掉点击", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    startFlight();
    await act(async () => sleep(0));
    expect(ui.phase()).toBe("flight");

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
    startFlight();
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
    startFlight();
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

describe("停留窗口与飞行交接", () => {
  it("飞行中把手挂载但不可见，且保留可点击（flight 相位）", async () => {
    const ui = await render();
    startFlight();
    await act(async () => sleep(0));
    expect(ui.phase()).toBe("flight");
    expect(ui.handle()!.className).toMatch(/\bopacity-0\b/u);
    expect(ui.handle()!.className).toMatch(/pointer-events-auto/u);
    expect(ui.handle()!.className).toMatch(/transition-none/u);
  });

  it("飞行落地相位必须瞬时（无过渡），停留结束后才淡出", async () => {
    const now = performance.now();
    useSidebarChromeStore.setState({
      hold: { id: 1, from: now, until: now + 60, instant: true },
    });
    const ui = await render();
    await act(async () => sleep(20));
    expect(ui.phase()).toBe("landed");
    expect(ui.handle()!.className).toMatch(/transition-none/u);

    await waitForPhase(ui.phase, "hidden");
  });

  it("交接时指针已在热区：直接 shown，停留结束也不消失", async () => {
    const ui = await render();
    await moveInside();
    const now = performance.now();
    useSidebarChromeStore.setState({
      hold: { id: 1, from: now, until: now + 80, instant: true },
    });
    await act(async () => sleep(20));
    // 交接那一刻走「瞬时」相位或直接 shown，但绝不能是隐藏
    expect(ui.handle()!.className).toMatch(/opacity-100/u);

    // 停留窗口结束后指针仍在热区 → 保持显现（不先消失再等重新进入）
    await act(async () => sleep(120));
    expect(ui.phase()).toBe("reveal");
    expect(ui.handle()!.className).toMatch(/opacity-100/u);
  });

  it("不飞行时的停驻提示用 120ms 淡入（不做位移）", async () => {
    const now = performance.now();
    useSidebarChromeStore.setState({
      hold: { id: 2, from: now, until: now + 60, instant: false },
    });
    const ui = await render();
    await act(async () => sleep(20));
    expect(ui.phase()).toBe("hint");
    expect(ui.handle()!.className).toMatch(/transition-\[opacity\]/u);
    expect(ui.handle()!.className).not.toMatch(/transition-\[opacity,transform\]/u);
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
