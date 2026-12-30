"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  clamp,
  isElementOutOfView,
  stickyScrollProgress,
  type LocalScrollMode,
} from "./use-local-scroll";

/** 桌面端允许粘滞滚动幕布的媒体查询条件。 */
export const WIPE_DESKTOP_MEDIA =
  "(min-width: 768px) and (min-height: 620px) and (pointer: fine) and (prefers-reduced-motion: no-preference)";

export const WIPE_HOLD_START = 0.08;
export const WIPE_HOLD_END = 0.86;
export const WIPE_PREVIEW_THRESHOLD = 99.5;
export const WIPE_SOURCE_THRESHOLD = 0.5;

/** #features 与 #mdx 桌面端初始幕布位置（左=排版/效果，右=源码）。 */
export const WRITING_WIPE_START = 26;
export const WRITING_WIPE_END = 100;
export const MDX_WIPE_START = 64;
export const MDX_WIPE_END = 0;

export type WipeState = "split" | "preview" | "source";

/** 将粘滞滚动进度 [0, 1] 映射到幕布分界百分比，首尾保留缓冲停顿。 */
export function wipeSplitFromProgress(
  progress: number,
  startSplit: number,
  endSplit: number,
): number {
  const p = clamp(progress, 0, 1);
  if (p <= WIPE_HOLD_START) return startSplit;
  if (p >= WIPE_HOLD_END) return endSplit;
  const ratio = (p - WIPE_HOLD_START) / (WIPE_HOLD_END - WIPE_HOLD_START);
  return startSplit + (endSplit - startSplit) * ratio;
}

/** 按终态阈值判定当前幕布处于完整排版、完整源码还是中间分屏态。 */
export function resolveWipeState(split: number): WipeState {
  if (split >= WIPE_PREVIEW_THRESHOLD) return "preview";
  if (split <= WIPE_SOURCE_THRESHOLD) return "source";
  return "split";
}

/** 顶栏分段按钮跨过 50% 同步高亮主导面。 */
export function resolveWipeDominantMode(split: number): LocalScrollMode {
  return split >= 50 ? "preview" : "source";
}

export interface WipeController {
  getSplit(): number;
  subscribe(listener: (split: number, animated: boolean) => void): () => void;
  setManualSplit(split: number): void;
  takeOver(): void;
}

export interface UseWipeScrollOptions {
  readonly trackRef: RefObject<HTMLDivElement | null>;
  readonly pinRef: RefObject<HTMLDivElement | null>;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly startSplit: number;
  readonly endSplit: number;
}

export interface UseWipeScrollResult {
  readonly mode: LocalScrollMode;
  readonly selectManual: (next: LocalScrollMode) => void;
  readonly controller: WipeController;
}

const BUTTON_TRANSITION_MS = 300;

/**
 * 滚动驱动 + 手动接管的双层幕布控制器：
 * 滚动与拖拽直接写 CSS 变量与 data 属性，不按像素触发 React 重渲染；
 * 仅在跨过 50% 时更新顶栏分段高亮。
 */
