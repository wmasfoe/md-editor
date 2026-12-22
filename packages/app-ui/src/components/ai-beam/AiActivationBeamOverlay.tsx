/**
 * @file AiActivationBeamOverlay.tsx
 * @description Inkpoint AI 引擎开启光晕动效组件：
 * 单圈强凸面液态玻璃环（WebGL）+ 窗口四周液态彩虹流光 + 边缘保护的 SVG 文本折射滤镜。
 *
 * 设计要点：
 * - 常驻挂载复用：idle 时仅 `visibility: hidden; opacity: 0`，保留 canvas 与已编译 WebGL renderer，
 *   RAF 全停、无 filter、不绘制；下次触发零冷启动；
 * - 挂载后空闲预热 WebGL renderer + 预解码位移图/蒙版，未解码完成前不挂 `style.filter`，避免黑屏闪帧；
 * - 尺寸由 ResizeObserver 缓存，逐帧渲染不再调用 `getBoundingClientRect()`；
 * - 主波结束后仅绘制四周 160px 流光条带（8 triangles），中部大片区域跳过 fragment shader；
 * - `prefers-reduced-motion: reduce` 跳过 WebGL 与 SVG 位移，仅播放主题色细边 + 柔光淡入淡出；
 * - `cancelToken` 递增时立即卸除文字折射滤镜，并在 180ms 内柔和淡出后回到 idle。
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import {
  BEAM_MAX_OFF_RECT_DISTANCE_PX,
  clampOffRectOrigin,
  isValidBeamBackdrop,
  type AiActivationBeamBackdrop,
  type AiActivationBeamIntensity,
  type AiActivationBeamTrigger,
} from "./beam-geometry";
import { releaseBeamBackdrop, takeBeamBackdrop } from "./backdrop-store";
import { AiBeamRefractionFilter } from "./AiBeamRefractionFilter";
import {
  createBeamPerfTracker,
  type AiBeamRefractionBackend,
  type BeamFirstFrameInfo,
  type BeamPerfReport,
  type BeamPerfTracker,
} from "./beam-perf";
import {
  cancelScheduledFrame,
  clamp01,
  clearCanvasElement,
  currentTimeMs,
  drawFallbackBorder,
  easeOutQuart,
  measureCanvasSize,
  readDevicePixelRatio,
  scheduleFrame,
  scheduleIdleTask,
  setSvgAttribute,
  setSvgHref,
  smoothstep,
  useMediaPreference,
  type FrameHandle,
} from "./beam-runtime";
import {
  GLASS_RING_PEAK_NORM,
  getEdgeGuardMaskDataUrl,
  getGlassRingDisplacementDataUrl,
  isBeamRefractionAssetsReady,
  prewarmBeamRefractionAssets,
} from "./displacement-map";
import {
  GLASS_BEAM_CANCEL_FADE_MS,
  GLASS_BEAM_FULL_DURATION_MS,
  GLASS_BEAM_FULL_WAVE_DURATION_SEC,
  GLASS_BEAM_REDUCED_FADE_IN_MS,
  GLASS_BEAM_REDUCED_FADE_OUT_MS,
  GLASS_BEAM_REDUCED_HOLD_MS,
  GLASS_BEAM_REDUCED_MOTION_TOTAL_MS,
  GLASS_BEAM_SUBTLE_DURATION_MS,
  GLASS_BEAM_SUBTLE_WAVE_DURATION_SEC,
  getGlassBeamRenderer,
  invalidateGlassBeamRenderer,
  type GlassBeamRenderer,
} from "./glass-shader";

/** 光束主题：宣纸浅色 / 炭焙深色。 */
export type AiActivationBeamTheme = "light" | "dark";
/** 文字折射滤镜模式：rgb 色散 / single 单通道 / off 关闭。 */
export type AiActivationBeamRefractionMode = "rgb" | "single" | "off";
export type { AiActivationBeamTrigger };

