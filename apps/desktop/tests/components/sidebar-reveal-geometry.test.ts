// @vitest-environment jsdom
/**
 * @file sidebar-reveal-geometry.test.ts
 * @description 折叠态把手 / 飞行动效的几何与时序契约（数值唯一事实来源）。
 *
 * 这些常量同时被把手布局、ghost 关键帧、e2e 几何断言消费；任何一处漂移都会在
 * 交接帧变成 1–2px 跳变，所以用纯函数测试把它们钉死。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EASE_FLIGHT_Y,
  EASE_IN_OUT,
  EASE_OUT,
  EASE_PANEL,
  FLIGHT_DURATION_MS,
  FLIGHT_HANDOFF_TIMEOUT_MS,
  FLIGHT_ICON_DELAY_MS,
  FLIGHT_ICON_MS,
  FLIGHT_ICON_START_SCALE,
  REVEAL_HANDLE_CENTER_X,
  REVEAL_HANDLE_HEIGHT,
  REVEAL_HANDLE_INSET_X,
  REVEAL_HANDLE_RADIUS,
  REVEAL_HANDLE_WIDTH,
  REVEAL_HINT_SEEN_STORAGE_KEY,
  REVEAL_HIT_HEIGHT,
  REVEAL_HIT_INSET_Y,
  REVEAL_HIT_WIDTH,
  REVEAL_HOLD_FIRST_MS,
  REVEAL_HOLD_MS,
  REVEAL_ICON_BOX_HEIGHT,
  REVEAL_ICON_BOX_WIDTH,
  REVEAL_ICON_INK_CENTER_X,
  REVEAL_ICON_INK_HEIGHT,
  REVEAL_ICON_INK_WIDTH,
  REVEAL_TRIGGER_MAX_HEIGHT,
  REVEAL_TRIGGER_WIDTH,
  SIDEBAR_DRAWER_GUTTER,
  SIDEBAR_DRAWER_MAX_WIDTH,
  SIDEBAR_TITLE_BAR_HEIGHT,
  readRevealHintSeen,
  readCollapseButtonCenter,
  resolveHoldMs,
  resolveRevealBodyTop,
  resolveRevealCenterY,
  resolveRevealHandleTop,
  resolveTriggerZoneHeight,
  writeRevealHintSeen,
} from "../../src/components/AppSidebar/sidebar-reveal-geometry";
import { installMemoryLocalStorage } from "../support/memory-local-storage";

beforeEach(() => {
  installMemoryLocalStorage();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("把手几何", () => {
  it("视觉盒 32×60（2× 定稿档），中心 x 为 16.5", () => {
    expect(REVEAL_HANDLE_WIDTH).toBe(32);
    expect(REVEAL_HANDLE_HEIGHT).toBe(60);
    expect(REVEAL_HANDLE_INSET_X).toBe(0.5);
    expect(REVEAL_HANDLE_CENTER_X).toBe(16.5);
    // 右侧圆角随高度放大到 12px（1× 为 6px）
    expect(REVEAL_HANDLE_RADIUS).toBe(12);
  });

  it("箭头盒子 32×40，墨迹包围盒是 1× 的两倍（宽 13.81 / 高 32.976）", () => {
    expect(REVEAL_ICON_BOX_WIDTH).toBe(32);
    expect(REVEAL_ICON_BOX_HEIGHT).toBe(40);
    expect(REVEAL_ICON_INK_WIDTH).toBeCloseTo(13.81, 2);
    expect(REVEAL_ICON_INK_HEIGHT).toBeCloseTo(32.976, 2);
    expect(REVEAL_ICON_INK_CENTER_X).toBeCloseTo(14.915, 3);
    // 墨迹不是居中于盒子：中心比盒子中心（16）偏左 1.085，像素比对必须用它
    expect(REVEAL_ICON_BOX_WIDTH / 2 - REVEAL_ICON_INK_CENTER_X).toBeCloseTo(1.085, 3);
    // 墨迹在 40px 高的盒子里上下各留 3.5px
    expect((REVEAL_ICON_BOX_HEIGHT - REVEAL_ICON_INK_HEIGHT) / 2).toBeCloseTo(3.512, 2);
  });

  it("有标题栏时正文区从 44px 起算，无标题栏贴顶", () => {
    expect(SIDEBAR_TITLE_BAR_HEIGHT).toBe(44);
    expect(resolveRevealBodyTop(true)).toBe(44);
    expect(resolveRevealBodyTop(false)).toBe(0);
  });

  it("落点中心 y = 44 + (视口高 − 44) / 2（不是窗口中点）", () => {
    expect(resolveRevealCenterY(720, true)).toBe(382);
    expect(resolveRevealCenterY(520, true)).toBe(282);
    expect(resolveRevealCenterY(600, false)).toBe(300);
  });

  it("视觉盒左上角 = 中心 y 减半盒高（60 / 2 = 30）", () => {
    expect(resolveRevealHandleTop(720, true)).toBe(352);
    expect(resolveRevealHandleTop(520, true)).toBe(252);
    expect(resolveRevealHandleTop(600, false)).toBe(270);
  });

  it("命中区 32×96 以视觉盒为中心：上下各扩 18、不再向右外扩", () => {
    expect(REVEAL_TRIGGER_WIDTH).toBe(32);
    expect(REVEAL_HIT_WIDTH).toBe(REVEAL_HANDLE_WIDTH);
    expect(REVEAL_HIT_HEIGHT).toBe(96);
    expect(REVEAL_HIT_INSET_Y).toBe(18);
  });

  it("飞行起飞尺度 = 顶栏 chevron 的墨迹高度 / 2× 箭头墨迹高度", () => {
    // 14px 图标盒 × (13.5 / 24) 墨迹高 ≈ 7.875 → 7.875 / 32.976
    expect(FLIGHT_ICON_START_SCALE).toBeCloseTo(0.2388, 4);
    expect(FLIGHT_ICON_START_SCALE).toBeGreaterThan(0.2);
    expect(FLIGHT_ICON_START_SCALE).toBeLessThan(0.25);
  });

  it("触发区高度取 240 与正文区 50% 的较小值", () => {
    expect(resolveTriggerZoneHeight(676)).toBe(REVEAL_TRIGGER_MAX_HEIGHT);
    expect(resolveTriggerZoneHeight(1200)).toBe(REVEAL_TRIGGER_MAX_HEIGHT);
    // 760×520：正文区 476 → 50% = 238，小于 240
    expect(resolveTriggerZoneHeight(476)).toBe(238);
  });
});

describe("停留时长与首次提示", () => {
  it("首次 2400ms，之后 900ms", () => {
    expect(resolveHoldMs(false)).toBe(REVEAL_HOLD_FIRST_MS);
    expect(resolveHoldMs(true)).toBe(REVEAL_HOLD_MS);
    expect(REVEAL_HOLD_FIRST_MS).toBe(2400);
    expect(REVEAL_HOLD_MS).toBe(900);
  });

  it("提示只在本机出现一次：写盘后可读回", () => {
    expect(readRevealHintSeen()).toBe(false);
    writeRevealHintSeen();
    expect(window.localStorage.getItem(REVEAL_HINT_SEEN_STORAGE_KEY)).toBe("1");
    expect(readRevealHintSeen()).toBe(true);
  });

  it("存储不可用时按「已提示」处理，避免每次收起都亮 2.4 秒", () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage disabled");
      },
    });
    try {
      expect(readRevealHintSeen()).toBe(true);
      expect(() => writeRevealHintSeen()).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(window, "localStorage", descriptor);
      }
    }
  });
});

describe("收起按钮矩形（飞行起点）", () => {
  it("没有按钮时返回 null（调用方退化为停驻提示）", () => {
    expect(readCollapseButtonCenter()).toBeNull();
  });

  it("取按钮中心；零尺寸按钮视为不可用", () => {
    const button = document.createElement("button");
    button.setAttribute("data-sidebar-collapse-button", "");
    button.getBoundingClientRect = () =>
      ({ left: 284, top: 8, width: 28, height: 28, x: 284, y: 8 }) as DOMRect;
    document.body.append(button);
    expect(readCollapseButtonCenter()).toMatchObject({ x: 298, y: 22 });

    button.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    expect(readCollapseButtonCenter()).toBeNull();
  });

  it("优先取按钮内图标的中心（ghost 从图标墨迹起飞），并带走文本色", () => {
    const button = document.createElement("button");
    button.setAttribute("data-sidebar-collapse-button", "");
    // 28×28 命中槽内居中的 14×14 chevron，中心与槽中心重合
    button.getBoundingClientRect = () =>
      ({ left: 284, top: 8, width: 28, height: 28, x: 284, y: 8 }) as DOMRect;
    button.style.color = "rgb(1, 2, 3)";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.getBoundingClientRect = () =>
      ({ left: 291, top: 15, width: 14, height: 14, x: 291, y: 15 }) as DOMRect;
    button.append(icon);
    document.body.append(button);

    expect(readCollapseButtonCenter()).toMatchObject({ x: 298, y: 22, color: "rgb(1, 2, 3)" });
  });
});

describe("统一动效曲线与飞行时序（§4.3 / §5.2.1）", () => {
  it("三条曲线与 CSS 变量一一对应（结构性 / 小元素 / 图标旋转）", () => {
    // WAAPI 的 easing 不接受 var()，所以 JS 侧只能写字面量；这里同时钉住「三个值互不相同」，
    // 避免有人「顺手」把三条曲线统一成一条、把侧栏与图标的节拍搅在一起。
    expect(EASE_PANEL).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(EASE_OUT).toBe("cubic-bezier(0.22, 1, 0.36, 1)");
    expect(EASE_IN_OUT).toBe("cubic-bezier(0.45, 0, 0.2, 1)");
    expect(new Set([EASE_PANEL, EASE_OUT, EASE_IN_OUT]).size).toBe(3);
    // ghost 的 Y 轴单独一条：起步慢，与 X 合成弧线
    expect(EASE_FLIGHT_Y).toBe("cubic-bezier(0.5, 0, 0.2, 1)");
  });

  it("飞行 360ms、图标旋转窗口 60–280ms、交接兜底 400ms", () => {
    expect(FLIGHT_DURATION_MS).toBe(360);
    expect(FLIGHT_ICON_DELAY_MS).toBe(60);
    expect(FLIGHT_ICON_MS).toBe(220);
    // 旋转必须在落地前结束：60 + 220 = 280 < 360
    expect(FLIGHT_ICON_DELAY_MS + FLIGHT_ICON_MS).toBeLessThan(FLIGHT_DURATION_MS);
    // 兜底定时器必须晚于交接时刻（否则会抢在 animation.finished 之前硬切）
    expect(FLIGHT_HANDOFF_TIMEOUT_MS).toBeGreaterThan(FLIGHT_DURATION_MS);
  });

  it("窄窗抽屉分界 960px、扣边距 64px", () => {
    expect(SIDEBAR_DRAWER_MAX_WIDTH).toBe(960);
    expect(SIDEBAR_DRAWER_GUTTER).toBe(64);
  });
});
