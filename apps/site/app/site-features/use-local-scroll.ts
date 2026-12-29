"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type LocalScrollMode = "preview" | "source";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 元素在视口内的局部穿过进度：底部刚进入为 0，顶部离开为 1。 */
export function localScrollProgress(
  rect: { readonly top: number; readonly height: number },
  viewportHeight: number,
): number {
  if (viewportHeight <= 0 || rect.height <= 0) {
    return 0;
  }
  return clamp((viewportHeight - rect.top) / (viewportHeight + rect.height), 0, 1);
}

export function isElementOutOfView(
  rect: { readonly top: number; readonly bottom: number },
  viewportHeight: number,
): boolean {
  return rect.bottom <= 0 || rect.top >= viewportHeight;
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return reduced;
}

export interface LocalScrollModeOptions {
  readonly rootRef: React.RefObject<HTMLElement | null>;
  readonly initialMode?: LocalScrollMode;
  readonly sourceThreshold?: number;
  readonly previewThreshold?: number;
}

export interface LocalScrollModeResult {
  readonly mode: LocalScrollMode;
  /** 手动切换会覆盖滚动驱动，直到区块完全离开视口；不抢走编辑区焦点。 */
  readonly selectManual: (next: LocalScrollMode) => void;
}

/**
 * 只在本地区块自然滚动经过视口时驱动的源码/排版切换。
 * 不使用 sticky、不拦截滚轮；编辑区持有焦点时暂停自动切换，避免打断输入。
 */
export function useLocalScrollMode({
  rootRef,
  initialMode = "preview",
  sourceThreshold = 0.62,
  previewThreshold = 0.38,
}: LocalScrollModeOptions): LocalScrollModeResult {
  const [mode, setModeState] = useState<LocalScrollMode>(initialMode);
  const modeRef = useRef<LocalScrollMode>(initialMode);
  const overrideRef = useRef(false);
  const reducedMotion = usePrefersReducedMotion();

  const setMode = useCallback((next: LocalScrollMode) => {
    if (modeRef.current === next) return;
    modeRef.current = next;
    setModeState(next);
  }, []);

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      overrideRef.current = true;
      setMode(next);
    },
    [setMode],
  );

  useEffect(() => {
    if (reducedMotion) return;
    const root = rootRef.current;
    if (!root) return;

    let frame = 0;
    const evaluate = () => {
      frame = 0;
      const current = rootRef.current;
      if (!current) return;
      const rect = current.getBoundingClientRect();
      const viewportHeight = window.innerHeight;

      if (isElementOutOfView(rect, viewportHeight)) {
        overrideRef.current = false;
        return;
      }
      if (overrideRef.current) return;
      // 用户正在编辑或操作这个区块时不自动切换，保留焦点与选区。
      if (current.contains(document.activeElement)) return;

      const progress = localScrollProgress(rect, viewportHeight);
      if (modeRef.current === "preview" && progress >= sourceThreshold) {
        setMode("source");
      } else if (modeRef.current === "source" && progress <= previewThreshold) {
        setMode("preview");
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(evaluate);
    };

    evaluate();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [previewThreshold, reducedMotion, rootRef, setMode, sourceThreshold]);

  return { mode, selectManual };
}
