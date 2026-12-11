// @vitest-environment jsdom
/**
 * @file sidebar-reveal-geometry.test.ts
 * @description 折叠态把手 / 收起提示的几何与时序契约（数值唯一事实来源）。
 *
 * 这些常量同时被把手布局、收起提示的停留窗口、e2e 几何断言消费；任何一处漂移都会
 * 在原生验收里变成 1–2px 跳变，所以用纯函数测试把它们钉死。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EASE_OUT,
  EASE_PANEL,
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
  REVEAL_TRIGGER_MAX_HEIGHT,
  REVEAL_TRIGGER_WIDTH,
  SIDEBAR_DRAWER_GUTTER,
  SIDEBAR_DRAWER_MAX_WIDTH,
  prefersReducedMotion,
  readRevealHintSeen,
  resolveHoldMs,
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
  it("视觉盒 32×60（2× 定稿档），距窗口左缘 0.5", () => {
    expect(REVEAL_HANDLE_WIDTH).toBe(32);
    expect(REVEAL_HANDLE_HEIGHT).toBe(60);
    expect(REVEAL_HANDLE_INSET_X).toBe(0.5);
    // 右侧圆角随高度放大到 12px（1× 为 6px）
    expect(REVEAL_HANDLE_RADIUS).toBe(12);
  });

  it("命中区 32×96 以视觉盒为中心：上下各扩 18、不再向右外扩", () => {
    expect(REVEAL_TRIGGER_WIDTH).toBe(32);
    expect(REVEAL_HIT_WIDTH).toBe(REVEAL_HANDLE_WIDTH);
    expect(REVEAL_HIT_HEIGHT).toBe(96);
    expect(REVEAL_HIT_INSET_Y).toBe(18);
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

describe("统一动效曲线与响应式分界（§4.3 / §9）", () => {
  it("曲线与 CSS 变量一一对应（结构性 / 小元素），两条互不相同", () => {
    // WAAPI 的 easing 不接受 var()，所以 JS 侧只能写字面量；这里同时钉住「值互不相同」，
    // 避免有人「顺手」把两条曲线统一成一条、把侧栏与把手淡入的节拍搅在一起。
    expect(EASE_PANEL).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(EASE_OUT).toBe("cubic-bezier(0.22, 1, 0.36, 1)");
    expect(new Set([EASE_PANEL, EASE_OUT]).size).toBe(2);
  });

  it("reduced-motion 判定：matchMedia 不可用时保守按「不减弱」处理", () => {
    expect(prefersReducedMotion()).toBe(false);
  });

  it("窄窗抽屉分界 960px、扣边距 64px", () => {
    expect(SIDEBAR_DRAWER_MAX_WIDTH).toBe(960);
    expect(SIDEBAR_DRAWER_GUTTER).toBe(64);
  });
});
