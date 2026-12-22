/**
 * @file ai-activation-beam.ts
 * @description 跨窗口 AI 引擎启动光晕：独立设置窗 → 主编辑窗的物理坐标投影与事件转发。
 *
 * 约定：
 * - 只有 `full`（0 → 1 首次点亮引擎）在独立设置窗触发时才会跨窗口广播；
 * - 发射端挂载时预热当前窗口的 `innerPosition` + `scaleFactor` 缓存并监听窗口位移 / 缩放 / 改变大小；
 * - 点击开关时同步记录 `emittedAt`，缓存就绪时零 `await` 立即 `emitTo`，避免设置窗重渲染把事件延后；
 * - 主窗口注册监听时立即预热几何模块与自身坐标缓存，再次收到事件时同步完成坐标投影与延迟计算；
 * - 接收端使用 `createBeamEventDeduper(2000)` 丢弃重复/过期事件，并按共享物理桌面坐标系
 *   投影到主窗口 CSS 坐标、钳制到窗外 200px 内、按波速计算传播延迟。
 */

import type * as AiBeamModule from "@md-editor/app-ui/ai-beam";
import { isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AiActivationBeamEventPayload,
  AiActivationBeamIntensity,
  AiActivationBeamTrigger,
  BeamEventDeduper,
} from "@md-editor/app-ui/ai-beam";
import { safeUnlisten, type TauriUnlistenFn } from "./safe-unlisten";
import { recordBeamEmittedAtDev, traceAiBeamDev } from "./ai-beam-trace";
import { isSettingsWindow } from "./settings-window";
import { MAIN_WINDOW_LABEL } from "./window-labels";

export const AI_ACTIVATION_BEAM_EVENT = "md-editor:ai-activation-beam";
export const AI_ACTIVATION_BEAM_CANCEL_EVENT = "md-editor:ai-activation-beam-cancel";

/** 主窗口接收端最大窗外距离（与 `BEAM_MAX_OFF_RECT_DISTANCE_PX` 一致）。 */
const MAX_OFF_RECT_DISTANCE_PX = 200;
/** 跨窗事件去重 / 过期 TTL（ms）。 */
const BEAM_EVENT_TTL_MS = 2000;

type AiBeamGeometryModule = typeof AiBeamModule;
type TauriWindow = ReturnType<typeof getCurrentWindow>;

/** 当前窗口内区物理原点与 DPI 缩放缓存。 */
interface BeamWindowGeometry {
  readonly innerPhysX: number;
  readonly innerPhysY: number;
  readonly scale: number;
}

interface WindowGeometryCache {
  value: BeamWindowGeometry | null;
  pending: Promise<BeamWindowGeometry | null> | null;
  /** 每次写入递增，防止较早发出的异步读取覆盖较新的窗口事件。 */
  revision: number;
}

const senderGeometryCache: WindowGeometryCache = {
  value: null,
  pending: null,
  revision: 0,
};
const receiverGeometryCache: WindowGeometryCache = {
  value: null,
  pending: null,
  revision: 0,
};

let geometryPromise: Promise<AiBeamGeometryModule> | null = null;

/** 按需加载几何纯函数模块，避免把光晕渲染/着色器代码带进主启动 chunk。 */
function loadBeamGeometry(): Promise<AiBeamGeometryModule> {
  if (!geometryPromise) {
    geometryPromise = import("@md-editor/app-ui/ai-beam");
  }
  return geometryPromise;
}

