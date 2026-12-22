/**
 * @file use-ai-settings-beam.ts
 * @description AI 设置页的光晕编排：
 * - 0 → 1：在独立设置窗先同步 `emitTo` 通知主窗，再发起自身 70ms 预算原生抓帧（方案 B 纯 GPU 折射），
 *   超时/不可用/A-B 切换时无缝回退 SVG；
 * - 1 → 2：卡片内轻量呼应；
 * - 归零：柔和取消并作废在途抓帧。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type {
  AiActivationBeamRefractionMode,
  AiActivationBeamTrigger,
  BeamFirstFrameInfo,
  BeamPerfReport,
} from "@md-editor/app-ui/ai-beam";
import { isTauri } from "@tauri-apps/api/core";
import {
  emitCrossWindowAiBeam,
  emitCrossWindowAiBeamCancel,
  warmCrossWindowAiBeamSender,
} from "../../desktop/ai-activation-beam";
import type * as OrchestratorModuleNs from "../../desktop/ai-beam-snapshot-orchestrator";
import type { AiEngineId, AiEngineToggleSource } from "./ai-settings-beam-types";

type OrchestratorModule = typeof OrchestratorModuleNs;

const SETTINGS_SNAPSHOT_TIMEOUT_MS = 70;

export interface AiSettingsBeamToggleInput {
  readonly engine: AiEngineId;
  readonly enabled: boolean;
  readonly previousActiveCount: number;
  readonly nextActiveCount: number;
  readonly source: AiEngineToggleSource;
}

export interface AiSettingsBeamController {
  readonly fullTrigger: AiActivationBeamTrigger | null;
  readonly cloudTrigger: AiActivationBeamTrigger | null;
  readonly localTrigger: AiActivationBeamTrigger | null;
  readonly cancelToken: number;
  readonly refractionMode?: AiActivationBeamRefractionMode;
  readonly refractionTargetRef: RefObject<HTMLDivElement | null>;
  readonly notifyEngineToggle: (input: AiSettingsBeamToggleInput) => void;
  readonly handleFullComplete: (triggerId: string) => void;
  readonly handleCloudComplete: (triggerId: string) => void;
  readonly handleLocalComplete: (triggerId: string) => void;
  readonly clearCardTriggers: () => void;
  readonly handleFullBackdropUpload?: (info: {
    readonly triggerId: string;
    readonly width: number;
    readonly height: number;
    readonly elapsedMs: number;
  }) => void;
  readonly handleFullContextLost?: (info: { readonly triggerId: string | null }) => void;
  readonly handleFullFirstFrame?: (
    info: BeamFirstFrameInfo & { readonly triggerId: string },
  ) => void;
  readonly handleFullPerfReport?: (report: BeamPerfReport & { readonly triggerId: string }) => void;
}

function measureCenter(
  switchElement: HTMLElement | null,
  relativeTo: HTMLElement | null,
): { readonly x: number; readonly y: number } {
  if (!switchElement) return { x: 0, y: 0 };
  try {
    const rect = switchElement.getBoundingClientRect();
    const baseRect = relativeTo?.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 - (baseRect?.left ?? 0),
      y: rect.top + rect.height / 2 - (baseRect?.top ?? 0),
    };
  } catch {
    return { x: 0, y: 0 };
  }
}

function isMacosDesktopRuntime(): boolean {
  if (!isTauri() || typeof navigator === "undefined") return false;
  const platform = (navigator.platform || "").toLowerCase();
  const userAgent = (navigator.userAgent || "").toLowerCase();
  return platform.includes("mac") || userAgent.includes("mac");
}

function readWindowSettingsBeamMode(): "gpu-snapshot" | "svg-rgb" | "svg-single" {
  if (typeof window === "undefined") return "gpu-snapshot";
  const mode = window.__INKPOINT_SETTINGS_BEAM_MODE__;
  if (mode === "svg-rgb" || mode === "svg-single" || mode === "gpu-snapshot") {
    return mode;
  }
  return "gpu-snapshot";
}

function isWindowGpuSnapshotDisabled(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__);
}

export function useAiSettingsBeam(input: {
  readonly surface: "main" | "settings-window";
  readonly themeMode?: string;
}): AiSettingsBeamController {
  const { surface, themeMode } = input;
  const refractionTargetRef = useRef<HTMLDivElement | null>(null);
  const [fullTrigger, setFullTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cloudTrigger, setCloudTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [localTrigger, setLocalTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cancelToken, setCancelToken] = useState(0);
  const [refractionMode, setRefractionMode] = useState<AiActivationBeamRefractionMode>(() =>
    readWindowSettingsBeamMode() === "svg-single" ? "single" : "rgb",
  );
  const sequenceRef = useRef(0);
  const fullGenerationRef = useRef(0);
  const stateEpochRef = useRef(0);
  const emittedAtByTriggerRef = useRef<Map<string, number>>(new Map());
  const lastBackdropTokenRef = useRef<string | null>(null);
  const orchestratorRef = useRef<OrchestratorModule | null>(null);

  const releaseLastBackdropToken = useCallback(() => {
    if (!lastBackdropTokenRef.current) return;
    orchestratorRef.current?.releaseSettingsBeamBackdropToken(lastBackdropTokenRef.current);
    lastBackdropTokenRef.current = null;
  }, []);

  const previousThemeRef = useRef(themeMode);
  if (previousThemeRef.current !== themeMode) {
    previousThemeRef.current = themeMode;
    stateEpochRef.current += 1;
  }

  // 设置窗挂载即预热自身窗口几何缓存并预加载编排模块，确保 0→1 点击零冷启动延迟。
  useEffect(() => {
    if (surface !== "settings-window") return;
    let disposed = false;
    const stopWarm = warmCrossWindowAiBeamSender();

    const bumpStateEpoch = () => {
      stateEpochRef.current += 1;
    };
    if (typeof window !== "undefined") {
      window.addEventListener("resize", bumpStateEpoch, { passive: true });
      window.addEventListener("scroll", bumpStateEpoch, { capture: true, passive: true });
    }

    if (isTauri()) {
      void import("../../desktop/ai-beam-snapshot-orchestrator")
        .then((mod) => {
          if (!disposed) orchestratorRef.current = mod;
        })
        .catch(() => {
          // 加载失败时静默回退 SVG。
        });
    }

    return () => {
      disposed = true;
      fullGenerationRef.current += 1;
      releaseLastBackdropToken();
      stopWarm();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", bumpStateEpoch);
        window.removeEventListener("scroll", bumpStateEpoch, { capture: true });
      }
    };
  }, [releaseLastBackdropToken, surface]);

  const nextTriggerId = useCallback(() => {
    sequenceRef.current += 1;
    return `ai-settings-beam-${Date.now()}-${sequenceRef.current}`;
  }, []);

  const notifyEngineToggle = useCallback(
    ({
      engine,
      enabled,
      previousActiveCount,
      nextActiveCount,
      source,
    }: AiSettingsBeamToggleInput) => {
      if (!enabled) {
        // 关闭单个引擎时立即清空该卡片的残留 trigger，避免切走再切回时卸载重挂重播。
        if (engine === "cloud") setCloudTrigger(null);
        else setLocalTrigger(null);
        if (nextActiveCount === 0) {
          setCloudTrigger(null);
          setLocalTrigger(null);
          fullGenerationRef.current += 1;
          releaseLastBackdropToken();
          setCancelToken((current) => current + 1);
          if (surface === "settings-window") emitCrossWindowAiBeamCancel();
        }
        return;
      }

      if (previousActiveCount === 0) {
        // 0 → 1：同步读取开关中心（此时布局尚未展开），先同步发跨窗事件，再启动自身光束。
        const origin = measureCenter(source.switchElement, refractionTargetRef.current);
        const emittedAt = Date.now();
        const triggerId = nextTriggerId();
        emittedAtByTriggerRef.current.set(triggerId, emittedAt);
        releaseLastBackdropToken();

        if (surface === "settings-window") {
          emitCrossWindowAiBeam(source.switchElement, "full");
        }

        const beamMode = readWindowSettingsBeamMode();
        setRefractionMode(beamMode === "svg-single" ? "single" : "rgb");

        const shouldTryGpuSnapshot =
          surface === "settings-window" &&
          beamMode === "gpu-snapshot" &&
          !isWindowGpuSnapshotDisabled() &&
          isMacosDesktopRuntime();

        if (!shouldTryGpuSnapshot) {
          setFullTrigger({
            id: triggerId,
            originX: origin.x,
            originY: origin.y,
            intensity: "full",
          });
          return;
        }

        fullGenerationRef.current += 1;
        const generation = fullGenerationRef.current;
        const startEpoch = stateEpochRef.current;
        setFullTrigger((current) => (current ? null : current));

        void (async () => {
          let orchestrator = orchestratorRef.current;
          if (!orchestrator) {
            try {
              orchestrator = await import("../../desktop/ai-beam-snapshot-orchestrator");
              orchestratorRef.current = orchestrator;
            } catch {
              orchestrator = null;
            }
          }
          if (fullGenerationRef.current !== generation) return;

          const backdropToken = orchestrator
            ? await orchestrator.captureSettingsBeamBackdropToken({
                triggerId,
                emittedAt,
                timeoutMs: SETTINGS_SNAPSHOT_TIMEOUT_MS,
                isStale: () =>
                  fullGenerationRef.current !== generation || stateEpochRef.current !== startEpoch,
              })
            : null;
          if (fullGenerationRef.current !== generation) {
            orchestrator?.releaseSettingsBeamBackdropToken(backdropToken);
            return;
          }

          const finalToken = stateEpochRef.current === startEpoch ? backdropToken : null;
          if (!finalToken && backdropToken) {
            orchestrator?.releaseSettingsBeamBackdropToken(backdropToken);
          }
          lastBackdropTokenRef.current = finalToken;

          setFullTrigger({
            id: triggerId,
            originX: origin.x,
            originY: origin.y,
            intensity: "full",
            backdropToken: finalToken,
          });
        })();
        return;
      }

      // 1 → 2：只在刚点亮的卡片内部播放轻量呼应，不惊动主窗口。
      const origin = measureCenter(source.switchElement, source.cardElement);
      const trigger: AiActivationBeamTrigger = {
        id: nextTriggerId(),
        originX: origin.x,
        originY: origin.y,
        intensity: "subtle",
      };
      if (engine === "cloud") setCloudTrigger(trigger);
      else setLocalTrigger(trigger);
    },
    [nextTriggerId, releaseLastBackdropToken, surface],
  );

  const handleFullComplete = useCallback((triggerId: string) => {
    emittedAtByTriggerRef.current.delete(triggerId);
    setFullTrigger((current) => (current?.id === triggerId ? null : current));
  }, []);

  const handleCloudComplete = useCallback((triggerId: string) => {
    setCloudTrigger((current) => (current?.id === triggerId ? null : current));
  }, []);

  const handleLocalComplete = useCallback((triggerId: string) => {
    setLocalTrigger((current) => (current?.id === triggerId ? null : current));
  }, []);

  const clearCardTriggers = useCallback(() => {
    setCloudTrigger(null);
    setLocalTrigger(null);
  }, []);

  const handleFullBackdropUpload = useCallback(
    (info: {
      readonly triggerId: string;
      readonly width: number;
      readonly height: number;
      readonly elapsedMs: number;
    }) => {
      if (!import.meta.env.DEV || surface !== "settings-window") return;
      orchestratorRef.current?.traceSettingsBeamBackdropUploadDev({
        triggerId: info.triggerId,
        emittedAt: emittedAtByTriggerRef.current.get(info.triggerId),
        width: info.width,
        height: info.height,
        elapsedMs: info.elapsedMs,
      });
    },
    [surface],
  );

  const handleFullContextLost = useCallback(
    (info: { readonly triggerId: string | null }) => {
      if (!import.meta.env.DEV || surface !== "settings-window") return;
      orchestratorRef.current?.traceSettingsBeamContextLostDev({
        triggerId: info.triggerId,
        emittedAt: info.triggerId ? emittedAtByTriggerRef.current.get(info.triggerId) : undefined,
      });
    },
    [surface],
  );

  const handleFullFirstFrame = useCallback(
    (info: BeamFirstFrameInfo & { readonly triggerId: string }) => {
      if (!import.meta.env.DEV || surface !== "settings-window") return;
      orchestratorRef.current?.traceSettingsBeamFirstFrameDev({
        triggerId: info.triggerId,
        emittedAt: emittedAtByTriggerRef.current.get(info.triggerId),
        backend: info.refractionBackend,
        drawMs: info.drawMs,
      });
    },
    [surface],
  );

  const handleFullPerfReport = useCallback(
    (report: BeamPerfReport & { readonly triggerId: string }) => {
      if (!import.meta.env.DEV || surface !== "settings-window") return;
      orchestratorRef.current?.traceSettingsBeamPerfReportDev({
        report,
        emittedAt: emittedAtByTriggerRef.current.get(report.triggerId),
      });
    },
    [surface],
  );

  return {
    fullTrigger,
    cloudTrigger,
    localTrigger,
    cancelToken,
    refractionMode,
    refractionTargetRef,
    notifyEngineToggle,
    handleFullComplete,
    handleCloudComplete,
    handleLocalComplete,
    clearCardTriggers,
    handleFullBackdropUpload,
    handleFullContextLost,
    handleFullFirstFrame,
    handleFullPerfReport,
  };
}
