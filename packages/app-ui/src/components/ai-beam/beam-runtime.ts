/**
 * @file beam-runtime.ts
 * @description AI 开启光束的 DOM 运行期工具：帧调度、媒体查询偏好、降级 2D Canvas 绘制与 SVG 属性写入。
 */

import { useEffect, useState } from "react";
import type { AiActivationBeamIntensity } from "./beam-geometry";

const MAX_DEVICE_PIXEL_RATIO = 2;
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

/** 当前 DOM 帧调度句柄（优先 rAF，缺失时退回 setTimeout）。 */
export interface FrameHandle {
  readonly kind: "raf" | "timeout";
  readonly id: number;
}

/** 读取当前时间（ms）；优先 performance.now。 */
export function currentTimeMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

/** 将数值限制到 [0, 1]。 */
export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** 与着色器一致的 easeOutQuart。 */
export function easeOutQuart(t: number): number {
  const f = 1 - clamp01(t);
  return 1 - f * f * f * f;
}

/** 与着色器一致的 smoothstep。 */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const k = clamp01((value - edge0) / (edge1 - edge0));
  return k * k * (3 - 2 * k);
}

/** 读取设备像素比（上限 2 与原型一致）。 */
export function readDevicePixelRatio(): number {
  if (typeof window === "undefined") return 1;
  const raw = Number(window.devicePixelRatio);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(raw, MAX_DEVICE_PIXEL_RATIO);
}

/** 查询媒体查询偏好（无 window 环境安全返回 false）。 */
export function queryMediaPreference(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return Boolean(window.matchMedia(query).matches);
  } catch {
    return false;
  }
}

/** 订阅媒体查询偏好（兼容现代 addEventListener 与旧版 addListener）。 */
export function useMediaPreference(query: string): boolean {
  const [matches, setMatches] = useState(() => queryMediaPreference(query));

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    let media: MediaQueryList;
    try {
      media = window.matchMedia(query);
    } catch {
      return;
    }
    setMatches(Boolean(media.matches));
    const handleChange = (event: MediaQueryListEvent) => setMatches(Boolean(event.matches));
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", handleChange);
      return () => media.removeEventListener("change", handleChange);
    }
    if (typeof media.addListener === "function") {
      media.addListener(handleChange);
      return () => media.removeListener(handleChange);
    }
    return;
  }, [query]);

  return matches;
}

/** 调度下一帧；返回可取消句柄。 */
export function scheduleFrame(callback: (time: number) => void): FrameHandle {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame((time) => callback(time));
    return { kind: "raf", id };
  }
  const id = window.setTimeout(() => callback(currentTimeMs()), 16);
  return { kind: "timeout", id };
}

/** 取消已调度的帧。 */
export function cancelScheduledFrame(handle: FrameHandle | null): void {
  if (!handle) return;
  if (handle.kind === "raf") {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle.id);
    return;
  }
  if (typeof window !== "undefined") window.clearTimeout(handle.id);
}

/** 安全设置 SVG 元素属性（元素尚未挂载时忽略）。 */
export function setSvgAttribute(element: Element | null, name: string, value: string): void {
  if (element) element.setAttribute(name, value);
}

/** 同时写入 SVG2 `href` 与旧版 `xlink:href`，兼容 WKWebView / 旧引擎的 feImage。 */
export function setSvgHref(element: Element | null, href: string): void {
  if (!element) return;
  if (element.getAttribute("href") !== href) element.setAttribute("href", href);
  if (element.getAttributeNS(XLINK_NAMESPACE, "href") !== href) {
    element.setAttributeNS(XLINK_NAMESPACE, "xlink:href", href);
  }
}

/** 测量 canvas 的 CSS 像素尺寸（jsdom / 隐藏元素最小回退到 1px）。 */
export function measureCanvasSize(canvas: HTMLCanvasElement): {
  width: number;
  height: number;
} {
  let rect: DOMRect | undefined;
  try {
    rect = canvas.getBoundingClientRect();
  } catch {
    rect = undefined;
  }
  const width = Math.max(1, rect?.width || canvas.clientWidth || canvas.offsetWidth || 0);
  const height = Math.max(1, rect?.height || canvas.clientHeight || canvas.offsetHeight || 0);
  return { width, height };
}

const twoDContextByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D | null>();

