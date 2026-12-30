"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { usePrefersReducedMotion, type LocalScrollMode } from "./use-local-scroll";

/** 滚入可见比例达到该阈值后开始停顿计时。 */
export const AUTO_WIPE_VISIBLE_RATIO = 0.55;
/** 首次滚入时让读者看清源码的停顿时长（ms）。 */
export const AUTO_WIPE_DWELL_MS = 280;
/** 自动一次性扫幕时长（ms），对应 cubic-bezier(0.32, 0.72, 0, 1)。 */
export const AUTO_WIPE_DURATION_MS = 560;
/** 手动点击顶栏按钮往返扫幕时长（ms），对应 cubic-bezier(0.22, 1, 0.36, 1)。 */
export const MANUAL_WIPE_DURATION_MS = 380;

const OBSERVER_THRESHOLDS = [0, 0.15, 0.35, 0.5, AUTO_WIPE_VISIBLE_RATIO, 0.65, 0.8, 1];

export type WipeOrigin = "auto" | "manual";

export interface AutoWipeDecisionInput {
  readonly intersectionRatio: number;
  readonly reducedMotion: boolean;
  readonly interrupted: boolean;
  readonly autoPlayed: boolean;
}

/** 判定当前观测样本是否满足启动 280ms 停顿计时的条件。 */
export function shouldArmAutoWipe({
  intersectionRatio,
  reducedMotion,
  interrupted,
  autoPlayed,
}: AutoWipeDecisionInput): boolean {
  return (
    !reducedMotion && !interrupted && !autoPlayed && intersectionRatio >= AUTO_WIPE_VISIBLE_RATIO
  );
}

/** 解析当前模式与动效偏好下的初始模式（减弱动效直接展示排版且不自动播放）。 */
export function initialWipeMode(reducedMotion: boolean): LocalScrollMode {
  return reducedMotion ? "preview" : "source";
}

/** 查找文档中首个普通正文段落的字符起点，用于移开首行标题光标而不暴露 `#`。 */
export function findFirstPlainProseOffset(markdown: string): number {
  let offset = 0;
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !/^(?:#{1,6}\s|>|[-*+]\s|\d+\.\s|```|~~~|<|:::)/u.test(trimmed)) {
      return offset;
    }
    offset += line.length + 1;
  }
  return markdown.length;
}

export interface UseAutoWipeResult {
  readonly mode: LocalScrollMode;
  readonly animating: boolean;
  readonly animationKey: number;
  readonly origin: WipeOrigin;
  readonly autoPlayed: boolean;
  readonly isVisible: boolean;
  readonly selectManual: (next: LocalScrollMode) => void;
  readonly interrupt: () => void;
}

/**
 * 自然流式滚入一次性扫幕控制器：
 * - 正常动效初始展示源码态，可见比例 ≥ 55% 后停顿 280ms，一次性 560ms 左→右扫至排版态；
 * - 完成后稳定停在排版态，回滚不再自动倒切；
 * - 等待或扫幕期任何用户交互（点击按钮、切示例、聚焦/点击正文、内滚）立即打断；
 * - 手动往返切换采用 380ms 平滑扫幕；prefers-reduced-motion: reduce 默认排版且 0ms 瞬切。
 */
