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
  REVEAL_HANDLE_CENTER_X,
  REVEAL_HANDLE_HEIGHT,
  REVEAL_HANDLE_WIDTH,
  REVEAL_HINT_SEEN_STORAGE_KEY,
  REVEAL_HOLD_FIRST_MS,
  REVEAL_HOLD_MS,
  REVEAL_TRIGGER_MAX_HEIGHT,
  SIDEBAR_TITLE_BAR_HEIGHT,
  readRevealHintSeen,
  readCollapseButtonCenter,
  resolveHoldMs,
  resolveRevealBodyTop,
  resolveRevealCenterY,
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
  it("视觉 16×64，中心 x 为 8（贴窗口左缘内缩 0）", () => {
    expect(REVEAL_HANDLE_WIDTH).toBe(16);
    expect(REVEAL_HANDLE_HEIGHT).toBe(64);
    expect(REVEAL_HANDLE_CENTER_X).toBe(8);
    // 高宽比 4:1，纵向把手
    expect(REVEAL_HANDLE_HEIGHT / REVEAL_HANDLE_WIDTH).toBe(4);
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
    expect(readCollapseButtonCenter()).toEqual({ x: 298, y: 22 });

    button.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    expect(readCollapseButtonCenter()).toBeNull();
  });
});
