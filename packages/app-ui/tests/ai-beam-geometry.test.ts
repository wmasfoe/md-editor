/**
 * @file ai-beam-geometry.test.ts
 * @description 跨窗口物理坐标、窗外圆心钳制、传播延迟与事件去重纯函数单测。
 */
import { describe, expect, it } from "vitest";
import {
  BEAM_MAX_OFF_RECT_DISTANCE_PX,
  clampOffRectOrigin,
  computeCrossWindowDelayMs,
  createBeamEventDeduper,
  projectCrossWindowOrigin,
  type AiActivationBeamEventPayload,
  type CrossWindowOriginInput,
} from "../src/components/ai-beam/beam-geometry";

describe("projectCrossWindowOrigin", () => {
  it("同 DPI 1x 下按窗口内区原点换算 CSS 坐标", () => {
    const result = projectCrossWindowOrigin({
      sourceInnerPhysX: 100,
      sourceInnerPhysY: 50,
      sourceScale: 1,
      sourceCssX: 40,
      sourceCssY: 30,
      targetInnerPhysX: 20,
      targetInnerPhysY: 10,
      targetScale: 1,
    });
    expect(result).toEqual({ x: 120, y: 70 });
  });

  it("混合 DPI（1x 源 → 2x 目标）严格在共享物理坐标系换算", () => {
    const result = projectCrossWindowOrigin({
      sourceInnerPhysX: 0,
      sourceInnerPhysY: 0,
      sourceScale: 1,
      sourceCssX: 100,
      sourceCssY: 80,
      targetInnerPhysX: 0,
      targetInnerPhysY: 0,
      targetScale: 2,
    });
    expect(result).toEqual({ x: 50, y: 40 });
  });

  it("混合 DPI（2x 源 → 1x 目标）保留目标窗口物理内区偏移", () => {
    const result = projectCrossWindowOrigin({
      sourceInnerPhysX: 200,
      sourceInnerPhysY: 100,
      sourceScale: 2,
      sourceCssX: 40,
      sourceCssY: 30,
      targetInnerPhysX: 50,
      targetInnerPhysY: 20,
      targetScale: 1,
    });
    expect(result).toEqual({ x: 230, y: 140 });
  });

  it("负坐标副屏（位于主屏左侧/上方）保持精确换算", () => {
    const result = projectCrossWindowOrigin({
      sourceInnerPhysX: -1400,
      sourceInnerPhysY: -320,
      sourceScale: 2,
      sourceCssX: 35,
      sourceCssY: 15,
      targetInnerPhysX: -2400,
      targetInnerPhysY: -100,
      targetScale: 1,
    });
    // phys = (-1400 + 70, -320 + 30) = (-1330, -290)
    // target = ((-1330 + 2400) / 1, (-290 + 100) / 1) = (1070, -190)
    expect(result).toEqual({ x: 1070, y: -190 });
  });

  it("NaN / Infinity / 非正缩放输入返回 null", () => {
    const base: CrossWindowOriginInput = {
      sourceInnerPhysX: 0,
      sourceInnerPhysY: 0,
      sourceScale: 1,
      sourceCssX: 10,
      sourceCssY: 10,
      targetInnerPhysX: 0,
      targetInnerPhysY: 0,
      targetScale: 1,
    };
    expect(projectCrossWindowOrigin({ ...base, sourceInnerPhysX: Number.NaN })).toBeNull();
    expect(projectCrossWindowOrigin({ ...base, sourceCssX: Number.POSITIVE_INFINITY })).toBeNull();
    expect(projectCrossWindowOrigin({ ...base, targetInnerPhysY: Number.NaN })).toBeNull();
    expect(projectCrossWindowOrigin({ ...base, sourceScale: 0 })).toBeNull();
    expect(projectCrossWindowOrigin({ ...base, targetScale: -1 })).toBeNull();
  });

  it("事件负载类型可承载跨窗广播所需全部物理字段", () => {
    const payload: AiActivationBeamEventPayload = {
      eventId: "evt-1",
      emittedAt: 1000,
      intensity: "full",
      sourceInnerPhysX: 10,
      sourceInnerPhysY: 20,
      sourceScale: 2,
      sourceCssX: 30,
      sourceCssY: 40,
    };
    expect(payload.intensity).toBe("full");
  });
});