/** 读取并缓存 2D 上下文，避免无 canvas 环境每帧重复尝试。 */
function getCached2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  if (twoDContextByCanvas.has(canvas)) return twoDContextByCanvas.get(canvas) ?? null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  twoDContextByCanvas.set(canvas, ctx);
  return ctx;
}

/** 读取主题主色（优先 CSS 变量，回退到 DESIGN.md 墨点朱砂令牌值）。 */
function readThemePrimaryColor(canvas: HTMLCanvasElement, isDark: boolean): string {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      const value = window.getComputedStyle(canvas).getPropertyValue("--theme-primary").trim();
      if (value) return value;
    } catch {
      // 忽略计算样式异常，走令牌回退值。
    }
  }
  return isDark ? "#d4657a" : "#9b2c3e";
}

/** 绘制圆角矩形路径（不依赖较新的 ctx.roundRect）。 */
function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** WebGL 不可用时的轻量 2D Canvas 边框淡入淡出降级绘制。 */
export function drawFallbackBorder(
  canvas: HTMLCanvasElement,
  options: {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
    readonly cornerRadius: number;
    readonly intensity: AiActivationBeamIntensity;
    readonly isDark: boolean;
    readonly progress: number;
    readonly cancelFade: number;
  },
): void {
  const ctx = getCached2dContext(canvas);
  if (!ctx) return;

  const pixelWidth = Math.max(1, Math.round(options.width * options.dpr));
  const pixelHeight = Math.max(1, Math.round(options.height * options.dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);

  const fadeIn = smoothstep(0, 0.12, options.progress);
  const fadeOut = 1 - smoothstep(0.55, 1, options.progress);
  const alpha = fadeIn * fadeOut * options.cancelFade * (options.isDark ? 0.85 : 0.72);
  if (alpha <= 0.002) return;

  ctx.save();
  ctx.scale(options.dpr, options.dpr);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = readThemePrimaryColor(canvas, options.isDark);
  ctx.lineWidth = options.intensity === "subtle" ? 1 : 1.5;
  const inset = ctx.lineWidth / 2;
  traceRoundedRect(
    ctx,
    inset,
    inset,
    Math.max(0, options.width - inset * 2),
    Math.max(0, options.height - inset * 2),
    options.cornerRadius,
  );
  ctx.stroke();
  ctx.restore();
}

/**
 * 清空 2D 降级画布内容，但**不重置 width/height**。
 *
 * 常驻 overlay 需要保留已初始化的 canvas 尺寸与 WebGL 上下文；WebGL 渲染器的清理由
 * `GlassBeamRenderer.clear()` 负责，这里只清理曾创建过的 2D fallback context，避免 idle
 * 阶段调用 `getContext("2d")` 抢占 WebGL canvas。
 */
export function clearCanvasElement(
  canvas: HTMLCanvasElement | null,
  renderer?: { readonly clear: () => void } | null,
): void {
  if (!canvas) return;
  if (renderer) {
    renderer.clear();
    return;
  }
  const ctx = twoDContextByCanvas.get(canvas);
  if (!ctx) return;
  try {
    ctx.clearRect(0, 0, Math.max(0, canvas.width), Math.max(0, canvas.height));
  } catch {
    // 忽略不可用 canvas 环境。
  }
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { readonly timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * 在浏览器空闲时执行一次预热任务；不支持 `requestIdleCallback` 的环境回退 setTimeout(250)。
 *
 * @returns 取消函数（卸载时清理，避免对已卸载组件执行预热）。
 */
export function scheduleIdleTask(
  callback: () => void,
  options: { readonly timeout?: number; readonly fallbackDelayMs?: number } = {},
): () => void {
  const fallbackDelayMs = options.fallbackDelayMs ?? 250;
  if (typeof window === "undefined") {
    const handle = setTimeout(callback, 0);
    return () => clearTimeout(handle);
  }
  const idleWindow = window as IdleWindow;
  if (typeof idleWindow.requestIdleCallback === "function") {
    const handle = idleWindow.requestIdleCallback(callback, {
      timeout: options.timeout ?? 1500,
    });
    return () => {
      try {
        idleWindow.cancelIdleCallback?.(handle);
      } catch {
        // 忽略取消空闲回调时的环境差异。
      }
    };
  }
  const handle = window.setTimeout(callback, fallbackDelayMs);
  return () => window.clearTimeout(handle);
}