/** `AiActivationBeamOverlay` 属性。 */
export interface AiActivationBeamOverlayProps {
  readonly trigger: AiActivationBeamTrigger | null;
  /** 递增时若正在播放则触发 180ms 柔和淡出并立刻卸除文字折射滤镜。 */
  readonly cancelToken?: number;
  readonly theme: AiActivationBeamTheme;
  /** 圆角半径（默认 12）。 */
  readonly cornerRadius?: number;
  /** 仅 intensity === "full" 且未走 GPU 底图折射时对该内容层挂载边缘保护的 SVG 玻璃折射滤镜。 */
  readonly refractionTargetRef?: RefObject<HTMLElement | null>;
  /** 文字折射模式，默认 "rgb"；允许宿主按平台/性能切换。 */
  readonly refractionMode?: AiActivationBeamRefractionMode;
  /** 仅 DEV 传入（"settings" / "main"）；结束时打印单次 `[ai-beam-perf]` 遥测。 */
  readonly debugLabel?: string;
  /** 仅 DEV GPU 底图纹理上传完成回调。 */
  readonly onBackdropUpload?: (info: {
    readonly triggerId: string;
    readonly width: number;
    readonly height: number;
    readonly elapsedMs: number;
  }) => void;
  /** 仅 DEV WebGL 上下文丢失回调。 */
  readonly onContextLost?: (info: { readonly triggerId: string | null }) => void;
  /** 仅 DEV 首帧绘制完成回调。 */
  readonly onFirstFrame?: (info: BeamFirstFrameInfo & { readonly triggerId: string }) => void;
  /** 仅 DEV 单次光晕结束遥测回调。 */
  readonly onPerfReport?: (report: BeamPerfReport & { readonly triggerId: string }) => void;
  /** 光束自然或取消结束后的回调。 */
  readonly onComplete?: (triggerId: string) => void;
}

const DEFAULT_CORNER_RADIUS = 12;
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
const REDUCED_TRANSPARENCY_MEDIA_QUERY = "(prefers-reduced-transparency: reduce)";

/** 运行期一次光束的完整状态（保存在 ref，不引起逐帧 React 渲染）。 */
interface BeamRuntime {
  readonly triggerId: string;
  readonly intensity: AiActivationBeamIntensity;
  readonly originX: number;
  readonly originY: number;
  readonly delayMs: number;
  readonly startsAt: number;
  readonly reducedMotion: boolean;
  cancelStartedAt: number | null;
  usingGpuBackdrop: boolean;
  backdropCleared: boolean;
  filterMounted: boolean;
  filterApplied: boolean;
  completed: boolean;
  frame: FrameHandle | null;
  renderer: GlassBeamRenderer | null;
  displacementUrl: string | null;
  displacementUrlResolved: boolean;
  edgeMaskSizeKey: string;
  readonly perf: BeamPerfTracker | null;
}

/** React 渲染所需的轻量活动视图状态。 */
interface ActiveBeamView {
  readonly triggerId: string;
  readonly intensity: AiActivationBeamIntensity;
  readonly reducedMotion: boolean;
  readonly filterMounted: boolean;
}

interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Inkpoint AI 引擎开启光晕浮层。
 *
 * 典型用法：宿主将本组件绝对定位铺满窗口容器，并把内容层 ref 传入 `refractionTargetRef`。
 */
