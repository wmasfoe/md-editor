/**
 * @file ai-beam-snapshot-orchestrator.ts
 * @description 主窗口与独立设置窗共用的 AI 光晕抓帧编排与 DEV 时序探针（懒加载分包，不进首屏 boot chunk）。
 *
 * 像素缓冲通过 `@md-editor/app-ui/ai-beam` 的 `storeBeamBackdrop` 保存在模块私有单槽 store 中，
 * React state/props 只传递轻量字符串 `backdropToken`，彻底杜绝大 `Uint8Array` 进入 React fiber。
 */

import {
  releaseBeamBackdrop,
  storeBeamBackdrop,
  type AiActivationBeamRefractionMode,
  type AiActivationBeamTrigger,
  type BeamFirstFrameInfo,
  type BeamPerfReport,
} from "@md-editor/app-ui/ai-beam";
import { listenToCrossWindowAiBeam } from "./ai-activation-beam";
import { clearBeamEmittedAtDev, readBeamSinceClickMsDev, traceAiBeamDev } from "./ai-beam-trace";
import {
  WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH,
  captureSelfWebviewSnapshot,
  isGpuBeamSnapshotDisabled,
  isMacosWebviewSnapshotSupported,
} from "./webview-snapshot";

function nowPerfMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

export interface MainAiBeamListenerHandle {
  readonly notifyThemeChanged: () => void;
  readonly handleBackdropUpload: (info: {
    readonly triggerId: string;
    readonly width: number;
    readonly height: number;
    readonly elapsedMs: number;
  }) => void;
  readonly handleContextLost: (info: { readonly triggerId: string | null }) => void;
  readonly handleComplete: (triggerId: string) => void;
  readonly handleFirstFrame: (info: BeamFirstFrameInfo & { readonly triggerId: string }) => void;
  readonly handlePerfReport: (report: BeamPerfReport & { readonly triggerId: string }) => void;
  readonly dispose: () => void;
}

