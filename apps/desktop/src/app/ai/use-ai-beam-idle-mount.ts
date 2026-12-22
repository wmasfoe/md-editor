/**
 * @file use-ai-beam-idle-mount.ts
 * @description 保持 AI 光束组件懒加载分包，并在宿主挂载后的首个空闲时段预热挂载为常驻 idle overlay。
 */

import { useEffect, useState } from "react";

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { readonly timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/**
 * 返回是否应挂载懒加载的光束 overlay。
 *
 * - 触发已激活时立即返回 true（不等待空闲，确保首帧即可接收 running trigger）；
 * - 触发前的挂载阶段通过 `requestIdleCallback`（无该 API 回退 `setTimeout(..., 250)`）
 *   触发一次预加载，之后保持常驻挂载（trigger=null 时组件自行保持 idle 隐藏并保留 WebGL 上下文）。
 */
export function useAiBeamIdleMount(active: boolean): boolean {
  const [prewarmMounted, setPrewarmMounted] = useState(active);

  useEffect(() => {
    if (active) {
      setPrewarmMounted((current) => current || true);
      return;
    }
    if (prewarmMounted || typeof window === "undefined") return;

    let disposed = false;
    const idleWindow = window as IdleWindow;
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;
    const mount = () => {
      if (!disposed) setPrewarmMounted(true);
    };

    if (typeof idleWindow.requestIdleCallback === "function") {
      idleHandle = idleWindow.requestIdleCallback(mount, { timeout: 1200 });
    } else {
      timeoutHandle = window.setTimeout(mount, 250);
    }
    return () => {
      disposed = true;
      if (idleHandle !== undefined) {
        try {
          idleWindow.cancelIdleCallback?.(idleHandle);
        } catch {
          // 忽略不同运行时的取消差异。
        }
      }
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, [active, prewarmMounted]);

  return prewarmMounted || active;
}