export function AiActivationBeamOverlay({
  trigger,
  cancelToken,
  theme,
  cornerRadius = DEFAULT_CORNER_RADIUS,
  refractionTargetRef,
  refractionMode = "rgb",
  debugLabel,
  onBackdropUpload,
  onContextLost,
  onFirstFrame,
  onPerfReport,
  onComplete,
}: AiActivationBeamOverlayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotionFallbackRef = useRef<HTMLDivElement | null>(null);
  const ringImageRef = useRef<SVGFEImageElement | null>(null);
  const edgeMaskRef = useRef<SVGFEImageElement | null>(null);
  const dispRRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const dispGRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const dispBRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const dispSingleRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const runtimeRef = useRef<BeamRuntime | null>(null);
  const lastHandledTriggerIdRef = useRef<string | null>(null);
  const strictModeBackdropCacheRef = useRef<{
    readonly triggerId: string;
    readonly backdrop: AiActivationBeamBackdrop;
  } | null>(null);
  const lastCancelTokenRef = useRef<number | undefined>(cancelToken);
  const sizeRef = useRef<CanvasSize | null>(null);
  const rendererRef = useRef<GlassBeamRenderer | null>(null);

  const reducedMotion = useMediaPreference(REDUCED_MOTION_MEDIA_QUERY);
  const reducedTransparency = useMediaPreference(REDUCED_TRANSPARENCY_MEDIA_QUERY);
  const reducedTransparencyRef = useRef(reducedTransparency);
  reducedTransparencyRef.current = reducedTransparency;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const [activeBeam, setActiveBeam] = useState<ActiveBeamView | null>(null);

  const generatedId = useId();
  const filterId = useMemo(() => {
    const safeId = generatedId.replace(/[^a-zA-Z0-9_-]/g, "");
    return `ai-beam-refraction-${safeId || "beam"}`;
  }, [generatedId]);

  const propsRef = useRef({
    theme,
    cornerRadius,
    refractionTargetRef,
    refractionMode,
    onBackdropUpload,
    onContextLost,
    onFirstFrame,
    onPerfReport,
    onComplete,
  });
  propsRef.current = {
    theme,
    cornerRadius,
    refractionTargetRef,
    refractionMode,
    onBackdropUpload,
    onContextLost,
    onFirstFrame,
    onPerfReport,
    onComplete,
  };

  /** 清理 WebGL（含删除 GPU 底图纹理）或 2D 降级画布，不重置 canvas 尺寸。 */
  const clearRenderSurface = useCallback((runtimeRenderer?: GlassBeamRenderer | null) => {
    clearCanvasElement(canvasRef.current, runtimeRenderer ?? rendererRef.current);
  }, []);

  /** 立即释放当前运行期绑定的 GPU 底图显存纹理。 */
  const releaseRuntimeBackdrop = useCallback((runtime: BeamRuntime | null) => {
    if (!runtime || runtime.backdropCleared) return;
    runtime.backdropCleared = true;
    runtime.usingGpuBackdrop = false;
    runtime.renderer?.clearBackdrop();
  }, []);

  /** 卸除文字折射滤镜并复位位移通道缩放。 */
  const detachRefraction = useCallback(() => {
    const target = propsRef.current.refractionTargetRef?.current;
    if (target && target.style.filter !== "") {
      target.style.filter = "";
    }
    const runtime = runtimeRef.current;
    if (runtime) runtime.filterApplied = false;
    for (const element of [
      dispRRef.current,
      dispGRef.current,
      dispBRef.current,
      dispSingleRef.current,
    ]) {
      setSvgAttribute(element, "scale", "0");
    }
  }, []);

  /** 停止一次运行期实例并清理其所有副作用。 */
  const stopRuntime = useCallback(
    (runtime: BeamRuntime | null, notifyComplete: boolean) => {
      if (!runtime) return;
      if (runtime.frame) {
        cancelScheduledFrame(runtime.frame);
        runtime.frame = null;
      }
      if (runtime.completed) return;
      runtime.completed = true;
      runtime.filterMounted = false;
      runtime.filterApplied = false;
      if (strictModeBackdropCacheRef.current?.triggerId === runtime.triggerId) {
        strictModeBackdropCacheRef.current = null;
      }
      releaseRuntimeBackdrop(runtime);
      detachRefraction();
      clearRenderSurface(runtime.renderer);
      if (runtimeRef.current === runtime) runtimeRef.current = null;
      if (notifyComplete) {
        runtime.perf?.finish();
        propsRef.current.onComplete?.(runtime.triggerId);
      }
    },
    [clearRenderSurface, detachRefraction, releaseRuntimeBackdrop],
  );

  /** 逐帧驱动：取消淡出、降级动效、WebGL/2D 绘制与 SVG 折射更新。 */
  const stepRuntime = useCallback(
    (runtime: BeamRuntime, frameTime: number) => {
      if (runtime.completed) return;
      runtime.frame = null;
      const entryNowMs = currentTimeMs();
      runtime.perf?.recordFrameEntry(entryNowMs);
      const now = Number.isFinite(frameTime) ? frameTime : entryNowMs;
      const props = propsRef.current;
      const elapsedMs = now - runtime.startsAt;

      let cancelFade = 1;
      if (runtime.cancelStartedAt !== null) {
        const cancelProgress = clamp01((now - runtime.cancelStartedAt) / GLASS_BEAM_CANCEL_FADE_MS);
        cancelFade = 1 - cancelProgress;
        if (cancelProgress >= 1) {
          stopRuntime(runtime, true);
          setActiveBeam(null);
          return;
        }
      }

      if (runtime.reducedMotion) {
        if (runtime.cancelStartedAt === null && elapsedMs >= GLASS_BEAM_REDUCED_MOTION_TOTAL_MS) {
          stopRuntime(runtime, true);
          setActiveBeam(null);
          return;
        }
        const fallback = reducedMotionFallbackRef.current;
        if (fallback) {
          const t = Math.max(0, elapsedMs);
          let opacity = 0;
          if (t <= GLASS_BEAM_REDUCED_FADE_IN_MS) {
            opacity = t / GLASS_BEAM_REDUCED_FADE_IN_MS;
          } else if (t <= GLASS_BEAM_REDUCED_FADE_IN_MS + GLASS_BEAM_REDUCED_HOLD_MS) {
            opacity = 1;
          } else {
            const fadeOutStart = GLASS_BEAM_REDUCED_FADE_IN_MS + GLASS_BEAM_REDUCED_HOLD_MS;
            opacity = 1 - clamp01((t - fadeOutStart) / GLASS_BEAM_REDUCED_FADE_OUT_MS);
          }
          fallback.style.opacity = String(clamp01(opacity * cancelFade));
        }
        runtime.frame = scheduleFrame((next) => stepRuntime(runtime, next));
        return;
      }

      const durationMs =
        runtime.intensity === "subtle"
          ? GLASS_BEAM_SUBTLE_DURATION_MS
          : GLASS_BEAM_FULL_DURATION_MS;
      if (runtime.cancelStartedAt === null && elapsedMs >= durationMs) {
        stopRuntime(runtime, true);
        setActiveBeam(null);
        return;
      }

      if (elapsedMs < 0) {
        // 跨窗传播延迟阶段：保持等待，不绘制任何内容。
        runtime.frame = scheduleFrame((next) => stepRuntime(runtime, next));
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas) {
        runtime.frame = scheduleFrame((next) => stepRuntime(runtime, next));
        return;
      }

      const elapsedSec = elapsedMs / 1000;
      const waveDurSec =
        runtime.intensity === "subtle"
          ? GLASS_BEAM_SUBTLE_WAVE_DURATION_SEC
          : GLASS_BEAM_FULL_WAVE_DURATION_SEC;

      // 尺寸完全来自 ResizeObserver/挂载时缓存，逐帧零布局读取。
      const { width, height } = sizeRef.current ?? { width: 1, height: 1 };
      const clampedOrigin = clampOffRectOrigin(
        runtime.originX,
        runtime.originY,
        width,
        height,
        BEAM_MAX_OFF_RECT_DISTANCE_PX,
      );
      const ox = clampedOrigin.x;
      const oy = clampedOrigin.y;
      const maxR = Math.max(
        Math.hypot(ox, oy),
        Math.hypot(width - ox, oy),
        Math.hypot(ox, height - oy),
        Math.hypot(width - ox, height - oy),
      );
      const isSubtle = runtime.intensity === "subtle";
      const dpr = readDevicePixelRatio();
      const isDark = props.theme === "dark";

      let renderer = runtime.renderer;
      if (!renderer) {
        if (!rendererRef.current) rendererRef.current = getGlassBeamRenderer(canvas);
        renderer = rendererRef.current;
        runtime.renderer = renderer;
      }

      const renderStartedAt = currentTimeMs();
      if (renderer) {
        renderer.render({
          width,
          height,
          dpr,
          originX: ox,
          originY: oy,
          timeSec: elapsedSec,
          maxR,
          isDark,
          subtle: isSubtle,
          cornerRadius: props.cornerRadius,
          reducedTransparency: reducedTransparencyRef.current,
          cancelFade,
        });
      } else {
        drawFallbackBorder(canvas, {
          width,
          height,
          dpr,
          cornerRadius: props.cornerRadius,
          intensity: runtime.intensity,
          isDark,
          progress: clamp01(elapsedSec / (durationMs / 1000)),
          cancelFade,
        });
      }
      const renderEndNowMs = currentTimeMs();
      runtime.perf?.recordFrameRendered(
        now,
        elapsedSec,
        waveDurSec,
        renderEndNowMs - renderStartedAt,
        renderEndNowMs,
      );

      // === 折射控制：GPU 底图模式彻底跳过 SVG；waveDur 后立刻释放显存纹理 ===
      if (runtime.usingGpuBackdrop) {
        if (elapsedSec >= waveDurSec || props.refractionMode === "off") {
          if (strictModeBackdropCacheRef.current?.triggerId === runtime.triggerId) {
            strictModeBackdropCacheRef.current = null;
          }
          releaseRuntimeBackdrop(runtime);
        }
        if (runtime.filterApplied || runtime.filterMounted) {
          detachRefraction();
          runtime.filterMounted = false;
        }
      } else if (runtime.intensity !== "full" || props.refractionMode === "off") {
        if (runtime.filterApplied || runtime.filterMounted) {
          detachRefraction();
          runtime.filterMounted = false;
          setActiveBeam((previous) =>
            previous && previous.filterMounted ? { ...previous, filterMounted: false } : previous,
          );
        }
      } else if (elapsedSec >= waveDurSec) {
        if (runtime.filterApplied || runtime.filterMounted) {
          detachRefraction();
          if (runtime.filterMounted) {
            runtime.filterMounted = false;
            setActiveBeam((previous) =>
              previous && previous.filterMounted ? { ...previous, filterMounted: false } : previous,
            );
          }
        }
      } else if (!isBeamRefractionAssetsReady(width, height)) {
        // 位移图与蒙版尚未预解码完成：先播 GPU 玻璃环，完成后的下一帧再挂滤镜防黑屏闪帧。
        void prewarmBeamRefractionAssets(width, height);
        if (runtime.filterApplied) detachRefraction();
      } else {
        const tWave = clamp01(elapsedSec / waveDurSec);
        const waveR = easeOutQuart(tWave) * (maxR * 1.15);
        const waveEnv =
          smoothstep(0, 0.055, tWave) * Math.pow(1 - smoothstep(0.48, 1, tWave), 1.22);
        if (waveEnv <= 0.015 || waveR < 8) {
          if (runtime.filterApplied) detachRefraction();
        } else {
          const ringElement = ringImageRef.current;
          if (ringElement) {
            if (!runtime.displacementUrlResolved) {
              runtime.displacementUrl = getGlassRingDisplacementDataUrl();
              runtime.displacementUrlResolved = true;
            }
            if (runtime.displacementUrl) {
              setSvgHref(ringElement, runtime.displacementUrl);
            }

            const edgeMaskElement = edgeMaskRef.current;
            if (edgeMaskElement) {
              const maskWidth = Math.max(1, Math.round(width));
              const maskHeight = Math.max(1, Math.round(height));
              const sizeKey = `${maskWidth}x${maskHeight}`;
              if (runtime.edgeMaskSizeKey !== sizeKey) {
                runtime.edgeMaskSizeKey = sizeKey;
                setSvgHref(edgeMaskElement, getEdgeGuardMaskDataUrl(maskWidth, maskHeight));
                edgeMaskElement.setAttribute("x", "0");
                edgeMaskElement.setAttribute("y", "0");
                edgeMaskElement.setAttribute("width", String(maskWidth));
                edgeMaskElement.setAttribute("height", String(maskHeight));
              }
            }

            const halfSize = waveR / GLASS_RING_PEAK_NORM;
            const size = halfSize * 2;
            ringElement.setAttribute("x", (ox - halfSize).toFixed(1));
            ringElement.setAttribute("y", (oy - halfSize).toFixed(1));
            ringElement.setAttribute("width", size.toFixed(1));
            ringElement.setAttribute("height", size.toFixed(1));

            // 浅色增强文字弯折折射力度至 30px、暗色 24px；色散保持极细微边棱。
            const baseScale = (isDark ? 24 : 30) * waveEnv;
            const chromaSpread = (isDark ? 1.1 : 1.5) * waveEnv;
            if (props.refractionMode === "single") {
              setSvgAttribute(dispSingleRef.current, "scale", baseScale.toFixed(2));
            } else {
              setSvgAttribute(dispRRef.current, "scale", (baseScale + chromaSpread).toFixed(2));
              setSvgAttribute(dispGRef.current, "scale", baseScale.toFixed(2));
              setSvgAttribute(
                dispBRef.current,
                "scale",
                Math.max(0, baseScale - chromaSpread).toFixed(2),
              );
            }

            const target = props.refractionTargetRef?.current;
            if (target) {
              const filterUrl = `url("#${filterId}")`;
              // 以唯一 filterId 判定是否已挂载，避免各浏览器 CSSOM 序列化差异导致逐帧重设。
              if (!target.style.filter.includes(filterId)) target.style.filter = filterUrl;
              runtime.filterApplied = true;
            }
          }
        }
      }

      runtime.frame = scheduleFrame((next) => stepRuntime(runtime, next));
    },
    [detachRefraction, filterId, releaseRuntimeBackdrop, stopRuntime],
  );

  // canvas 上下文丢失/恢复：失效缓存 renderer，下一次渲染自动重建，不重建 canvas。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      const runtime = runtimeRef.current;
      const lostTriggerId = runtime?.triggerId ?? null;
      if (runtime) {
        if (strictModeBackdropCacheRef.current?.triggerId === runtime.triggerId) {
          strictModeBackdropCacheRef.current = null;
        }
        runtime.backdropCleared = true;
        runtime.usingGpuBackdrop = false;
        runtime.renderer = null;
      }
      invalidateGlassBeamRenderer(canvas);
      rendererRef.current = null;
      propsRef.current.onContextLost?.({ triggerId: lostTriggerId });
    };
    const handleContextRestored = () => {
      // 先清掉丢失期间可能缓存的 null，确保下一帧/下次触发重新编译并拿到恢复后的 context。
      invalidateGlassBeamRenderer(canvas);
      rendererRef.current = null;
      const runtime = runtimeRef.current;
      if (runtime) runtime.renderer = null;
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);
    canvas.addEventListener("webglcontextrestored", handleContextRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored);
    };
  }, []);

  // 容器尺寸缓存：ResizeObserver 更新，逐帧渲染不再读取布局；无 RO 环境只测一次。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    sizeRef.current = measureCanvasSize(canvas);
    if (typeof ResizeObserver !== "function") return;
    let observer: ResizeObserver | null = null;
    try {
      observer = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const rect = entry.contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          sizeRef.current = { width: rect.width, height: rect.height };
          return;
        }
        const target = containerRef.current ?? canvas;
        sizeRef.current = measureCanvasSize(target as HTMLCanvasElement);
      });
      observer.observe(containerRef.current ?? canvas);
    } catch {
      observer?.disconnect();
      observer = null;
    }
    return () => {
      observer?.disconnect();
    };
  }, []);

  // 空闲预热：常驻挂载后编译 WebGL renderer 并预解码位移图/蒙版，降低首次触发的冷启动顿挫。
  useEffect(() => {
    if (reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    return scheduleIdleTask(
      () => {
        if (!canvasRef.current || reducedMotionRef.current) return;
        if (!rendererRef.current) rendererRef.current = getGlassBeamRenderer(canvas);
        const runtime = runtimeRef.current;
        if (runtime && !runtime.renderer && !runtime.reducedMotion) {
          runtime.renderer = rendererRef.current;
        }
        const size = sizeRef.current;
        if (size) void prewarmBeamRefractionAssets(size.width, size.height);
      },
      { timeout: 1500, fallbackDelayMs: 250 },
    );
  }, [reducedMotion]);

  // 触发开始 / 替换 / 清空（常驻组件在 trigger=null 时保持 idle 隐藏，不重复创建 renderer）。
  useEffect(() => {
    if (!trigger) {
      stopRuntime(runtimeRef.current, false);
      clearRenderSurface();
      lastHandledTriggerIdRef.current = null;
      strictModeBackdropCacheRef.current = null;
      setActiveBeam(null);
      return;
    }
    if (lastHandledTriggerIdRef.current === trigger.id) return;
    lastHandledTriggerIdRef.current = trigger.id;
    stopRuntime(runtimeRef.current, false);

    const isReducedMotion = reducedMotion;
    const delayMs = Number.isFinite(trigger.delayMs) ? Math.max(0, trigger.delayMs ?? 0) : 0;

    let renderer: GlassBeamRenderer | null = null;
    if (!isReducedMotion && canvasRef.current) {
      if (!rendererRef.current) rendererRef.current = getGlassBeamRenderer(canvasRef.current);
      renderer = rendererRef.current;
    }

    const allowsRefraction =
      !isReducedMotion && trigger.intensity === "full" && refractionMode !== "off";
    let backdrop: AiActivationBeamBackdrop | null = null;
    if (!allowsRefraction) {
      releaseBeamBackdrop(trigger.backdropToken);
      strictModeBackdropCacheRef.current = null;
    } else {
      if (strictModeBackdropCacheRef.current?.triggerId !== trigger.id) {
        strictModeBackdropCacheRef.current = null;
      }
      const taken = takeBeamBackdrop(trigger.backdropToken);
      if (isValidBeamBackdrop(taken)) {
        // React StrictMode 会先后执行 setup → cleanup → setup；仅在同 trigger 生命周期内缓存一次，
        // 波纹结束、取消或新触发到达时立刻置空释放内存。
        strictModeBackdropCacheRef.current = { triggerId: trigger.id, backdrop: taken };
        backdrop = taken;
      } else if (strictModeBackdropCacheRef.current?.triggerId === trigger.id) {
        backdrop = strictModeBackdropCacheRef.current.backdrop;
      }
    }

    const canUseGpuBackdrop =
      allowsRefraction && renderer !== null && isValidBeamBackdrop(backdrop);

    const triggerId = trigger.id;
    if (canUseGpuBackdrop && renderer && backdrop) {
      const uploadStartedAt = currentTimeMs();
      renderer.setBackdrop(backdrop);
      propsRef.current.onBackdropUpload?.({
        triggerId,
        width: backdrop.width,
        height: backdrop.height,
        elapsedMs: Math.max(0, currentTimeMs() - uploadStartedAt),
      });
    } else {
      renderer?.clearBackdrop();
    }

    const wouldMountFilter =
      !canUseGpuBackdrop &&
      trigger.intensity === "full" &&
      refractionMode !== "off" &&
      !isReducedMotion;

    const refractionBackend: AiBeamRefractionBackend = canUseGpuBackdrop
      ? "gpu-backdrop"
      : wouldMountFilter
        ? refractionMode === "single"
          ? "svg-single"
          : "svg-rgb"
        : "none";

    const runtime: BeamRuntime = {
      triggerId,
      intensity: trigger.intensity,
      originX: trigger.originX,
      originY: trigger.originY,
      delayMs,
      startsAt: currentTimeMs() + delayMs,
      reducedMotion: isReducedMotion,
      cancelStartedAt: null,
      usingGpuBackdrop: canUseGpuBackdrop,
      backdropCleared: !canUseGpuBackdrop,
      filterMounted: wouldMountFilter,
      filterApplied: false,
      completed: false,
      frame: null,
      renderer,
      displacementUrl: null,
      displacementUrlResolved: false,
      edgeMaskSizeKey: "",
      perf: createBeamPerfTracker({
        debugLabel,
        receiveLagMs: trigger.receiveLagMs,
        delayMs,
        refractionBackend,
        onFirstFrame: (info) => propsRef.current.onFirstFrame?.({ ...info, triggerId }),
        onFinish: (report) => propsRef.current.onPerfReport?.({ ...report, triggerId }),
      }),
    };
    runtimeRef.current = runtime;
    setActiveBeam({
      triggerId: trigger.id,
      intensity: trigger.intensity,
      reducedMotion: isReducedMotion,
      filterMounted: wouldMountFilter,
    });

    runtime.frame = scheduleFrame((time) => stepRuntime(runtime, time));
  }, [
    clearRenderSurface,
    debugLabel,
    reducedMotion,
    refractionMode,
    stepRuntime,
    stopRuntime,
    trigger,
  ]);

  // cancelToken 递增：立即卸除文字折射滤镜并释放 GPU 底图纹理，着色器/降级层在 180ms 内柔和淡出。
  useEffect(() => {
    const previous = lastCancelTokenRef.current;
    lastCancelTokenRef.current = cancelToken;
    if (cancelToken === undefined || previous === undefined || cancelToken <= previous) return;
    const runtime = runtimeRef.current;
    if (!runtime || runtime.completed || runtime.cancelStartedAt !== null) return;
    runtime.cancelStartedAt = currentTimeMs();
    strictModeBackdropCacheRef.current = null;
    releaseRuntimeBackdrop(runtime);
    if (runtime.filterMounted) {
      runtime.filterMounted = false;
      setActiveBeam((current) =>
        current && current.filterMounted ? { ...current, filterMounted: false } : current,
      );
    }
    detachRefraction();
  }, [cancelToken, detachRefraction, releaseRuntimeBackdrop]);

  // 卸载清理：取消 RAF、清空滤镜、释放 GPU 底图纹理与画布内容，不触发 onComplete。
  useEffect(() => {
    return () => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      if (runtime.frame) {
        cancelScheduledFrame(runtime.frame);
        runtime.frame = null;
      }
      runtime.completed = true;
      runtime.filterMounted = false;
      runtime.filterApplied = false;
      releaseRuntimeBackdrop(runtime);
      runtimeRef.current = null;
      // StrictMode 会先 cleanup 再重放 setup：重置触发去重标记，确保同一 trigger.id 仍能重新启动。
      lastHandledTriggerIdRef.current = null;
      detachRefraction();
      clearRenderSurface(runtime.renderer);
    };
  }, [clearRenderSurface, detachRefraction, releaseRuntimeBackdrop]);

  const showFilter = Boolean(
    activeBeam &&
    activeBeam.filterMounted &&
    activeBeam.intensity === "full" &&
    !activeBeam.reducedMotion &&
    refractionMode !== "off",
  );
  const filterInitialRingUrl = showFilter ? getGlassRingDisplacementDataUrl() : null;
  const beamState = activeBeam ? "running" : "idle";

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      data-ai-beam-state={beamState}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        borderRadius: cornerRadius,
        pointerEvents: "none",
        zIndex: 40,
        visibility: activeBeam ? "visible" : "hidden",
        opacity: activeBeam ? 1 : 0,
      }}
    >
      <canvas
        ref={canvasRef}
        data-ai-beam-canvas=""
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          borderRadius: "inherit",
          pointerEvents: "none",
          display: "block",
        }}
      />

      {showFilter ? (
        <AiBeamRefractionFilter
          filterId={filterId}
          mode={refractionMode}
          ringDisplacementUrl={filterInitialRingUrl}
          refs={{
            ringImage: ringImageRef,
            edgeMask: edgeMaskRef,
            dispR: dispRRef,
            dispG: dispGRef,
            dispB: dispBRef,
            dispSingle: dispSingleRef,
          }}
        />
      ) : null}

      {activeBeam?.reducedMotion ? (
        <div
          ref={reducedMotionFallbackRef}
          data-ai-beam-fallback="reduced-motion"
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: cornerRadius,
            boxShadow:
              "inset 0 0 0 1px var(--theme-primary), inset 0 0 26px var(--theme-primary-soft)",
            opacity: 0,
            pointerEvents: "none",
          }}
        />
      ) : null}
    </div>
  );
}
