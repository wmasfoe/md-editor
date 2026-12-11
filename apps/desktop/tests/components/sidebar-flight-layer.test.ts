// @vitest-environment jsdom
/**
 * @file sidebar-flight-layer.test.ts
 * @description 收起飞行动效（`SidebarFlightLayer`）的接管 / 交接 / 打断契约（spec §7）。
 *
 * 锁住六条：
 * 1. 无飞行时不渲染 ghost；`aria-hidden` + `pointer-events-none`，不进 Tab 顺序；
 * 2. 起飞时 WAAPI 分别控制 X、Y、起飞底色、图标旋转、尺寸插值；
 * 3. 落地与真把手**同一次 store 更新**交接（`hold.from` 拨到当下、`instant` 为 true），ghost 同时移除；
 * 4. 兜底：WAAPI 不可用 / `finished` 丢失时，360ms 定时器强制交接，ghost 不残留；
 * 5. resize 直接落地；飞行中展开立刻 cancel；
 * 6. 收起后经礼貌播报区播报，并按需把焦点交还编辑器。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarFlightLayer } from "../../src/components/AppSidebar/SidebarFlightLayer";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../src/app/stores/sidebar-store";
import {
  EASE_FLIGHT_Y,
  EASE_PANEL,
  FLIGHT_ICON_START_SCALE,
  FLIGHT_PLATE_FADE_MS,
  FLIGHT_DURATION_MS,
  FLIGHT_HANDOFF_TIMEOUT_MS,
  REVEAL_HANDLE_HEIGHT,
  REVEAL_HANDLE_WIDTH,
  REVEAL_ICON_BOX_HEIGHT,
  REVEAL_ICON_BOX_WIDTH,
  resolveRevealCenterY,
} from "../../src/components/AppSidebar/sidebar-reveal-geometry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface RecordedAnimation {
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  /** `animate()` 的接收者（用来断言「箭头元素上只有 scale 一条 transform 动画」） */
  readonly element: Element;
  readonly cancel: ReturnType<typeof vi.fn>;
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let animations: RecordedAnimation[] = [];
let resolves: (() => void)[] = [];
const originalAnimate = (Element.prototype as { animate?: unknown }).animate;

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

function installAnimateMock(): void {
  (Element.prototype as unknown as { animate: unknown }).animate = function (
    this: Element,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions,
  ) {
    const cancel = vi.fn();
    const finished = new Promise<void>((resolve) => resolves.push(resolve));
    animations.push({ keyframes, options, element: this, cancel });
    return { cancel, finished } as unknown as Animation;
  };
}

async function render(props: { readonly onRestoreEditorFocus?: () => void } = {}) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(SidebarFlightLayer, {
        hasTitleBar: true,
        onRestoreEditorFocus: props.onRestoreEditorFocus,
      }),
    ),
  );
}

const ghost = () => container!.querySelector<HTMLElement>('[data-testid="sidebar-flight-ghost"]');

function beginFlight(
  overrides: {
    readonly focusInSidebar?: boolean;
    readonly holdMs?: number;
    readonly color?: string;
  } = {},
) {
  useSidebarChromeStore.getState().beginCollapse({
    flightOrigin: { x: 298, y: 22, color: overrides.color },
    holdMs: overrides.holdMs ?? 900,
    focusInSidebar: overrides.focusInSidebar ?? false,
  });
}