function createBeamEventId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `ai-beam-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeBeamEventPayload(raw: unknown): AiActivationBeamEventPayload | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.eventId !== "string" ||
    !record.eventId ||
    !isFiniteNumber(record.emittedAt) ||
    (record.intensity !== "full" && record.intensity !== "subtle") ||
    !isFiniteNumber(record.sourceInnerPhysX) ||
    !isFiniteNumber(record.sourceInnerPhysY) ||
    !isFiniteNumber(record.sourceScale) ||
    record.sourceScale <= 0 ||
    !isFiniteNumber(record.sourceCssX) ||
    !isFiniteNumber(record.sourceCssY)
  ) {
    return null;
  }
  return {
    eventId: record.eventId,
    emittedAt: record.emittedAt,
    intensity: record.intensity,
    sourceInnerPhysX: record.sourceInnerPhysX,
    sourceInnerPhysY: record.sourceInnerPhysY,
    sourceScale: record.sourceScale,
    sourceCssX: record.sourceCssX,
    sourceCssY: record.sourceCssY,
  };
}

function toBeamWindowGeometry(
  position: { readonly x: number; readonly y: number } | null | undefined,
  scale: number | null | undefined,
): BeamWindowGeometry | null {
  if (!position || !isFiniteNumber(position.x) || !isFiniteNumber(position.y)) return null;
  if (!isFiniteNumber(scale) || scale <= 0) return null;
  return { innerPhysX: position.x, innerPhysY: position.y, scale };
}

/** 读取一次窗口物理原点与缩放；失败静默返回 null。 */
async function readWindowGeometry(windowHandle: TauriWindow): Promise<BeamWindowGeometry | null> {
  try {
    const [position, scale] = await Promise.all([
      windowHandle.innerPosition(),
      windowHandle.scaleFactor(),
    ]);
    return toBeamWindowGeometry(position, scale);
  } catch {
    return null;
  }
}

/** 异步刷新指定窗口几何缓存；过期 revision 的结果不会覆盖更新的实时事件。 */
function refreshGeometryCache(
  cache: WindowGeometryCache,
  windowHandle: TauriWindow,
): Promise<BeamWindowGeometry | null> {
  const revision = cache.revision + 1;
  cache.revision = revision;
  const request = readWindowGeometry(windowHandle).then((geometry) => {
    if (geometry && cache.revision === revision) {
      cache.value = geometry;
    }
    if (cache.revision !== revision) return cache.value;
    return geometry ?? cache.value;
  });
  cache.pending = request;
  void request.then(() => {
    if (cache.pending === request) cache.pending = null;
  });
  return request;
}

/** 窗口移动事件：直接用载荷更新缓存，缺少缓存时回退一次异步读取。 */
function applyWindowMoved(
  cache: WindowGeometryCache,
  windowHandle: TauriWindow,
  position: { readonly x: number; readonly y: number } | null | undefined,
): void {
  if (position && isFiniteNumber(position.x) && isFiniteNumber(position.y) && cache.value) {
    cache.revision += 1;
    cache.value = { ...cache.value, innerPhysX: position.x, innerPhysY: position.y };
    return;
  }
  void refreshGeometryCache(cache, windowHandle);
}

/** 窗口 DPI 变化事件：直接用载荷更新缩放，缺少缓存时回退一次异步读取。 */
function applyWindowScaleChanged(
  cache: WindowGeometryCache,
  windowHandle: TauriWindow,
  scale: number | null | undefined,
): void {
  if (isFiniteNumber(scale) && scale > 0 && cache.value) {
    cache.revision += 1;
    cache.value = { ...cache.value, scale };
    return;
  }
  void refreshGeometryCache(cache, windowHandle);
}

/**
 * 订阅窗口位移 / DPI 缩放 / 大小变化并实时刷新几何缓存。
 *
 * @returns 注销所有已注册监听的清理函数。
 */
function attachGeometryWatchers(cache: WindowGeometryCache, windowHandle: TauriWindow): () => void {
  let disposed = false;
  const unlisteners: TauriUnlistenFn[] = [];
  const register = (registration: Promise<TauriUnlistenFn> | undefined): void => {
    if (!registration || typeof registration.then !== "function") return;
    void registration
      .then((unlisten) => {
        if (disposed) safeUnlisten(unlisten);
        else unlisteners.push(unlisten);
      })
      .catch(() => {
        // 窗口关闭或事件系统不可用时静默。
      });
  };

  try {
    const onMoved = (windowHandle as Partial<TauriWindow>).onMoved;
    if (typeof onMoved === "function") {
      register(
        windowHandle.onMoved(({ payload }) => {
          if (!disposed) applyWindowMoved(cache, windowHandle, payload);
        }),
      );
    }
  } catch {
    // 单类监听失败不影响其他监听与光束广播。
  }
  try {
    const onScaleChanged = (windowHandle as Partial<TauriWindow>).onScaleChanged;
    if (typeof onScaleChanged === "function") {
      register(
        windowHandle.onScaleChanged(({ payload }) => {
          if (!disposed) applyWindowScaleChanged(cache, windowHandle, payload?.scaleFactor);
        }),
      );
    }
  } catch {
    // 同上。
  }
  try {
    const onResized = (windowHandle as Partial<TauriWindow>).onResized;
    if (typeof onResized === "function") {
      register(
        windowHandle.onResized(() => {
          if (!disposed) void refreshGeometryCache(cache, windowHandle);
        }),
      );
    }
  } catch {
    // 同上。
  }

  return () => {
    disposed = true;
    const pendingUnlisteners = unlisteners.splice(0);
    for (const unlisten of pendingUnlisteners) safeUnlisten(unlisten);
  };
}

function resetGeometryCache(cache: WindowGeometryCache): void {
  cache.revision += 1;
  cache.pending = null;
  cache.value = null;
}

/**
 * 独立设置窗挂载时预热窗口几何缓存并订阅窗口变化。
 *
 * @returns 卸载清理函数（注销监听、作废缓存与在途读取）。
 */
export function warmCrossWindowAiBeamSender(): () => void {
  if (!isTauri() || !isSettingsWindow()) return () => {};
  let windowHandle: TauriWindow;
  try {
    windowHandle = getCurrentWindow();
  } catch {
    return () => {};
  }
  const cache = senderGeometryCache;
  const detachWatchers = attachGeometryWatchers(cache, windowHandle);
  void refreshGeometryCache(cache, windowHandle);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    detachWatchers();
    resetGeometryCache(cache);
  };
}

function dispatchCrossWindowBeamPayload(
  geometry: BeamWindowGeometry,
  emittedAt: number,
  sourceCssX: number,
  sourceCssY: number,
  intensity: AiActivationBeamIntensity,
): void {
  const payload: AiActivationBeamEventPayload = {
    eventId: createBeamEventId(),
    emittedAt,
    intensity,
    sourceInnerPhysX: geometry.innerPhysX,
    sourceInnerPhysY: geometry.innerPhysY,
    sourceScale: geometry.scale,
    sourceCssX,
    sourceCssY,
  };
  try {
    if (import.meta.env.DEV) {
      traceAiBeamDev({
        stage: "settings_click",
        eventId: payload.eventId,
        sinceClickMs: 0,
      });
    }
    void Promise.resolve(emitTo(MAIN_WINDOW_LABEL, AI_ACTIVATION_BEAM_EVENT, payload)).catch(() => {
      // 发射失败绝不阻塞设置开关。
    });
  } catch {
    // 同上。
  }
}

/**
 * 独立设置窗向主窗口定向发送一次 AI 引擎启动光晕。
 *
 * 仅在 `intensity === "full"` 且当前处于 Tauri 独立设置窗时生效；
 * 开关坐标与 `emittedAt` 均在点击瞬间同步读取，几何缓存就绪时零 await 立即 `emitTo`。
 */
export function emitCrossWindowAiBeam(
  switchElement: HTMLElement | null,
  intensity: AiActivationBeamIntensity,
): void {
  if (intensity !== "full") return;
  if (!switchElement) return;
  if (!isTauri() || !isSettingsWindow()) return;

  let rect: DOMRect;
  try {
    rect = switchElement.getBoundingClientRect();
  } catch {
    return;
  }
  const sourceCssX = rect.left + rect.width / 2;
  const sourceCssY = rect.top + rect.height / 2;
  if (!Number.isFinite(sourceCssX) || !Number.isFinite(sourceCssY)) return;
  // 点击瞬间同步记录事件发射时间；异步回退路径也沿用该时间戳。
  const emittedAt = Date.now();

  try {
    const cache = senderGeometryCache;
    const cached = cache.value;
    if (cached) {
      dispatchCrossWindowBeamPayload(cached, emittedAt, sourceCssX, sourceCssY, intensity);
      return;
    }

    const windowHandle = getCurrentWindow();
    const pending = cache.pending ?? readWindowGeometry(windowHandle);
    void pending
      .then((geometry) => {
        if (geometry) {
          dispatchCrossWindowBeamPayload(geometry, emittedAt, sourceCssX, sourceCssY, intensity);
        }
      })
      .catch(() => {
        // 发射端失败绝不阻塞设置开关。
      });
  } catch {
    // getCurrentWindow 等在非 Tauri 环境可能同步抛错，静默兜底。
  }
}

/** 草稿引擎全关归零时通知主窗口柔和淡出当前光晕。 */
export function emitCrossWindowAiBeamCancel(): void {
  if (!isTauri() || !isSettingsWindow()) return;
  try {
    void emitTo(MAIN_WINDOW_LABEL, AI_ACTIVATION_BEAM_CANCEL_EVENT, {
      emittedAt: Date.now(),
    }).catch(() => {
      // 取消失败保持静默。
    });
  } catch {
    // 同上。
  }
}

export interface CrossWindowAiBeamHandlers {
  readonly onTrigger: (trigger: AiActivationBeamTrigger) => void;
  readonly onCancel?: () => void;
}

export interface CrossWindowBeamReceiverDeps {
  readonly now?: () => number;
  readonly readWindowBounds?: () => { readonly width: number; readonly height: number };
  readonly loadGeometry?: () => Promise<AiBeamGeometryModule>;
}

/**
 * 主窗口监听来自独立设置窗的启动光束事件。
 *
 * 注册监听时立即预热几何模块与主窗口坐标缓存并订阅窗口变化；事件到达且缓存就绪时同步投影并
 * 触发 `handlers.onTrigger`，仅缓存未就绪时走异步兜底。返回取消监听函数；非 Tauri 环境返回 undefined。
 */
export function listenToCrossWindowAiBeam(
  handlers: CrossWindowAiBeamHandlers,
  deps: CrossWindowBeamReceiverDeps = {},
): (() => void) | undefined {
  if (!isTauri()) return undefined;

  const now = deps.now ?? (() => Date.now());
  const readWindowBounds =
    deps.readWindowBounds ??
    (() => ({
      width: typeof window === "undefined" ? 0 : window.innerWidth,
      height: typeof window === "undefined" ? 0 : window.innerHeight,
    }));
  const loadGeometry = deps.loadGeometry ?? loadBeamGeometry;

  let disposed = false;
  let deduper: BeamEventDeduper | null = null;
  let disposeBeam: TauriUnlistenFn | undefined;
  let disposeCancel: TauriUnlistenFn | undefined;
  let loadedGeometry: AiBeamGeometryModule | null = null;
  let geometryLoading: Promise<AiBeamGeometryModule> | null = null;
  let receiverWindow: TauriWindow | null = null;
  let detachWatchers: (() => void) | null = null;

  const ensureGeometry = (): Promise<AiBeamGeometryModule> => {
    if (loadedGeometry) return Promise.resolve(loadedGeometry);
    if (!geometryLoading) {
      geometryLoading = loadGeometry()
        .then((module) => {
          loadedGeometry = module;
          return module;
        })
        .catch((error: unknown) => {
          geometryLoading = null;
          throw error;
        });
    }
    return geometryLoading;
  };

  const ensureReceiverWindow = (): TauriWindow | null => {
    if (receiverWindow) return receiverWindow;
    try {
      receiverWindow = getCurrentWindow();
      detachWatchers = attachGeometryWatchers(receiverGeometryCache, receiverWindow);
      void refreshGeometryCache(receiverGeometryCache, receiverWindow);
    } catch {
      receiverWindow = null;
    }
    return receiverWindow;
  };

  // 立即预热几何模块与主窗口自身坐标缓存，避免首个事件到达时才动态 import / 读 IPC。
  void ensureGeometry().catch(() => {
    // 接收端失败静默降级，不影响主窗口编辑。
  });
  ensureReceiverWindow();

  const deliverBeamEvent = (
    geometry: AiBeamGeometryModule,
    payload: AiActivationBeamEventPayload,
    targetGeometry: BeamWindowGeometry,
  ): void => {
    if (disposed) return;
    if (!deduper) deduper = geometry.createBeamEventDeduper(BEAM_EVENT_TTL_MS);
    const nowMs = now();
    if (!deduper.shouldAccept(payload.eventId, payload.emittedAt, nowMs)) return;
    const projected = geometry.projectCrossWindowOrigin({
      sourceInnerPhysX: payload.sourceInnerPhysX,
      sourceInnerPhysY: payload.sourceInnerPhysY,
      sourceScale: payload.sourceScale,
      sourceCssX: payload.sourceCssX,
      sourceCssY: payload.sourceCssY,
      targetInnerPhysX: targetGeometry.innerPhysX,
      targetInnerPhysY: targetGeometry.innerPhysY,
      targetScale: targetGeometry.scale,
    });
    if (!projected) return;
    const bounds = readWindowBounds();
    const clamped = geometry.clampOffRectOrigin(
      projected.x,
      projected.y,
      bounds.width,
      bounds.height,
      MAX_OFF_RECT_DISTANCE_PX,
    );
    const delayMs = geometry.computeCrossWindowDelayMs(clamped.externalDist, {
      emittedAt: payload.emittedAt,
      nowMs,
    });
    const receiveLagMs = Math.max(0, nowMs - payload.emittedAt);
    if (import.meta.env.DEV) {
      recordBeamEmittedAtDev(payload.eventId, payload.emittedAt);
      traceAiBeamDev({
        stage: "main_event_received",
        eventId: payload.eventId,
        sinceClickMs: receiveLagMs,
        receiveLagMs,
        delayMs,
      });
    }
    handlers.onTrigger({
      id: payload.eventId,
      originX: clamped.x,
      originY: clamped.y,
      intensity: payload.intensity,
      delayMs,
      receiveLagMs,
    });
  };

  const handleBeamEvent = (rawPayload: unknown): void => {
    if (disposed) return;
    const payload = normalizeBeamEventPayload(rawPayload);
    if (!payload) return;

    const geometry = loadedGeometry;
    const targetGeometry = receiverGeometryCache.value;
    if (geometry && targetGeometry) {
      // 同步快路径：缓存已就绪，收到事件当帧直接完成投影与延迟计算。
      deliverBeamEvent(geometry, payload, targetGeometry);
      return;
    }

    // 缓存尚未就绪才异步兜底；等待期间仍允许后续事件走已就绪的同步路径。
    void (async () => {
      try {
        const resolvedGeometry = geometry ?? (await ensureGeometry());
        if (disposed) return;
        let resolvedTarget = targetGeometry ?? receiverGeometryCache.value;
        if (!resolvedTarget) {
          const windowHandle = ensureReceiverWindow();
          if (!windowHandle) return;
          resolvedTarget =
            receiverGeometryCache.value ??
            (await (receiverGeometryCache.pending ??
              refreshGeometryCache(receiverGeometryCache, windowHandle)));
        }
        if (!resolvedTarget || disposed) return;
        deliverBeamEvent(resolvedGeometry, payload, resolvedTarget);
      } catch {
        // 接收端失败静默降级，不影响主窗口编辑。
      }
    })();
  };

  void (async () => {
    try {
      const beamListener = await listen<unknown>(AI_ACTIVATION_BEAM_EVENT, (event) => {
        handleBeamEvent(event.payload);
      });
      const cancelListener = await listen(AI_ACTIVATION_BEAM_CANCEL_EVENT, () => {
        if (!disposed) handlers.onCancel?.();
      });
      if (disposed) {
        safeUnlisten(beamListener);
        safeUnlisten(cancelListener);
        return;
      }
      disposeBeam = beamListener;
      disposeCancel = cancelListener;
    } catch {
      // 监听注册失败保持静默。
    }
  })();

  return () => {
    disposed = true;
    const beam = disposeBeam;
    const cancel = disposeCancel;
    disposeBeam = undefined;
    disposeCancel = undefined;
    safeUnlisten(beam);
    safeUnlisten(cancel);
    detachWatchers?.();
    detachWatchers = null;
    resetGeometryCache(receiverGeometryCache);
  };
}