export function useAutoWipe(
  rootRef: RefObject<HTMLDivElement | null>,
  editorReady = true,
): UseAutoWipeResult {
  const reducedMotion = usePrefersReducedMotion();
  const [mode, setMode] = useState<LocalScrollMode>("source");
  const [animating, setAnimating] = useState(false);
  const [animationKey, setAnimationKey] = useState(0);
  const [origin, setOrigin] = useState<WipeOrigin>("auto");
  const [autoPlayed, setAutoPlayed] = useState(false);
  const [isVisible, setIsVisible] = useState(false);

  const modeRef = useRef<LocalScrollMode>(mode);
  const reducedMotionRef = useRef(reducedMotion);
  const editorReadyRef = useRef(editorReady);
  const visibleRatioRef = useRef(0);
  const interruptedRef = useRef(false);
  const autoPlayedRef = useRef(false);
  const originRef = useRef<WipeOrigin>("auto");
  const dwellTimerRef = useRef<number>(0);
  const animTimerRef = useRef<number>(0);

  modeRef.current = mode;
  reducedMotionRef.current = reducedMotion;
  editorReadyRef.current = editorReady;

  const clearDwellTimer = useCallback(() => {
    if (dwellTimerRef.current) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = 0;
    }
  }, []);

  const clearAnimTimer = useCallback(() => {
    if (animTimerRef.current) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = 0;
    }
  }, []);

  // 减弱动效实时同步：开启时立即收尾并默认展示排版态。
  useEffect(() => {
    if (!reducedMotion) return;
    clearDwellTimer();
    clearAnimTimer();
    setAnimating(false);
    if (!interruptedRef.current && !autoPlayedRef.current && modeRef.current !== "preview") {
      modeRef.current = "preview";
      setMode("preview");
    }
  }, [clearAnimTimer, clearDwellTimer, reducedMotion]);

  const interrupt = useCallback(() => {
    interruptedRef.current = true;
    clearDwellTimer();
    if (animTimerRef.current && originRef.current === "auto") {
      clearAnimTimer();
      setAnimating(false);
    }
  }, [clearAnimTimer, clearDwellTimer]);

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      interruptedRef.current = true;
      clearDwellTimer();
      clearAnimTimer();

      if (modeRef.current === next) {
        setAnimating(false);
        return;
      }

      originRef.current = "manual";
      setOrigin("manual");
      modeRef.current = next;
      setMode(next);

      if (reducedMotionRef.current) {
        setAnimating(false);
        return;
      }

      setAnimationKey((prev) => prev + 1);
      setAnimating(true);
      animTimerRef.current = window.setTimeout(() => {
        animTimerRef.current = 0;
        setAnimating(false);
      }, MANUAL_WIPE_DURATION_MS);
    },
    [clearAnimTimer, clearDwellTimer],
  );

  const armIfEligible = useCallback(() => {
    const root = rootRef.current;
    if (!root || !editorReadyRef.current) return;
    if (
      shouldArmAutoWipe({
        intersectionRatio: visibleRatioRef.current,
        reducedMotion: reducedMotionRef.current,
        interrupted: interruptedRef.current,
        autoPlayed: autoPlayedRef.current,
      })
    ) {
      if (!dwellTimerRef.current) {
        dwellTimerRef.current = window.setTimeout(() => {
          dwellTimerRef.current = 0;
          if (
            reducedMotionRef.current ||
            interruptedRef.current ||
            autoPlayedRef.current ||
            root.contains(document.activeElement)
          ) {
            return;
          }
          autoPlayedRef.current = true;
          originRef.current = "auto";
          setAutoPlayed(true);
          setOrigin("auto");
          modeRef.current = "preview";
          setMode("preview");
          setAnimationKey((prev) => prev + 1);
          setAnimating(true);
          animTimerRef.current = window.setTimeout(() => {
            animTimerRef.current = 0;
            setAnimating(false);
          }, AUTO_WIPE_DURATION_MS);
        }, AUTO_WIPE_DWELL_MS);
      }
    } else if (visibleRatioRef.current < AUTO_WIPE_VISIBLE_RATIO) {
      clearDwellTimer();
    }
  }, [clearDwellTimer, rootRef]);

  // 编辑器异步挂载完成后若已达到可见阈值，再启动 280ms 源码停顿计时。
  useEffect(() => {
    if (editorReady) armIfEligible();
  }, [armIfEligible, editorReady]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        visibleRatioRef.current = entry.intersectionRatio;
        setIsVisible(entry.isIntersecting && entry.intersectionRatio >= 0.35);
        armIfEligible();
      },
      { threshold: OBSERVER_THRESHOLDS },
    );

    observer.observe(root);
    return () => {
      observer.disconnect();
      clearDwellTimer();
      clearAnimTimer();
    };
  }, [armIfEligible, clearAnimTimer, clearDwellTimer, rootRef]);

  return {
    mode,
    animating,
    animationKey,
    origin,
    autoPlayed,
    isVisible,
    selectManual,
    interrupt,
  };
}