export function createMainAiBeamRuntime(handlers: {
  readonly onTrigger: (trigger: AiActivationBeamTrigger | null) => void;
  readonly onCancel: () => void;
}): MainAiBeamListenerHandle {
  let disposed = false;
  let playbackGeneration = 0;
  let stateEpoch = 0;
  let pendingToken: string | null = null;

  const clearPendingToken = () => {
    if (pendingToken) {
      releaseBeamBackdrop(pendingToken);
      pendingToken = null;
    }
  };

  const bumpStateEpoch = () => {
    stateEpoch += 1;
  };
  if (typeof window !== "undefined") {
    window.addEventListener("resize", bumpStateEpoch, { passive: true });
    window.addEventListener("scroll", bumpStateEpoch, { capture: true, passive: true });
  }

  const stopListen = listenToCrossWindowAiBeam({
    onTrigger: (next) => {
      playbackGeneration += 1;
      const generation = playbackGeneration;
      const startEpoch = stateEpoch;
      clearPendingToken();

      // 新触发或抓帧开始前，先清空旧光晕与显存纹理。
      handlers.onTrigger(null);

      if (next.intensity !== "full") {
        handlers.onTrigger(next);
        return;
      }

      if (isGpuBeamSnapshotDisabled() || !isMacosWebviewSnapshotSupported()) {
        handlers.onTrigger({ ...next, backdropToken: null });
        return;
      }

      const captureStartedAt = nowPerfMs();
      const rawDelayMs = Number.isFinite(next.delayMs) ? Math.max(0, next.delayMs ?? 0) : 0;
      const timeoutMs = Math.max(80, Math.min(140, Math.round(rawDelayMs + 45)));

      void captureSelfWebviewSnapshot({
        maxPixelWidth: WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH,
        timeoutMs,
        isStale: () => disposed || playbackGeneration !== generation || stateEpoch !== startEpoch,
      }).then((result) => {
        if (disposed || playbackGeneration !== generation) return;

        const elapsedCaptureMs = Math.max(0, nowPerfMs() - captureStartedAt);
        const remainingDelayMs = Math.max(0, rawDelayMs - elapsedCaptureMs);
        const stateChanged = stateEpoch !== startEpoch;
        const backdrop = !stateChanged ? result.backdrop : null;
        const fallbackReason = stateChanged ? "state-changed" : result.reason;
        const backdropToken = backdrop ? storeBeamBackdrop(backdrop, "main") : null;
        pendingToken = backdropToken;

        if (import.meta.env.DEV) {
          traceAiBeamDev({
            stage: "main_snapshot_done",
            eventId: next.id,
            sinceClickMs: readBeamSinceClickMsDev(next.id),
            elapsedMs: result.durationMs,
            width: backdrop?.width,
            height: backdrop?.height,
            backend: backdropToken ? "gpu-backdrop" : `svg-rgb:${fallbackReason}`,
            delayMs: remainingDelayMs,
          });
        }

        handlers.onTrigger({
          ...next,
          delayMs: remainingDelayMs,
          backdropToken,
        });
      });
    },
    onCancel: () => {
      playbackGeneration += 1;
      clearPendingToken();
      handlers.onCancel();
    },
  });

  return {
    notifyThemeChanged: bumpStateEpoch,
    handleBackdropUpload: (info) => {
      if (!import.meta.env.DEV) return;
      traceAiBeamDev({
        stage: "backdrop_upload_done",
        eventId: info.triggerId,
        sinceClickMs: readBeamSinceClickMsDev(info.triggerId),
        elapsedMs: info.elapsedMs,
        width: info.width,
        height: info.height,
        backend: "gpu-backdrop",
      });
    },
    handleContextLost: (info) => {
      if (!import.meta.env.DEV) return;
      traceAiBeamDev({
        stage: "webgl_context_lost",
        eventId: info.triggerId ?? undefined,
        sinceClickMs: info.triggerId ? readBeamSinceClickMsDev(info.triggerId) : undefined,
      });
    },
    handleComplete: (triggerId: string) => {
      clearBeamEmittedAtDev(triggerId);
    },
    handleFirstFrame: (info) => {
      if (!import.meta.env.DEV) return;
      traceAiBeamDev({
        stage: "main_first_frame",
        eventId: info.triggerId,
        sinceClickMs: readBeamSinceClickMsDev(info.triggerId),
        drawMs: info.drawMs,
        backend: info.refractionBackend,
      });
    },
    handlePerfReport: (report) => {
      if (!import.meta.env.DEV) return;
      traceAiBeamDev({
        stage: "beam_done",
        eventId: report.triggerId,
        sinceClickMs: readBeamSinceClickMsDev(report.triggerId),
        backend: report.refractionBackend,
        receiveLagMs: report.receiveLagMs,
        delayMs: report.delayMs,
        nextRafMs: report.nextRafMs,
        totalFrames: report.totalFrames,
        waveFrames: report.waveFrames,
        waveP95Ms: report.waveP95Ms,
        waveMaxMs: report.waveMaxMs,
        tailP95Ms: report.tailP95Ms,
      });
    },
    dispose: () => {
      disposed = true;
      playbackGeneration += 1;
      clearPendingToken();
      stopListen?.();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", bumpStateEpoch);
        window.removeEventListener("scroll", bumpStateEpoch, { capture: true });
      }
    },
  };
}

export const SETTINGS_SNAPSHOT_TIMEOUT_MS = 70;

export function readWindowSettingsBeamMode(): "gpu-snapshot" | "svg-rgb" | "svg-single" {
  if (typeof window === "undefined") return "gpu-snapshot";
  const mode = window.__INKPOINT_SETTINGS_BEAM_MODE__;
  if (mode === "svg-rgb" || mode === "svg-single" || mode === "gpu-snapshot") {
    return mode;
  }
  return "gpu-snapshot";
}

export function launchSettingsFullBeam(input: {
  readonly triggerId: string;
  readonly emittedAt: number;
  readonly originX: number;
  readonly originY: number;
  readonly isCancelled: () => boolean;
  readonly hasStateChanged: () => boolean;
  readonly onRefractionMode: (mode: AiActivationBeamRefractionMode) => void;
  readonly onBeforeSnapshot: () => void;
  readonly onTokenIssued: (token: string | null) => void;
  readonly onReady: (trigger: AiActivationBeamTrigger) => void;
}): void {
  const beamMode = readWindowSettingsBeamMode();
  input.onRefractionMode(beamMode === "svg-single" ? "single" : "rgb");

  const shouldTryGpuSnapshot =
    beamMode === "gpu-snapshot" &&
    !isGpuBeamSnapshotDisabled() &&
    isMacosWebviewSnapshotSupported();

  if (!shouldTryGpuSnapshot) {
    input.onReady({
      id: input.triggerId,
      originX: input.originX,
      originY: input.originY,
      intensity: "full",
    });
    return;
  }

  input.onBeforeSnapshot();

  void captureSettingsBeamBackdropToken({
    triggerId: input.triggerId,
    emittedAt: input.emittedAt,
    timeoutMs: SETTINGS_SNAPSHOT_TIMEOUT_MS,
    isStale: () => input.isCancelled() || input.hasStateChanged(),
  }).then((backdropToken) => {
    if (input.isCancelled()) {
      releaseBeamBackdrop(backdropToken);
      return;
    }
    const finalToken = input.hasStateChanged() ? null : backdropToken;
    if (!finalToken && backdropToken) {
      releaseBeamBackdrop(backdropToken);
    }
    input.onTokenIssued(finalToken);
    input.onReady({
      id: input.triggerId,
      originX: input.originX,
      originY: input.originY,
      intensity: "full",
      backdropToken: finalToken,
    });
  });
}