export function useWipeScroll({
  trackRef,
  pinRef,
  rootRef,
  stageRef,
  startSplit,
  endSplit,
}: UseWipeScrollOptions): UseWipeScrollResult {
  const [mode, setMode] = useState<LocalScrollMode>("preview");
  const modeRef = useRef<LocalScrollMode>("preview");
  const splitRef = useRef<number>(100);
  const userInControlRef = useRef(false);
  const listenersRef = useRef(new Set<(split: number, animated: boolean) => void>());
  const animTimerRef = useRef<number>(0);

  const applySplit = useCallback(
    (nextSplit: number, animated: boolean) => {
      const clamped = clamp(nextSplit, 0, 100);
      const state = resolveWipeState(clamped);
      const rounded = Math.round(clamped);
      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const shouldAnimate = animated && !reducedMotion;

      if (animTimerRef.current) {
        window.clearTimeout(animTimerRef.current);
        animTimerRef.current = 0;
      }

      const stage = stageRef.current;
      if (stage) {
        if (shouldAnimate) {
          stage.dataset.wipeAnimated = "true";
          animTimerRef.current = window.setTimeout(() => {
            animTimerRef.current = 0;
            delete stage.dataset.wipeAnimated;
          }, BUTTON_TRANSITION_MS);
        } else {
          delete stage.dataset.wipeAnimated;
        }
        stage.style.setProperty("--sf-wipe-x", `${clamped.toFixed(3)}%`);
        stage.dataset.wipeSplit = String(rounded);
        stage.dataset.wipeState = state;
      }

      splitRef.current = clamped;
      for (const listener of listenersRef.current) {
        listener(clamped, shouldAnimate);
      }

      const nextMode = resolveWipeDominantMode(clamped);
      if (nextMode !== modeRef.current) {
        modeRef.current = nextMode;
        setMode(nextMode);
      }
    },
    [stageRef],
  );

  const takeOver = useCallback(() => {
    userInControlRef.current = true;
  }, []);

  const setManualSplit = useCallback(
    (split: number) => {
      userInControlRef.current = true;
      applySplit(split, false);
    },
    [applySplit],
  );

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      userInControlRef.current = true;
      applySplit(next === "preview" ? 100 : 0, true);
    },
    [applySplit],
  );

  const controller = useMemo<WipeController>(
    () => ({
      getSplit: () => splitRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      setManualSplit,
      takeOver,
    }),
    [setManualSplit, takeOver],
  );

  useEffect(() => {
    const track = trackRef.current;
    const pin = pinRef.current;
    const root = rootRef.current;
    if (!track || !pin || !root) return;

    const events = new AbortController();
    const passive = { passive: true, signal: events.signal };
    const desktopQuery = window.matchMedia(WIPE_DESKTOP_MEDIA);
    let frame = 0;

    const evaluate = () => {
      frame = 0;
      const rect = track.getBoundingClientRect();
      const viewportHeight = window.innerHeight;

      if (!desktopQuery.matches) {
        if (resolveWipeState(splitRef.current) === "split") {
          applySplit(splitRef.current >= 50 ? 100 : 0, false);
        } else if (!userInControlRef.current && splitRef.current !== 100) {
          applySplit(100, false);
        }
        return;
      }

      if (isElementOutOfView(rect, viewportHeight)) {
        userInControlRef.current = false;
        // 区块位于视口下方待进入时停在起始位置；滚过离开视口上方时停在终态位置，避免入屏跳帧。
        const resting = rect.top >= viewportHeight ? startSplit : endSplit;
        if (Math.abs(resting - splitRef.current) > 0.01) {
          applySplit(resting, false);
        }
        return;
      }

      if (userInControlRef.current || root.contains(document.activeElement)) {
        return;
      }

      const pinned = pin.getBoundingClientRect();
      const progress = stickyScrollProgress(rect, pinned);
      const nextSplit = wipeSplitFromProgress(progress, startSplit, endSplit);
      if (Math.abs(nextSplit - splitRef.current) > 0.01) {
        applySplit(nextSplit, false);
      }
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(evaluate);
    };

    const handleMediaChange = () => {
      if (!desktopQuery.matches) {
        const target = userInControlRef.current ? (splitRef.current >= 50 ? 100 : 0) : 100;
        applySplit(target, false);
      } else {
        schedule();
      }
    };

    const resize = new ResizeObserver(schedule);
    resize.observe(track);
    resize.observe(pin);

    // 挂载当帧立即对齐初始幕布位置，确保直达锚点或懒加载追赶零跳变。
    evaluate();

    window.addEventListener("scroll", schedule, passive);
    window.addEventListener("resize", schedule, passive);
    desktopQuery.addEventListener("change", handleMediaChange, { signal: events.signal });
    root.addEventListener("focusin", takeOver, passive);
    root.addEventListener("pointerdown", takeOver, passive);
    root.addEventListener(
      "wheel",
      (event) => {
        const scroller =
          event.target instanceof Element && event.target.closest<HTMLElement>(".cm-scroller");
        if (!scroller || !event.deltaY) return;
        const available =
          event.deltaY > 0
            ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
            : scroller.scrollTop;
        if (available > 1) takeOver();
      },
      passive,
    );

    return () => {
      events.abort();
      resize.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      if (animTimerRef.current) {
        window.clearTimeout(animTimerRef.current);
        animTimerRef.current = 0;
      }
    };
  }, [applySplit, endSplit, pinRef, rootRef, startSplit, takeOver, trackRef]);

  return { mode, selectManual, controller };
}
