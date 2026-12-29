import { useEffect, useState } from "react";
import { isComposingKeyboardEvent } from "../../lib/keyboard";

/**
 * 窄窗（<960px）抽屉断点的**唯一数值来源**（前端侧）。
 *
 * 与 `AppSidebar` 的 `max-[959px]:*` 工具类、`useDesktopEditorController` 的
 * `matchMedia("(max-width: 959px)")` 表达同一个断点；改动时三处必须一起改。
 */
export const NARROW_SIDEBAR_MEDIA_QUERY = "(max-width: 959px)";

/**
 * 窄窗抽屉的交互契约（<960px 专用，≥960px 的分栏模式完全不参与）。
 *
 * 1. `Escape` 关闭抽屉：`onClose` 必须是 `setSidebarVisible(false, "drawer")`
 *    —— 与遮罩点击**同一条**统一入口，运动编排（整块滑出）与焦点去向都由
 *    `sidebar-visibility` / `sidebar-focus` 所有，这里不另开状态路径；
 * 2. 抽屉打开时主区（顶栏 + 编辑器）`inert`：遮罩拦指针就同时必须拦焦点，否则
 *    "视觉模态、键盘非模态"（只读体检 #5 附带项）。
 *
 * 返回值只表达「此刻是不是抽屉模态」，供 `App.tsx` 写到 `<section>` 上。
 * 关闭后的焦点不在这里处理：aside 收起重置 `inert` 时焦点会失所，统一由
 * 「焦点在侧栏里 || 在 `data-sidebar-focus-vacates` 控件上」的判据交给
 * `SidebarCollapseAnnouncer`（编辑器接手，欢迎页落到左缘把手，永不落 body）。
 *
 * 卸载/关闭时移除监听，所以中途缩放到 ≥960px 也不会残留键盘封锁。
 */
export function useNarrowSidebarDrawer(open: boolean, onClose: () => void): boolean {
  const [isNarrow, setIsNarrow] = useState(isNarrowViewport);
  const isDrawerOpen = open && isNarrow;

  useEffect(() => {
    const media = window.matchMedia(NARROW_SIDEBAR_MEDIA_QUERY);
    const sync = () => setIsNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!isDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.repeat ||
        isComposingKeyboardEvent(event)
      )
        return;
      // 抽屉内部的局部浮层（行内改名、搜索框）先消费 Escape：它们会 preventDefault，
      // 这里就不再连带关闭抽屉，保持「先关最内层」的层级语义。
      // 叠在抽屉之上的模态对话框（设置 / 命令面板 / 媒体查看器）各自接管 Escape，
      // 抽屉不越过它们关闭。
      if (hasOpenModalDialog()) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDrawerOpen, onClose]);

  return isDrawerOpen;
}

/** 页面里是否已有声明 `aria-modal` 的对话框（含媒体查看器等 body 级浮层）。 */
function hasOpenModalDialog(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

function isNarrowViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia(NARROW_SIDEBAR_MEDIA_QUERY).matches;
}