export async function captureSettingsBeamBackdropToken(options: {
  readonly triggerId: string;
  readonly emittedAt: number;
  readonly timeoutMs: number;
  readonly isStale: () => boolean;
}): Promise<string | null> {
  if (isGpuBeamSnapshotDisabled() || !isMacosWebviewSnapshotSupported()) {
    return null;
  }

  const result = await captureSelfWebviewSnapshot({
    maxPixelWidth: WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH,
    timeoutMs: options.timeoutMs,
    isStale: options.isStale,
  });

  if (options.isStale()) return null;

  const backdropToken = result.backdrop ? storeBeamBackdrop(result.backdrop, "settings") : null;

  if (import.meta.env.DEV) {
    traceAiBeamDev({
      stage: "settings_snapshot_done",
      eventId: options.triggerId,
      sinceClickMs: Math.max(0, Date.now() - options.emittedAt),
      elapsedMs: result.durationMs,
      width: result.backdrop?.width,
      height: result.backdrop?.height,
      backend: backdropToken ? "gpu-backdrop" : `svg-rgb:${result.reason}`,
    });
  }

  return backdropToken;
}

export function releaseSettingsBeamBackdropToken(token: string | null | undefined): void {
  releaseBeamBackdrop(token);
}

export function traceSettingsBeamBackdropUploadDev(input: {
  readonly triggerId: string;
  readonly emittedAt: number | undefined;
  readonly width: number;
  readonly height: number;
  readonly elapsedMs: number;
}): void {
  if (!import.meta.env.DEV) return;
  traceAiBeamDev({
    stage: "backdrop_upload_done",
    eventId: input.triggerId,
    sinceClickMs:
      input.emittedAt !== undefined ? Math.max(0, Date.now() - input.emittedAt) : undefined,
    elapsedMs: input.elapsedMs,
    width: input.width,
    height: input.height,
    backend: "gpu-backdrop",
  });
}

export function traceSettingsBeamContextLostDev(input: {
  readonly triggerId: string | null;
  readonly emittedAt: number | undefined;
}): void {
  if (!import.meta.env.DEV) return;
  traceAiBeamDev({
    stage: "webgl_context_lost",
    eventId: input.triggerId ?? undefined,
    sinceClickMs:
      input.emittedAt !== undefined ? Math.max(0, Date.now() - input.emittedAt) : undefined,
  });
}

export function traceSettingsBeamFirstFrameDev(input: {
  readonly triggerId: string;
  readonly emittedAt: number | undefined;
  readonly backend: string;
  readonly drawMs: number;
}): void {
  if (!import.meta.env.DEV) return;
  traceAiBeamDev({
    stage: "settings_first_frame",
    eventId: input.triggerId,
    sinceClickMs:
      input.emittedAt !== undefined ? Math.max(0, Date.now() - input.emittedAt) : undefined,
    drawMs: input.drawMs,
    backend: input.backend,
  });
}

export function traceSettingsBeamPerfReportDev(input: {
  readonly report: BeamPerfReport & { readonly triggerId: string };
  readonly emittedAt: number | undefined;
}): void {
  if (!import.meta.env.DEV) return;
  traceAiBeamDev({
    stage: "beam_done",
    eventId: input.report.triggerId,
    sinceClickMs:
      input.emittedAt !== undefined ? Math.max(0, Date.now() - input.emittedAt) : undefined,
    backend: input.report.refractionBackend,
    receiveLagMs: input.report.receiveLagMs,
    delayMs: input.report.delayMs,
    nextRafMs: input.report.nextRafMs,
    totalFrames: input.report.totalFrames,
    waveFrames: input.report.waveFrames,
    waveP95Ms: input.report.waveP95Ms,
    waveMaxMs: input.report.waveMaxMs,
    tailP95Ms: input.report.tailP95Ms,
  });
}