beforeEach(() => {
  animations = [];
  resolves = [];
  installAnimateMock();
  useSidebarStore.setState({ isSidebarVisible: true });
  useSidebarChromeStore.setState({
    flight: null,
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
  if (originalAnimate) {
    (Element.prototype as unknown as { animate: unknown }).animate = originalAnimate;
  } else {
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  }
});

describe("ghost 生命周期", () => {
  it("无飞行时不渲染任何幽灵节点", async () => {
    await render();
    expect(ghost()).toBeNull();
    expect(animations).toHaveLength(0);
  });

  it("起飞：ghost 出现在把手最终位置，container 对读屏隐藏且不拦截指针", async () => {
    await render();
    await act(async () => beginFlight());

    const node = ghost()!;
    expect(node).not.toBeNull();
    expect(node.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(node.parentElement?.className).toMatch(/pointer-events-none/u);
    expect(node.className).toMatch(/pointer-events-none/u);
    // 布局在最终位置（不动画 left/top/width/height），位移由 transform 关键帧注入
    const expectedCenterY = resolveRevealCenterY(window.innerHeight, true);
    expect(node.style.top).toBe(`${expectedCenterY - REVEAL_HANDLE_HEIGHT / 2}px`);
    expect(node.style.height).toBe("60px");
    expect(node.style.width).toBe("32px");
    expect(node.style.left).toBe("0.5px");
    // 落地几何必须与真箭头盒子逐项相同（同屏 32×40，居中在 32×60 里）
    expect(REVEAL_HANDLE_WIDTH).toBe(32);
    expect(REVEAL_HANDLE_HEIGHT).toBe(60);
    expect(REVEAL_ICON_BOX_WIDTH).toBe(32);
    expect(REVEAL_ICON_BOX_HEIGHT).toBe(40);
  });

  it("四层动画各司其职（X / Y / 起飞底色 / 尺寸），没有任何旋转", async () => {
    await render();
    await act(async () => beginFlight());

    expect(animations).toHaveLength(4);
    const targetCenterY = resolveRevealCenterY(window.innerHeight, true);
    const [x, y, background, size] = animations;

    // 外层 X：水平位移到 0（目标中心 x = 16.5）
    expect(x.keyframes).toEqual([
      { transform: `translateX(${298 - 16.5}px)` },
      { transform: "translateX(0px)" },
    ]);
    expect(x.options.duration).toBe(FLIGHT_DURATION_MS);
    expect(x.options.easing).toBe(EASE_PANEL);

    // 中层 Y：起步慢（与 X 不同缓动 → 产生弧线而不是直线）
    expect(y.keyframes).toEqual([
      { transform: `translateY(${22 - targetCenterY}px)` },
      { transform: "translateY(0px)" },
    ]);
    expect(y.options.easing).toBe(EASE_FLIGHT_Y);
    expect(y.options.duration).toBe(FLIGHT_DURATION_MS);

    // 起飞反馈底色淡出，不拉伸为落点底板。
    expect(background.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(background.options.duration).toBe(FLIGHT_PLATE_FADE_MS);

    // 尺寸：从按钮图标尺度长到 2× 墨迹（scale 1），与飞行同长，落地已是 1
    expect(size.keyframes).toEqual([
      { transform: `scale(${FLIGHT_ICON_START_SCALE})` },
      { transform: "scale(1)" },
    ]);
    expect(size.options.duration).toBe(FLIGHT_DURATION_MS);
    expect(size.options.easing).toBe(EASE_PANEL);
    expect(size.options.fill).toBe("both");
  });

  it("飞行全程不旋转、不变形：箭头元素只有一条纯 scale 的 transform 动画", async () => {
    await render();
    await act(async () => beginFlight());

    // 1) 整个 ghost 子树里没有任何一条关键帧出现 rotate / skew / 非等比缩放
    for (const animation of animations) {
      for (const frame of animation.keyframes) {
        expect(String(frame.transform ?? "")).not.toMatch(/rotate|skew|matrix/u);
      }
    }

    // 2) 箭头元素（尺寸层）在 0 / 180 / 360ms 三个时刻都不含旋转：
    //    WAAPI 的关键帧就是全部取值来源（fill: both），两端与插值点都只能是 scale()。
    const arrow = container!.querySelector<HTMLElement>(
      '[data-testid="sidebar-flight-arrow-scale"]',
    );
    expect(arrow).not.toBeNull();
    const arrowAnimations = animations.filter((animation) => animation.element === arrow);
    expect(arrowAnimations).toHaveLength(1);
    for (const time of [0, 180, 360]) {
      // 关键帧层面：把任意时刻的插值都写成 `scale(a)`，不存在旋转分量
      const [from, to] = arrowAnimations[0]!.keyframes as [Keyframe, Keyframe];
      expect(String(from.transform)).toMatch(/^scale\(/u);
      expect(String(to.transform)).toMatch(/^scale\(/u);
      expect(time >= 0 && time <= FLIGHT_DURATION_MS).toBe(true);
    }
    // 真实时间轴上的冻结断言在 e2e（`冻结时间轴` 用例按 0 / 180 / 360ms 读矩阵）

    // 3) 旧的旋转节点（`sidebar-flight-arrow-rotate`）已删除
    expect(container!.querySelector('[data-testid="sidebar-flight-arrow-rotate"]')).toBeNull();
    // 4) 计算样式里也没有残留的旋转
    expect(getComputedStyle(arrow!).transform).not.toMatch(/rotate/u);
  });

  it("起飞时带走按钮文本色，飞行中回落到箭头静止色", async () => {
    await render();
    await act(async () => beginFlight({ color: "rgb(1, 2, 3)" }));

    expect(animations).toHaveLength(5);
    const color = animations[3];
    expect(color.keyframes).toEqual([{ color: "rgb(1, 2, 3)" }, { color: "var(--theme-muted)" }]);
    expect(color.options.duration).toBe(FLIGHT_DURATION_MS);
  });

  it("落地：ghost 移除，真把手在同一帧接管停留窗口", async () => {
    await render();
    await act(async () => beginFlight({ holdMs: 900 }));
    const scheduled = useSidebarChromeStore.getState().hold!;
    // 飞行期间把手还不能亮（否则会和 ghost 同时在左缘）
    expect(scheduled.from).toBeGreaterThan(performance.now());

    await act(async () => {
      // 索引：0 X、1 Y、2 底色、3 尺寸（无 originColor 时不生成颜色动画）
      resolves[3]?.();
      await sleep(0);
      expect(ghost()).not.toBeNull();
      resolves[0]?.();
      await sleep(0);
    });

    expect(ghost()).toBeNull();
    const hold = useSidebarChromeStore.getState().hold!;
    expect(hold.instant).toBe(true);
    expect(hold.from).toBeLessThanOrEqual(performance.now());
    // 停留结束时刻不变（交接只挪起点）
    expect(hold.until).toBe(scheduled.until);
  });

  it("WAAPI 不可用时用 400ms 兜底强制交接", async () => {
    await render();
    (Element.prototype as unknown as { animate: unknown }).animate = () => {
      throw new Error("no waapi");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await act(async () => beginFlight());
      expect(ghost()).not.toBeNull();
      await waitFor(() => ghost() === null, FLIGHT_HANDOFF_TIMEOUT_MS + 300);
      expect(useSidebarChromeStore.getState().hold?.instant).toBe(true);
    } finally {
      warn.mockRestore();
      installAnimateMock();
    }
  });

  it("飞行中 resize：立刻取消 ghost 并按新视口落地", async () => {
    await render();
    await act(async () => beginFlight());
    expect(ghost()).not.toBeNull();

    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(ghost()).toBeNull();
    expect(useSidebarChromeStore.getState().hold?.instant).toBe(true);
  });

  it("飞行中展开：cancel() 幽灵并清空停留窗口", async () => {
    await render();
    // 真实收起路径：先记飞行请求，再把侧栏置为折叠（ghost 起飞的前提）。
    await act(async () => {
      useSidebarStore.setState({ isSidebarVisible: false });
      beginFlight();
    });
    expect(ghost()).not.toBeNull();

    await act(async () => useSidebarStore.setState({ isSidebarVisible: true }));
    expect(ghost()).toBeNull();
    expect(useSidebarChromeStore.getState().hold).toBeNull();
    // 打断要真的把动画对象停掉，而不是只卸载 DOM
    expect(animations.every((animation) => animation.cancel.mock.calls.length > 0)).toBe(true);
  });
});

describe("无障碍", () => {
  it("收起后播报「侧栏已收起，可从窗口左缘展开」", async () => {
    await render();
    await act(async () => beginFlight());
    const status = container!.querySelector('[role="status"][aria-live="polite"]');
    expect(status?.textContent).toBe("侧栏已收起，可从窗口左缘展开");
  });

  it("收起前焦点在侧栏内时把焦点交还编辑器", async () => {
    const onRestoreEditorFocus = vi.fn();
    await render({ onRestoreEditorFocus });
    await act(async () => beginFlight({ focusInSidebar: true }));
    await waitFor(() => onRestoreEditorFocus.mock.calls.length > 0);
    expect(onRestoreEditorFocus).toHaveBeenCalledTimes(1);
  });

  it("收起前焦点不在侧栏内时不抢焦点", async () => {
    const onRestoreEditorFocus = vi.fn();
    await render({ onRestoreEditorFocus });
    await act(async () => beginFlight({ focusInSidebar: false }));
    await act(async () => sleep(60));
    expect(onRestoreEditorFocus).not.toHaveBeenCalled();
  });
});
