/**
 * @file typewriter-user-scroll.test.ts
 * @description 打字机模式「用户滚动优先」（AC-S6-a / A1）的更新决策回归锁。
 *
 * 真实缺陷背景：滚轮滚动落定后，由滚动引发的一次 `geometryChanged`（AI 气泡栏插件的
 * 每-scroll `view.requestMeasure()`）会把视口动画回光标中心 —— 用户滚走又被拉回。
 * 修复把决策收敛到纯函数 `decideTypewriterUpdate`，这里逐条锁住它的优先级：
 * 只有「光标移动 / 输入」才能解除用户滚动的抑制。
 */
import { describe, expect, it } from "vitest";
import { decideTypewriterUpdate } from "../../src/wysiwyg/input/typewriter-mode.ts";

/** 构造一次「模式已开启、无光标/文档变动」的更新。 */
function update(overrides: Partial<Parameters<typeof decideTypewriterUpdate>[0]> = {}) {
  return decideTypewriterUpdate({
    enabled: true,
    wasEnabled: true,
    selectionSet: false,
    docChanged: false,
    geometryChanged: false,
    userScrolled: false,
    ...overrides,
  });
}

describe("U-TW-A1 打字机模式：用户滚动优先，不自动归位", () => {
  it("模式未开启时不排程，也不改动抑制标记", () => {
    expect(update({ enabled: false, geometryChanged: true, userScrolled: true })).toEqual({
      schedule: false,
      immediate: false,
      clearUserScrolled: false,
    });
  });

  it("刚从关到开时补一次居中，并清除抑制标记", () => {
    expect(update({ wasEnabled: false, userScrolled: true })).toEqual({
      schedule: true,
      immediate: false,
      clearUserScrolled: true,
    });
  });

  it("移动光标后重新居中（短缓动）并清除抑制标记", () => {
    expect(update({ selectionSet: true, userScrolled: true })).toEqual({
      schedule: true,
      immediate: false,
      clearUserScrolled: true,
    });
  });

  it("输入时即时居中（禁缓动）并清除抑制标记", () => {
    expect(update({ docChanged: true, userScrolled: true })).toEqual({
      schedule: true,
      immediate: true,
      clearUserScrolled: true,
    });
  });

  it("用户没有滚动时，几何变化仍会重校正（异步渲染改高）", () => {
    expect(update({ geometryChanged: true })).toEqual({
      schedule: true,
      immediate: false,
      clearUserScrolled: false,
    });
  });

  it("用户滚动过之后，单纯的几何变化不得把视口拉回光标中心（A1 回归锁）", () => {
    expect(update({ geometryChanged: true, userScrolled: true })).toEqual({
      schedule: false,
      immediate: false,
      clearUserScrolled: false,
    });
  });

  it("与滚动/光标/几何都无关的更新不排程", () => {
    expect(update()).toEqual({ schedule: false, immediate: false, clearUserScrolled: false });
  });
});
