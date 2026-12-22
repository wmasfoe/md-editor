/**
 * @file ai-activation-beam.ts
 * @description 跨窗口 AI 引擎启动光晕：独立设置窗 → 主编辑窗的物理坐标投影与事件转发。
 *
 * 约定：
 * - 只有 `full`（0 → 1 首次点亮引擎）在独立设置窗触发时才会跨窗口广播；
 * - 发射端在拨动开关导致布局展开前同步读取开关中心 CSS 坐标，再异步读取窗口原点与缩放；
 * - 任何 Tauri API 失败都静默兜底，绝不阻塞设置开关；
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
import { safeUnlisten } from "./safe-unlisten";
import { isSettingsWindow } from "./settings-window";
import { MAIN_WINDOW_LABEL } from "./window-labels";

export const AI_ACTIVATION_BEAM_EVENT = "md-editor:ai-activation-beam";
export const AI_ACTIVATION_BEAM_CANCEL_EVENT = "md-editor:ai-activation-beam-cancel";

/** 主窗口接收端最大窗外距离（与 `BEAM_MAX_OFF_RECT_DISTANCE_PX` 一致）。 */
const MAX_OFF_RECT_DISTANCE_PX = 200;
/** 跨窗事件去重 / 过期 TTL（ms）。 */
const BEAM_EVENT_TTL_MS = 2000;

type AiBeamGeometryModule = typeof AiBeamModule;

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

/**
 * 独立设置窗向主窗口定向发送一次 AI 引擎启动光晕。
 *
 * 仅在 `intensity === "full"` 且当前处于 Tauri 独立设置窗时生效；
 * 开关坐标必须在任何展开布局变化前调用本函数同步读取。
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

  try {
    const windowHandle = getCurrentWindow();
    void Promise.all([windowHandle.innerPosition(), windowHandle.scaleFactor()])
      .then(([position, scale]) => {
        if (!Number.isFinite(scale) || scale <= 0) return;
        if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
        const payload: AiActivationBeamEventPayload = {
          eventId: createBeamEventId(),
          emittedAt: Date.now(),
          intensity,
          sourceInnerPhysX: position.x,
          sourceInnerPhysY: position.y,
          sourceScale: scale,
          sourceCssX,
          sourceCssY,
        };
        return emitTo(MAIN_WINDOW_LABEL, AI_ACTIVATION_BEAM_EVENT, payload);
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
 * 返回取消监听函数；非 Tauri 环境返回 `undefined`。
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
  let disposeBeam: (() => void | Promise<void>) | undefined;
  let disposeCancel: (() => void | Promise<void>) | undefined;

  const handleBeamEvent = async (rawPayload: unknown): Promise<void> => {
    if (disposed) return;
    const payload = normalizeBeamEventPayload(rawPayload);
    if (!payload) return;
    try {
      const geometry = await loadGeometry();
      if (!deduper) deduper = geometry.createBeamEventDeduper(BEAM_EVENT_TTL_MS);
      if (!deduper.shouldAccept(payload.eventId, payload.emittedAt, now())) return;
      const windowHandle = getCurrentWindow();
      const [position, scale] = await Promise.all([
        windowHandle.innerPosition(),
        windowHandle.scaleFactor(),
      ]);
      if (disposed) return;
      const projected = geometry.projectCrossWindowOrigin({
        sourceInnerPhysX: payload.sourceInnerPhysX,
        sourceInnerPhysY: payload.sourceInnerPhysY,
        sourceScale: payload.sourceScale,
        sourceCssX: payload.sourceCssX,
        sourceCssY: payload.sourceCssY,
        targetInnerPhysX: position.x,
        targetInnerPhysY: position.y,
        targetScale: scale,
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
        nowMs: now(),
      });
      handlers.onTrigger({
        id: payload.eventId,
        originX: clamped.x,
        originY: clamped.y,
        intensity: payload.intensity,
        delayMs,
      });
    } catch {
      // 接收端失败静默降级，不影响主窗口编辑。
    }
  };

  void (async () => {
    try {
      const beamListener = await listen<unknown>(AI_ACTIVATION_BEAM_EVENT, (event) => {
        void handleBeamEvent(event.payload);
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
  };
}
