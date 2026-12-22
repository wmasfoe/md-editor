/**
 * @file beam-geometry.ts
 * @description AI 引擎开启光束的跨窗口物理坐标换算、窗外圆心钳制、传播延迟与事件去重纯函数。
 *
 * 共享物理桌面坐标系：所有窗口统一使用屏幕物理像素描述内区原点，再换算到目标窗口 CSS 像素，
 * 避免混合 DPI（1x ↔ 2x）下两窗各自除以自身缩放导致的圆心偏移。
 */

/** 光束强度：full 为 0→1 全关点亮首个引擎；subtle 为 1→2 仅新卡片轻量呼应。 */
export type AiActivationBeamIntensity = "full" | "subtle";

/** GPU 单 Pass 折射底图快照（默认来自 WKWebView.takeSnapshot 的预乘 RGBA8 像素）。 */
export interface AiActivationBeamBackdrop {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly premultiplied?: boolean;
}

/** 一次光束触发描述；`id` 变化即视为新的触发并替换旧实例（不含任何大像素缓冲）。 */
export interface AiActivationBeamTrigger {
  /** 每次触发唯一 ID。 */
  readonly id: string;
  /** 相对宿主容器左上角的 CSS 像素 X（允许负值或超界）。 */
  readonly originX: number;
  /** 相对宿主容器左上角的 CSS 像素 Y（允许负值或超界）。 */
  readonly originY: number;
  /** full 为 0→1 强玻璃环；subtle 为 1→2 卡片内轻量呼应。 */
  readonly intensity: AiActivationBeamIntensity;
  /** 延迟开始毫秒数（跨窗传播延迟）。 */
  readonly delayMs?: number;
  /** 跨窗事件从发射到主窗口收到的耗时（ms），用于 DEV 遥测。 */
  readonly receiveLagMs?: number;
  /** 指向模块私有底图 store 的轻量字符串 token（避免大 Uint8Array 进 React props）。 */
  readonly backdropToken?: string | null;
}

/** 校验底图快照尺寸与 RGBA8 字节长度是否精确匹配。 */
export function isValidBeamBackdrop(
  backdrop: AiActivationBeamBackdrop | null | undefined,
): backdrop is AiActivationBeamBackdrop {
  if (!backdrop) return false;
  const { width, height, pixels } = backdrop;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return false;
  }
  if (!(pixels instanceof Uint8Array)) return false;
  const expectedBytes = width * height * 4;
  return Number.isSafeInteger(expectedBytes) && pixels.byteLength === expectedBytes;
}

/** 跨窗口广播的 AI 启动光束事件负载（物理坐标 + 源窗口内点击 CSS 坐标）。 */
export interface AiActivationBeamEventPayload {
  readonly eventId: string;
  readonly emittedAt: number;
  readonly intensity: AiActivationBeamIntensity;
  readonly sourceInnerPhysX: number;
  readonly sourceInnerPhysY: number;
  readonly sourceScale: number;
  readonly sourceCssX: number;
  readonly sourceCssY: number;
}

/** `projectCrossWindowOrigin` 的输入。 */
export interface CrossWindowOriginInput {
  readonly sourceInnerPhysX: number;
  readonly sourceInnerPhysY: number;
  readonly sourceScale: number;
  readonly sourceCssX: number;
  readonly sourceCssY: number;
  readonly targetInnerPhysX: number;
  readonly targetInnerPhysY: number;
  readonly targetScale: number;
}

/** 目标窗口内的 CSS 像素圆心。 */
export interface CrossWindowOriginPoint {
  readonly x: number;
  readonly y: number;
}

/** 窗外圆心钳制结果。`externalDist` 为圆心到矩形外部的真实物理距离（窗内为 0）。 */
export interface ClampedBeamOrigin {
  readonly x: number;
  readonly y: number;
  readonly externalDist: number;
}

