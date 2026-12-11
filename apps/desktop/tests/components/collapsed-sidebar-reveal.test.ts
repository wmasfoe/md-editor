// @vitest-environment jsdom
/**
 * @file collapsed-sidebar-reveal.test.ts
 * @description 折叠态左缘把手（`CollapsedSidebarReveal`）的交互契约（spec §3 / §6 / §8.1 / §9）。
 *
 * 锁住七条：
 * 1. 只在折叠时挂载；容器贴窗口左缘、有标题栏时从 44px 起，视觉盒 32×60（2× 定稿档）；
 * 2. 指针进入触发区 120ms 后才显现（滤掉沿左缘路过），离开 240ms 后才消失；
 * 3. 显现是 opacity + `translateX(-6px)→0`，消失只有 opacity（不做位移回缩）；
 * 4. 键盘聚焦即显现，focus 环内收（`outline-offset: -2px`）不被窗口边裁掉；
 * 5. 点击/回车只调用一次 `onReveal`，之后指针离开触发区之前不再闪回；
 * 6. 飞行落地交接必须是「瞬时」相位（无过渡），停留结束后才淡出；
 * 7. 展开时 100ms 淡出（只改变透明度）后卸载，不飞回顶行。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollapsedSidebarReveal } from "../../src/components/AppSidebar/CollapsedSidebarReveal";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import {
  REVEAL_HIT_INSET_Y,
  REVEAL_HANDLE_RADIUS,
  REVEAL_TRIGGER_WIDTH,
} from "../../src/components/AppSidebar/sidebar-reveal-geometry";

const mocks = vi.hoisted(() => ({
  settings: { shortcuts: [] as readonly { id: string; key: string; defaultKey: string }[] },
}));

vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({ settings: mocks.settings }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * 轮询等待某个相位。
 *
 * 相位推进里有一处 `requestAnimationFrame`（退场必须先让「带 opacity 过渡」的同视觉
 * 相位落一帧，浏览器才会启动过渡），实机与 jsdom 的帧边界都不保证与睡眠切点对齐，
 * 所以等待终点用轮询而不是拍一个固定毫秒数。
 */
async function waitForPhase(
  read: () => string | null | undefined,
  expected: string,
  timeoutMs = 500,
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

/** React 的 onPointerEnter / onPointerLeave 经 pointerover / pointerout 合成 */
function enterElement(element: Element): void {
  element.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: null }));
}

function leaveElement(element: Element): void {
  element.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: null }));
}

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

beforeEach(() => {
  useSidebarChromeStore.setState({ flight: null, hold: null, announcementId: 0 });
  mocks.settings = { shortcuts: [] };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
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

describe("显现 / 消失时序", () => {
  it("进入 120ms 前不出现，之后显现", async () => {
    const ui = await render();
    expect(ui.phase()).toBe("hidden");

    await act(async () => enterElement(ui.trigger()!));
    await act(async () => sleep(100));
    expect(ui.phase()).toBe("hidden");

    await act(async () => sleep(40));
    expect(ui.phase()).toBe("reveal");
  });

  it("离开 240ms 后才消失，且消失只动 opacity（不位移回缩）", async () => {
    const ui = await render();
    await act(async () => enterElement(ui.trigger()!));
    await act(async () => sleep(150));
    expect(ui.phase()).toBe("reveal");

    await act(async () => leaveElement(ui.trigger()!));
    await act(async () => sleep(200));
    expect(ui.phase()).toBe("reveal");

    await waitForPhase(ui.phase, "fading");
    const handle = ui.handle()!;
    expect(handle.className).toMatch(/transition-\[opacity\]/u);
    expect(handle.className).toMatch(/translate-x-0/u);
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
    await act(async () => enterElement(ui.trigger()!));
    await act(async () => sleep(150));
    expect(ui.handle()!.className).toMatch(/transition-\[opacity,transform\]/u);
    expect(ui.handle()!.className).toMatch(/duration-160/u);
  });
});

describe("命中与交互", () => {
  it("点击左键触发展开，并在指针离开前不再闪回", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    await act(async () => enterElement(ui.trigger()!));
    await act(async () => sleep(150));

    await act(async () =>
      ui.handle()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })),
    );
    expect(onReveal).toHaveBeenCalledTimes(1);

    // 指针还留在触发区里，但把手已被抑制 → 不再显现
    await act(async () => sleep(200));
    expect(ui.phase()).not.toBe("reveal");
  });

  it("中键 / 右键不触发展开", async () => {
    const onReveal = vi.fn();
    const ui = await render({ onReveal });
    await act(async () =>
      ui.handle()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 })),
    );
    expect(onReveal).not.toHaveBeenCalled();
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

describe("停留窗口与交接", () => {
  it("飞行落地相位必须瞬时（无过渡），停留结束后才淡出", async () => {
    const now = performance.now();
    useSidebarChromeStore.setState({
      hold: { id: 1, from: now, until: now + 60, instant: true },
    });
    const ui = await render();
    await act(async () => sleep(20));
    expect(ui.phase()).toBe("landed");
    expect(ui.handle()!.className).toMatch(/transition-none/u);

    await waitForPhase(ui.phase, "fading");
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
  it("展开时 100ms 淡出后卸载", async () => {
    const ui = await render();
    await act(async () => ui.rerender({ isCollapsed: false }));
    expect(ui.phase()).toBe("exiting");
    const handle = ui.handle()!;
    expect(handle.className).not.toMatch(/scale-\[0\.96\]/u);
    expect(handle.className).toMatch(/origin-left/u);
    expect(handle.className).toMatch(/duration-100/u);

    await act(async () => sleep(140));
    expect(ui.handle()).toBeNull();
  });
});
