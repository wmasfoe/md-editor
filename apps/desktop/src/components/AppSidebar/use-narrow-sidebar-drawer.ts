import { useEffect, useState } from "react";
import { useSidebarMotionStore } from "../../app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { isComposingKeyboardEvent } from "../../lib/keyboard";
import { SIDEBAR_EDITOR_REGION_SELECTOR } from "./sidebar-focus";
import { isNarrowSidebarViewport, NARROW_SIDEBAR_MEDIA_QUERY } from "./sidebar-reveal-geometry";

export { NARROW_SIDEBAR_MEDIA_QUERY };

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
 * 监听随工作区挂载，按键时读取最新侧栏状态和媒体查询。
 */
export function useNarrowSidebarDrawer(open: boolean, onClose: () => void): boolean {
  const [isNarrow, setIsNarrow] = useState(isNarrowSidebarViewport);
  const isDrawerOpen = open && isNarrow;

  useEffect(() => {
    const media = window.matchMedia(NARROW_SIDEBAR_MEDIA_QUERY);
    const sync = () => setIsNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);

    const canClose = (event: KeyboardEvent) =>
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.repeat &&
      !isComposingKeyboardEvent(event) &&
      media.matches &&
      useSidebarStore.getState().isSidebarVisible &&
      !hasOpenModalDialog();

    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const { active, request } = useSidebarMotionStore.getState();
      const { target } = event;
      // Chromium can still dispatch to the old focus in the inert main region
      // during slide-in. Keep this one stale event away from the editor keymap.
      if (
        !active ||
        request?.direction !== "expand" ||
        !request.snapshot.isDrawer ||
        !(target instanceof Element) ||
        !target.closest(`${SIDEBAR_EDITOR_REGION_SELECTOR}[inert]`) ||
        (document.activeElement !== target && document.activeElement !== document.body) ||
        !canClose(event)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // Search, rename and other inner controls get the first chance on the
      // normal path. A BODY target during handoff can also use this path.
      if (canClose(event)) onClose();
    };

    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return isDrawerOpen;
}

/** 页面里是否已有声明 `aria-modal` 的对话框（含媒体查看器等 body 级浮层）。 */
function hasOpenModalDialog(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}
