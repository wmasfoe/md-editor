/**
 * @file use-main-ai-activation-beam.ts
 * @description 主窗口侧 AI 引擎启动光晕接收钩子：读取跨窗事件并暴露触发状态与内容层 ref。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";

export interface MainAiActivationBeamState {
  readonly trigger: AiActivationBeamTrigger | null;
  readonly cancelToken: number;
  readonly contentRef: RefObject<HTMLDivElement | null>;
  readonly handleComplete: (triggerId: string) => void;
}

export function useMainAiActivationBeam(): MainAiActivationBeamState {
  const [trigger, setTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cancelToken, setCancelToken] = useState(0);
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let disposed = false;
    void import("../../desktop/ai-activation-beam")
      .then((module) => {
        if (disposed) return;
        stop = module.listenToCrossWindowAiBeam({
          onTrigger: (next) => setTrigger(next),
          onCancel: () => setCancelToken((current) => current + 1),
        });
      })
      .catch(() => {
        // 非 Tauri 或 chunk 加载失败时静默，不影响主窗口编辑。
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  const handleComplete = useCallback((triggerId: string) => {
    setTrigger((current) => (current?.id === triggerId ? null : current));
  }, []);

  return { trigger, cancelToken, contentRef, handleComplete };
}
