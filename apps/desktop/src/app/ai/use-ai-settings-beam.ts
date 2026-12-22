/**
 * @file use-ai-settings-beam.ts
 * @description AI 设置页的光晕编排：0 → 1 顶层全屏强度 + 跨窗广播；1 → 2 卡片内轻量呼应；归零柔和取消。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";
import {
  emitCrossWindowAiBeam,
  emitCrossWindowAiBeamCancel,
  warmCrossWindowAiBeamSender,
} from "../../desktop/ai-activation-beam";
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
  readonly refractionTargetRef: RefObject<HTMLDivElement | null>;
  readonly notifyEngineToggle: (input: AiSettingsBeamToggleInput) => void;
  readonly handleFullComplete: (triggerId: string) => void;
  readonly handleCloudComplete: (triggerId: string) => void;
  readonly handleLocalComplete: (triggerId: string) => void;
  readonly clearCardTriggers: () => void;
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
}): AiSettingsBeamController {
  const { surface } = input;
  const refractionTargetRef = useRef<HTMLDivElement | null>(null);
  const [fullTrigger, setFullTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cloudTrigger, setCloudTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [localTrigger, setLocalTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [cancelToken, setCancelToken] = useState(0);
  const sequenceRef = useRef(0);

  // 设置窗挂载即预热自身窗口几何缓存并监听位移/缩放/尺寸变化，保证 0→1 点击时零 await 发射。
  useEffect(() => {
    if (surface !== "settings-window") return;
    return warmCrossWindowAiBeamSender();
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
          setCancelToken((current) => current + 1);
          if (surface === "settings-window") emitCrossWindowAiBeamCancel();
        }
        return;
      }

      if (previousActiveCount === 0) {
        // 0 → 1：同步读取开关中心（此时布局尚未展开），先发跨窗事件再启动本地全屏光束。
        const origin = measureCenter(source.switchElement, refractionTargetRef.current);
        if (surface === "settings-window") {
          emitCrossWindowAiBeam(source.switchElement, "full");
        }
        setFullTrigger({
          id: nextTriggerId(),
          originX: origin.x,
          originY: origin.y,
          intensity: "full",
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

  return {
    fullTrigger,
    cloudTrigger,
    localTrigger,
    cancelToken,
    refractionTargetRef,
    notifyEngineToggle,
    handleFullComplete,
    handleCloudComplete,
    handleLocalComplete,
    clearCardTriggers,
  };
}
