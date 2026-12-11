/**
 * @file use-sidebar-panel-motion.ts
 * @description 在 React 提交之后、浏览器绘制之前驱动侧栏折叠 / 展开的布局瞬切 + 动画。
 *
 * 为什么必须是 `useLayoutEffect`：t0 的快照（aside 宽度、内容列左缘、标题块中心）由
 * `sidebar-visibility` 在改状态**之前**测好；真正的布局切换要等 React 把
 * `isSidebarVisible` 提交进 DOM 之后才能做 —— 而这个 effect 是唯一「提交已完成、
 * 还没绘制」的时机。放在 `useEffect` 里会先画一帧中间态，FLIP 就白做了。
 */
import { useLayoutEffect } from "react";
import { sidebarPanelMotion } from "../../components/AppSidebar/sidebar-panel-motion";
import { useSidebarMotionStore } from "../stores/sidebar-motion-store";

export function useSidebarPanelMotion(): void {
  const request = useSidebarMotionStore((state) => state.request);

  useLayoutEffect(() => {
    if (!request) {
      return;
    }
    sidebarPanelMotion.start(request);
  }, [request]);

  // 窗口尺寸变化：动画里的 W / dx 都已经过期，直接落终态（与飞行动效的 resize 规则一致）。
  useLayoutEffect(() => {
    const onResize = () => sidebarPanelMotion.cancelToTerminal();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
}