/** 跨窗口传输延迟选项。 */
export interface CrossWindowDelayOptions {
  /** 屏幕物理波速（px/s），默认 1600。 */
  readonly waveSpeedPxPerSec?: number;
  /** 圆点基础延迟（ms），默认 55（与定稿原型一致）。 */
  readonly baseDelayMs?: number;
  /** 延迟下限（ms），默认 45。 */
  readonly minDelayMs?: number;
  /** 延迟上限（ms），默认 165。 */
  readonly maxDelayMs?: number;
  /** 事件发出时间（与 nowMs 同钟）；仅当同时提供 nowMs 时扣除传输已耗时。 */
  readonly emittedAt?: number;
  /** 当前时间（与 emittedAt 同钟）。 */
  readonly nowMs?: number;
}

/** 跨窗口事件去重器。 */
export interface BeamEventDeduper {
  /**
   * 判断事件是否应被接受。
   * - 同 eventId 在 TTL 内去重；
   * - `nowMs - emittedAt > ttlMs` 的过期事件直接丢弃；
   * - 每次调用清理过期条目，避免长时间运行内存增长。
   */
  shouldAccept(eventId: string, emittedAt: number, nowMs?: number): boolean;
}

/** 默认屏幕物理波速：1600 px/s。 */
export const BEAM_WAVE_SPEED_PX_PER_SEC = 1600;
/** 默认基础延迟：与 v7 原型 `+ 55` 对齐。 */
export const BEAM_BASE_DELAY_MS = 55;
/** 默认最小跨窗延迟。 */
export const BEAM_MIN_DELAY_MS = 45;
/** 默认最大跨窗延迟。 */
export const BEAM_MAX_DELAY_MS = 165;
/** 默认跨窗事件去重 TTL。 */
export const BEAM_EVENT_TTL_MS = 2000;
/** 主窗外圆心允许钳制的最大距离（px），保留真实入射方向。 */
export const BEAM_MAX_OFF_RECT_DISTANCE_PX = 200;

/**
 * 将源窗口内点击的 CSS 坐标投影为目标窗口内的 CSS 坐标。
 *
 * 公式严格在共享物理桌面坐标系下换算：
 * `phys = sourceInnerPhys + sourceCss * sourceScale`
 * `targetCss = (phys - targetInnerPhys) / targetScale`
 *
 * @returns 任何输入非有限数或缩放非正时返回 `null`。
 */
export function projectCrossWindowOrigin(
  input: CrossWindowOriginInput,
): CrossWindowOriginPoint | null {
  const {
    sourceInnerPhysX,
    sourceInnerPhysY,
    sourceScale,
    sourceCssX,
    sourceCssY,
    targetInnerPhysX,
    targetInnerPhysY,
    targetScale,
  } = input;
  const numericValues = [
    sourceInnerPhysX,
    sourceInnerPhysY,
    sourceScale,
    sourceCssX,
    sourceCssY,
    targetInnerPhysX,
    targetInnerPhysY,
    targetScale,
  ];
  if (numericValues.some((value) => !Number.isFinite(value))) return null;
  if (sourceScale <= 0 || targetScale <= 0) return null;

  const physX = sourceInnerPhysX + sourceCssX * sourceScale;
  const physY = sourceInnerPhysY + sourceCssY * sourceScale;
  const x = (physX - targetInnerPhysX) / targetScale;
  const y = (physY - targetInnerPhysY) / targetScale;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * 将窗外圆心沿入射方向钳制到距矩形不超过 `maxDist` 的位置。
 *
 * 矩形为 `[0, width] × [0, height]`；窗内或距离不超过 `maxDist` 时保持原坐标，
 * 否则沿 `(ox - cx, oy - cy)` 的单位方向回拉至 `maxDist`，保证主窗口仍能看到真实入射方向。
 */
export function clampOffRectOrigin(
  ox: number,
  oy: number,
  width: number,
  height: number,
  maxDist: number = BEAM_MAX_OFF_RECT_DISTANCE_PX,
): ClampedBeamOrigin {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const limit = Number.isFinite(maxDist) ? Math.max(0, maxDist) : 0;
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
    return { x: 0, y: 0, externalDist: 0 };
  }

  const cx = Math.max(0, Math.min(w, ox));
  const cy = Math.max(0, Math.min(h, oy));
  const dx = ox - cx;
  const dy = oy - cy;
  const dist = Math.hypot(dx, dy);
  if (dist <= limit) {
    return { x: ox, y: oy, externalDist: dist };
  }
  const scale = limit / dist;
  return {
    x: cx + dx * scale,
    y: cy + dy * scale,
    externalDist: limit,
  };
}

