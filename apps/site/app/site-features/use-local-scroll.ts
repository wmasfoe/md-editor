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

/** Progress depends on the CSS pin's actual travel, including viewport and header sizing. */
export function stickyScrollProgress(
  track: { readonly top: number; readonly height: number },
  pin: { readonly top: number; readonly height: number },
): number {
  const distance = track.height - pin.height;
  return distance > 0 ? clamp((pin.top - track.top) / distance, 0, 1) : 0;
}

const MDX_PIN_MEDIA =
  "(min-width: 768px) and (min-height: 620px) and (prefers-reduced-motion: no-preference)";
const MDX_HANDOFF = 0.5;
const MDX_DEADBAND = 0.015;

function setMdxHandoffOpacity(root: HTMLElement, progress: number) {
  const blend = clamp(Math.abs(progress - MDX_HANDOFF) / 0.12, 0, 1);
  // Briefly soften the ink around the mode change without animating layout or duplicating it.
  root.style.setProperty("--sf-mdx-ink-opacity", String(0.88 + 0.12 * blend ** 0.6));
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

export interface MdxScrollTrack {
  readonly track: React.RefObject<HTMLDivElement | null>;
  readonly pin: React.RefObject<HTMLDivElement | null>;
}

export interface LocalScrollModeOptions {
  readonly rootRef: React.RefObject<HTMLElement | null>;
  readonly mdxScroll?: MdxScrollTrack;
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
 * 普通 Markdown 沿用区块穿过视口的进度。MDX 使用独立的短距 pin 行程。
 * 两者都不拦截滚轮。操作区聚焦时暂停自动切换，避免打断输入。
 */
export function useLocalScrollMode({
  rootRef,
  mdxScroll,
  initialMode = "preview",
  sourceThreshold = 0.62,
  previewThreshold = 0.38,
}: LocalScrollModeOptions): LocalScrollModeResult {
  const [mode, setModeState] = useState<LocalScrollMode>(initialMode);
  const modeRef = useRef<LocalScrollMode>(initialMode);
  const overrideRef = useRef(false);
  const reducedMotion = usePrefersReducedMotion();
  const trackRef = mdxScroll?.track;
  const pinRef = mdxScroll?.pin;

  const setMode = useCallback((next: LocalScrollMode) => {
    if (modeRef.current === next) return;
    modeRef.current = next;
    setModeState(next);
  }, []);

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      overrideRef.current = true;
      if (pinRef) rootRef.current?.style.removeProperty("--sf-mdx-ink-opacity");
      setMode(next);
    },
    [pinRef, rootRef, setMode],
  );

  useEffect(() => {
    if (reducedMotion) return;
    const root = rootRef.current;
    if (!root) return;
    const track = trackRef?.current;
    const pin = pinRef?.current;
    const pinMedia = pin && track ? window.matchMedia(MDX_PIN_MEDIA) : undefined;
    const clearHandoff = () => {
      if (pin) root.style.removeProperty("--sf-mdx-ink-opacity");
    };

    let frame = 0;
    const evaluate = () => {
      frame = 0;
      const rect = (track ?? root).getBoundingClientRect();
      const viewportHeight = window.innerHeight;

      if (isElementOutOfView(rect, viewportHeight)) {
        overrideRef.current = false;
        clearHandoff();
        return;
      }
      if (
        overrideRef.current ||
        root.contains(document.activeElement) ||
        pinMedia?.matches === false
      ) {
        clearHandoff();
        return;
      }

      const progress = pin
        ? stickyScrollProgress(rect, pin.getBoundingClientRect())
        : localScrollProgress(rect, viewportHeight);
      if (pin) setMdxHandoffOpacity(root, progress);
      const sourceAt = pin ? MDX_HANDOFF + MDX_DEADBAND : sourceThreshold;
      const previewAt = pin ? MDX_HANDOFF - MDX_DEADBAND : previewThreshold;
      if (modeRef.current === "preview" && progress >= sourceAt) {
        setMode("source");
      } else if (modeRef.current === "source" && progress <= previewAt) {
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
    if (pin) {
      root.addEventListener("focusin", clearHandoff);
      pinMedia?.addEventListener("change", schedule);
    }
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.removeEventListener("focusin", clearHandoff);
      pinMedia?.removeEventListener("change", schedule);
      clearHandoff();
    };
  }, [pinRef, previewThreshold, reducedMotion, rootRef, setMode, sourceThreshold, trackRef]);

  return { mode, selectManual };
}
