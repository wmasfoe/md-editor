/**
 * @file beam-instant-halo.ts
 * @description 真实激活登记后、WebGL 首帧就绪前的轻量 CSS 光环即时反馈。
 *
 * 只做纯样式计算，不创建 canvas / Image / data URL；颜色消费既有 `--theme-*` 令牌。
 */

import type { CSSProperties } from "react";
import {
  BEAM_MAX_OFF_RECT_DISTANCE_PX,
  clampOffRectOrigin,
  type AiActivationBeamIntensity,
} from "./beam-geometry";

/** 全量光晕初始直径（CSS px）。 */
export const INSTANT_HALO_FULL_SIZE_PX = 248;
/** 卡片轻量呼应初始直径（CSS px）。 */
export const INSTANT_HALO_SUBTLE_SIZE_PX = 156;
/** 反馈光环扩张缓动时长（ms，与主波起手阶段一致）。 */
export const INSTANT_HALO_GROW_MS = 320;

export interface InstantHaloLayout {
  readonly left: number;
  readonly top: number;
  readonly size: number;
}

export interface InstantHaloStyleOptions {
  readonly layout: InstantHaloLayout;
  readonly theme: "light" | "dark";
  readonly intensity: AiActivationBeamIntensity;
  readonly reducedTransparency: boolean;
  readonly scale: number;
  readonly opacity: number;
}

/** 使用与 WebGL 主波相同的窗外圆心钳制，保证 CSS 光环与光束位置一致。 */
export function computeInstantHaloLayout(options: {
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly intensity: AiActivationBeamIntensity;
}): InstantHaloLayout {
  const clamped = clampOffRectOrigin(
    options.originX,
    options.originY,
    options.width,
    options.height,
    BEAM_MAX_OFF_RECT_DISTANCE_PX,
  );
  return {
    left: clamped.x,
    top: clamped.y,
    size: options.intensity === "subtle" ? INSTANT_HALO_SUBTLE_SIZE_PX : INSTANT_HALO_FULL_SIZE_PX,
  };
}

/** 构建即时反馈光环样式；仅 transform / opacity 逐帧变化，不写布局属性动画。 */
export function buildInstantHaloStyle(options: InstantHaloStyleOptions): CSSProperties {
  const { layout, theme, intensity, reducedTransparency, scale, opacity } = options;
  const glow = "color-mix(in srgb, var(--theme-primary) 32%, transparent)";
  const innerHighlight = theme === "dark" ? "var(--theme-title)" : "var(--theme-surface)";
  const ringStart = intensity === "subtle" ? 49 : 48;
  const ringWidth = intensity === "subtle" ? 1.5 : 2.5;
  const opacityFactor = (theme === "dark" ? 0.9 : 0.96) * (reducedTransparency ? 0.62 : 1);
  return {
    position: "absolute",
    left: `${layout.left}px`,
    top: `${layout.top}px`,
    width: `${layout.size}px`,
    height: `${layout.size}px`,
    borderRadius: "50%",
    pointerEvents: "none",
    transform: `translate(-50%, -50%) scale(${scale})`,
    transformOrigin: "center",
    opacity: Math.max(0, Math.min(1, opacity * opacityFactor)),
    background: `radial-gradient(circle, transparent 0 ${ringStart}%, ${innerHighlight} ${ringStart + 2}%, var(--theme-primary) ${ringStart + 5}%, ${glow} ${ringStart + 8}%, transparent ${ringStart + 16}%)`,
    boxShadow: `0 0 0 ${ringWidth}px var(--theme-primary), 0 0 28px 8px ${glow}, inset 0 0 20px var(--theme-primary-soft)`,
    willChange: "transform, opacity",
  };
}