/**
 * 按屏幕物理波速计算跨窗光束延迟（ms），并钳制在 `[45, 165]ms`。
 *
 * 若提供 `emittedAt` 与 `nowMs`，会扣除 `Math.max(0, nowMs - emittedAt)` 的已传输耗时，
 * 且结果不会小于 0。非法数值按安全默认值处理。
 */
export function computeCrossWindowDelayMs(
  externalDist: number,
  options: CrossWindowDelayOptions = {},
): number {
  const speed =
    options.waveSpeedPxPerSec !== undefined &&
    Number.isFinite(options.waveSpeedPxPerSec) &&
    options.waveSpeedPxPerSec > 0
      ? options.waveSpeedPxPerSec
      : BEAM_WAVE_SPEED_PX_PER_SEC;
  const baseDelay =
    options.baseDelayMs !== undefined && Number.isFinite(options.baseDelayMs)
      ? options.baseDelayMs
      : BEAM_BASE_DELAY_MS;
  const minDelay =
    options.minDelayMs !== undefined && Number.isFinite(options.minDelayMs)
      ? Math.max(0, options.minDelayMs)
      : BEAM_MIN_DELAY_MS;
  const maxDelay =
    options.maxDelayMs !== undefined && Number.isFinite(options.maxDelayMs)
      ? Math.max(minDelay, options.maxDelayMs)
      : Math.max(minDelay, BEAM_MAX_DELAY_MS);
  const distance = Number.isFinite(externalDist) ? Math.max(0, externalDist) : 0;

  const rawDelay = (distance / speed) * 1000 + baseDelay;
  const clampedDelay = Math.min(maxDelay, Math.max(minDelay, rawDelay));

  let delay = clampedDelay;
  if (
    options.emittedAt !== undefined &&
    options.nowMs !== undefined &&
    Number.isFinite(options.emittedAt) &&
    Number.isFinite(options.nowMs)
  ) {
    delay -= Math.max(0, options.nowMs - options.emittedAt);
  }
  return Math.max(0, delay);
}

/**
 * 创建跨窗口事件去重器（同 ID 去重 + TTL 过期丢弃 + 自动清理旧条目）。
 */
export function createBeamEventDeduper(ttlMs: number = BEAM_EVENT_TTL_MS): BeamEventDeduper {
  const ttl = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : BEAM_EVENT_TTL_MS;
  const seenAtById = new Map<string, number>();

  return {
    shouldAccept(eventId: string, emittedAt: number, nowMs: number = Date.now()): boolean {
      if (typeof eventId !== "string" || eventId.length === 0) return false;
      if (!Number.isFinite(emittedAt) || !Number.isFinite(nowMs)) return false;

      // 清理超过 TTL 的历史条目，防止长期运行的内存泄漏。
      for (const [id, seenAt] of seenAtById) {
        if (nowMs - seenAt > ttl) seenAtById.delete(id);
      }
      // 事件本身已过期（跨窗传输过慢或陈旧广播）直接丢弃。
      if (nowMs - emittedAt > ttl) return false;
      if (seenAtById.has(eventId)) return false;

      seenAtById.set(eventId, nowMs);
      return true;
    },
  };
}
