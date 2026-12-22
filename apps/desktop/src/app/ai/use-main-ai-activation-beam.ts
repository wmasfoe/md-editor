/**
 * @file use-main-ai-activation-beam.ts
 * @description 主窗口侧 AI 引擎启动光晕接收钩子：懒加载跨窗与快照编排运行时，零启动包开销。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type {
  AiActivationBeamTrigger,
  BeamFirstFrameInfo,
  BeamPerfReport,
} from "@md-editor/app-ui/ai-beam";
import type { MainAiBeamListenerHandle } from "../../desktop/ai-beam-snapshot-orchestrator";

export interface MainAiActivationBeamState {
  readonly trigger: AiActivationBeamTrigger | null;
  readonly cancelToken: number;
  readonly contentRef: RefObject<HTMLDivElement | null>;
  readonly handleComplete: (triggerId: string) => void;
  readonly handleBackdropUpload?: (info: {
    readonly triggerId: string;
    readonly width: number;
    readonly height: number;
    readonly elapsedMs: number;
  }) => void;
  readonly handleContextLost?: (info: { readonly triggerId: string | null }) => void;
  readonly handleFirstFrame?: (info: BeamFirstFrameInfo & { readonly triggerId: string }) => void;
  readonly handlePerfReport?: (report: BeamPerfReport & { readonly triggerId: string }) => void;
}

export interface UseMainAiActivationBeamOptions {
  readonly themeMode?: string;
}

export function useMainAiActivationBeam(
  options: UseMainAiActivationBeamOptions = {},
): MainAiActivationBeamState {
  const [trigger, setTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cancelToken, setCancelToken] = useState(0);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const runtimeHandleRef = useRef<MainAiBeamListenerHandle | null>(null);
  const previousThemeRef = useRef(options.themeMode);

  if (previousThemeRef.current !== options.themeMode) {
    previousThemeRef.current = options.themeMode;
    runtimeHandleRef.current?.notifyThemeChanged();
  }

  useEffect(() => {
    let disposed = false;
    let handle: MainAiBeamListenerHandle | null = null;
    void import("../../desktop/ai-beam-snapshot-orchestrator")
      .then((module) => {
        if (disposed) return;
        handle = module.createMainAiBeamRuntime({
          onTrigger: (next) => {
            if (next === null) {
              setTrigger((current) => (current ? null : current));
              return;
            }
            setTrigger(next);
          },
          onCancel: () => setCancelToken((current) => current + 1),
        });
        runtimeHandleRef.current = handle;
      })
      .catch(() => {
        // 非 Tauri 或 chunk 加载失败时静默，不影响主窗口编辑。
      });

    return () => {
      disposed = true;
      runtimeHandleRef.current = null;
      handle?.dispose();
    };
  }, []);

  const handleComplete = useCallback((triggerId: string) => {
    runtimeHandleRef.current?.handleComplete(triggerId);
    setTrigger((current) => (current?.id === triggerId ? null : current));
  }, []);

  const devHandlers = useMemo(
    () =>
      import.meta.env.DEV
        ? {
            handleBackdropUpload: (info: {
              readonly triggerId: string;
              readonly width: number;
              readonly height: number;
              readonly elapsedMs: number;
            }) => {
              runtimeHandleRef.current?.handleBackdropUpload(info);
            },
            handleContextLost: (info: { readonly triggerId: string | null }) => {
              runtimeHandleRef.current?.handleContextLost(info);
            },
            handleFirstFrame: (info: BeamFirstFrameInfo & { readonly triggerId: string }) => {
              runtimeHandleRef.current?.handleFirstFrame(info);
            },
            handlePerfReport: (report: BeamPerfReport & { readonly triggerId: string }) => {
              runtimeHandleRef.current?.handlePerfReport(report);
            },
          }
        : {},
    [],
  );

  return {
    trigger,
    cancelToken,
    contentRef,
    handleComplete,
    ...devHandlers,
  };
}
