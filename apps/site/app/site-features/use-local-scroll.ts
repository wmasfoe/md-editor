"use client";

import { useEffect, useState } from "react";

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
  // 保持 SSR 与首帧客户端水合值一致，再于 effect 中同步真实媒体查询，避免水合失配。
  const [reduced, setReduced] = useState(false);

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