describe("clampOffRectOrigin", () => {
  it("圆心在窗内时不钳制且 externalDist 为 0", () => {
    expect(clampOffRectOrigin(50, 40, 200, 120)).toEqual({
      x: 50,
      y: 40,
      externalDist: 0,
    });
  });

  it("窗外但距离不超过 maxDist 时保留原坐标与真实距离", () => {
    const result = clampOffRectOrigin(-100, 50, 200, 120);
    expect(result).toEqual({ x: -100, y: 50, externalDist: 100 });
  });

  it("窗外超距沿真实方向精确钳制至 200px", () => {
    const result = clampOffRectOrigin(-300, 50, 200, 120);
    expect(result.x).toBe(-200);
    expect(result.y).toBe(50);
    expect(result.externalDist).toBe(200);
    expect(result.externalDist).toBe(BEAM_MAX_OFF_RECT_DISTANCE_PX);
  });

  it("斜向窗外超距保持入射方向并精确钳制在 200px", () => {
    const width = 200;
    const height = 120;
    const result = clampOffRectOrigin(-300, 400, width, height);
    expect(result.externalDist).toBe(200);

    const nearestX = 0;
    const nearestY = height;
    const offsetX = result.x - nearestX;
    const offsetY = result.y - nearestY;
    expect(Math.hypot(offsetX, offsetY)).toBeCloseTo(200, 6);

    // 方向保持不变：与原始偏移 (-300, 280) 共线且同向。
    const originalLength = Math.hypot(-300, 400 - height);
    expect(offsetX / 200).toBeCloseTo(-300 / originalLength, 6);
    expect(offsetY / 200).toBeCloseTo((400 - height) / originalLength, 6);
    expect(result.x).toBeLessThan(0);
    expect(result.y).toBeGreaterThan(height);
  });

  it("支持自定义 maxDist（含 0 时回拉至最近点）", () => {
    const result = clampOffRectOrigin(250, 300, 200, 120, 50);
    expect(result.externalDist).toBe(50);
    const offset = Math.hypot(result.x - 200, result.y - 120);
    expect(offset).toBeCloseTo(50, 6);

    expect(clampOffRectOrigin(-50, -50, 200, 120, 0)).toEqual({
      x: 0,
      y: 0,
      externalDist: 0,
    });
  });
});

describe("computeCrossWindowDelayMs", () => {
  it("基础延迟与波速换算：0px→55ms，32px→75ms，钳制上限 165ms", () => {
    expect(computeCrossWindowDelayMs(0)).toBe(55);
    expect(computeCrossWindowDelayMs(32)).toBeCloseTo(75, 6);
    expect(computeCrossWindowDelayMs(1600)).toBe(165);
    expect(computeCrossWindowDelayMs(100000)).toBe(165);
  });

  it("支持自定义波速 / 基础延迟并钳制在 [45, 165]ms", () => {
    expect(computeCrossWindowDelayMs(0, { baseDelayMs: 0 })).toBe(45);
    expect(computeCrossWindowDelayMs(800, { waveSpeedPxPerSec: 800 })).toBe(165);
    expect(computeCrossWindowDelayMs(16, { waveSpeedPxPerSec: 1600 })).toBeCloseTo(65, 6);
  });

  it("扣除跨窗传输已耗时且结果不小于 0", () => {
    expect(computeCrossWindowDelayMs(32, { emittedAt: 1000, nowMs: 1020 })).toBeCloseTo(55, 6);
    expect(computeCrossWindowDelayMs(32, { emittedAt: 1000, nowMs: 2000 })).toBe(0);
    // 时间戳倒退时传输耗时为 0，不增加延迟。
    expect(computeCrossWindowDelayMs(32, { emittedAt: 1000, nowMs: 900 })).toBeCloseTo(75, 6);
  });
});

describe("createBeamEventDeduper", () => {
  it("同 ID 去重，不同 ID 均接受", () => {
    const deduper = createBeamEventDeduper(2000);
    expect(deduper.shouldAccept("evt-a", 1000, 1100)).toBe(true);
    expect(deduper.shouldAccept("evt-a", 1000, 1200)).toBe(false);
    expect(deduper.shouldAccept("evt-b", 1200, 1300)).toBe(true);
  });

  it("超过 TTL 的过期事件直接丢弃，不污染去重表", () => {
    const deduper = createBeamEventDeduper(2000);
    expect(deduper.shouldAccept("evt-stale", 0, 2500)).toBe(false);
    expect(deduper.shouldAccept("evt-ok", 1000, 1200)).toBe(true);
    // 同 ID 在 TTL 内仍去重。
    expect(deduper.shouldAccept("evt-ok", 1000, 1500)).toBe(false);
    // 超过 TTL 后自动清理旧条目，同一 ID 的新事件可再次接受。
    expect(deduper.shouldAccept("evt-ok", 3100, 3201)).toBe(true);
  });

  it("空 ID / 非有限时间戳返回 false", () => {
    const deduper = createBeamEventDeduper();
    expect(deduper.shouldAccept("", 1000, 1000)).toBe(false);
    expect(deduper.shouldAccept("evt", Number.NaN, 1000)).toBe(false);
    expect(deduper.shouldAccept("evt", 1000, Number.POSITIVE_INFINITY)).toBe(false);
  });
});
