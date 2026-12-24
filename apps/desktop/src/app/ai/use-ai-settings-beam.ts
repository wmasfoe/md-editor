/**
 * @file use-ai-settings-beam.ts
 * @description AI 设置页的光晕编排：
 * - 0 → 1：在独立设置窗先同步 `emitTo` 通知主窗，再发起自身 70ms 预算原生抓帧（方案 B 纯 GPU 折射），
 *   超时/不可用/A-B 切换时无缝回退 SVG；
 * - 1 → 2：卡片内轻量呼应；
 * - 归零：柔和取消并作废在途抓帧。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type {
  AiActivationBeamRefractionMode,
  AiActivationBeamTrigger,
  BeamFirstFrameInfo,
  BeamPerfReport,
} from "@md-editor/app-ui/ai-beam";
import { isTauri } from "@tauri-apps/api/core";
import { playOperationSound } from "@md-editor/app-ui/sound";
import { triggerActivationHaptic } from "../haptic/activation-haptic";
import {
  emitCrossWindowAiBeam,
  emitCrossWindowAiBeamCancel,
  warmCrossWindowAiBeamSender,
} from "../../desktop/ai-activation-beam";
import type { SettingsAiBeamRuntimeHandle } from "../../desktop/ai-beam-snapshot-orchestrator";
import type { AiEngineId, AiEngineToggleSource } from "./ai-settings-beam-types";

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
  const [refractionMode, setRefractionMode] = useState<AiActivationBeamRefractionMode>("rgb");
  const sequenceRef = useRef(0);
  const launchSeqRef = useRef(0);
  const runtimeRef = useRef<SettingsAiBeamRuntimeHandle | null>(null);

  const previousThemeRef = useRef(themeMode);
  if (previousThemeRef.current !== themeMode) {
    previousThemeRef.current = themeMode;
    runtimeRef.current?.notifyThemeChanged();
  }

  // 设置窗挂载即预热自身窗口几何缓存并预加载编排运行时，确保 0→1 点击零冷启动延迟。
  useEffect(() => {
    if (surface !== "settings-window") return;
    let disposed = false;
    const stopWarm = warmCrossWindowAiBeamSender();
    let handle: SettingsAiBeamRuntimeHandle | null = null;

    if (isTauri()) {
      void import("../../desktop/ai-beam-snapshot-orchestrator")
        .then((mod) => {
          if (disposed) return;
          handle = mod.createSettingsBeamRuntime({
            onRefractionMode: setRefractionMode,
            onFullTrigger: (next) => {
              if (next === null) {
                setFullTrigger((current) => (current ? null : current));
                return;
              }
              setFullTrigger(next);
            },
          });
          runtimeRef.current = handle;
        })
        .catch(() => {
          // 加载失败时静默回退 SVG。
        });
    }

    return () => {
      disposed = true;
      launchSeqRef.current += 1;
      runtimeRef.current = null;
      handle?.dispose();
      stopWarm();
    };
  }, [surface]);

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
          launchSeqRef.current += 1;
          runtimeRef.current?.cancel();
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

        // 与光晕动作共用 triggerId 去重；只在发起窗、仅 0 → 1 且真正开启时响一次。
        // 声音与触感不依赖光晕渲染/GPU 抓帧/动画是否可用。
        playOperationSound("soft-thump", { actionId: triggerId });
        if (source.trustedPointerClick === true) {
          triggerActivationHaptic({
            actionId: triggerId,
            trustedPointerClick: true,
          });
        }

        if (surface === "settings-window") {
          emitCrossWindowAiBeam(source.switchElement, "full");
        }

        if (surface !== "settings-window" || !isTauri()) {
          setFullTrigger({
            id: triggerId,
            originX: origin.x,
            originY: origin.y,
            intensity: "full",
          });
          return;
        }

        launchSeqRef.current += 1;
        const launchSeq = launchSeqRef.current;
        const payload = { triggerId, emittedAt, originX: origin.x, originY: origin.y };

        if (runtimeRef.current) {
          runtimeRef.current.startFullBeam(payload);
          return;
        }

        setFullTrigger((current) => (current ? null : current));
        void import("../../desktop/ai-beam-snapshot-orchestrator")
          .then((mod) => {
            if (launchSeqRef.current !== launchSeq) return;
            const runtime =
              runtimeRef.current ??
              mod.createSettingsBeamRuntime({
                onRefractionMode: setRefractionMode,
                onFullTrigger: (next) => {
                  if (next === null) {
                    setFullTrigger((current) => (current ? null : current));
                    return;
                  }
                  setFullTrigger(next);
                },
              });
            runtimeRef.current = runtime;
            runtime.startFullBeam(payload);
          })
          .catch(() => {
            if (launchSeqRef.current !== launchSeq) return;
            setFullTrigger({
              id: triggerId,
              originX: origin.x,
              originY: origin.y,
              intensity: "full",
            });
          });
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
    [nextTriggerId, surface],
  );

  const handleFullComplete = useCallback((triggerId: string) => {
    runtimeRef.current?.clearEmittedAt(triggerId);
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

  const devHandlers = useMemo(
    () =>
      import.meta.env.DEV
        ? {
            handleFullBackdropUpload: (info: {
              readonly triggerId: string;
              readonly width: number;
              readonly height: number;
              readonly elapsedMs: number;
            }) => {
              runtimeRef.current?.traceBackdropUpload(info);
            },
            handleFullContextLost: (info: { readonly triggerId: string | null }) => {
              runtimeRef.current?.traceContextLost(info);
            },
            handleFullFirstFrame: (info: BeamFirstFrameInfo & { readonly triggerId: string }) => {
              runtimeRef.current?.traceFirstFrame(info);
            },
            handleFullPerfReport: (report: BeamPerfReport & { readonly triggerId: string }) => {
              runtimeRef.current?.tracePerfReport(report);
            },
          }
        : {},
    [],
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
    ...devHandlers,
  };
}
