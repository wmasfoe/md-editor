"use client";

import { useEffect, useState, type RefObject } from "react";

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
  readonly track: RefObject<HTMLDivElement | null>;
  readonly pin: RefObject<HTMLDivElement | null>;
}
