import { useEffect, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";

export interface SidebarCollapseAnnouncerProps {
  /** 收起瞬间焦点原本在侧栏里时，把焦点交还编辑器（§9） */
  readonly onRestoreEditorFocus?: () => void;
}

/**
 * 收起侧栏的**无障碍收尾**：礼貌播报 + 焦点交还。
 *
 * 为什么单独留一个组件：收起现在只有「侧栏整块滑出 + 左缘把手淡入」两件事，没有 ghost、
 * 没有弧线，但「侧栏已收起，可从窗口左缘展开」的播报与「焦点不能掉回 body」的交接仍然必须发生
 * （§9）。两者都只在**真的收起了一次**时触发，所以挂在 `announcementId` 上。
 */
export function SidebarCollapseAnnouncer({ onRestoreEditorFocus }: SidebarCollapseAnnouncerProps) {
  const { t } = useTranslation();
  const announcementId = useSidebarChromeStore((state) => state.announcementId);
  const focusInSidebar = useSidebarChromeStore((state) => state.focusInSidebar);
  const isSidebarVisible = useSidebarStore((state) => state.isSidebarVisible);

  const [announcement, setAnnouncement] = useState("");

  // 展开 / 任意打断：立刻取消停留窗口（§5.2.1 打断）。
  useEffect(() => {
    if (!isSidebarVisible) {
      return;
    }
    useSidebarChromeStore.getState().cancelReveal();
  }, [isSidebarVisible]);

  // 收起播报 + 焦点交接（§9）：两者都只在「真的收起了一次」时发生。
  useEffect(() => {
    if (announcementId === 0) {
      return;
    }
    setAnnouncement(t("sidebar.collapsedAnnouncement"));
    if (!focusInSidebar || !onRestoreEditorFocus) {
      return;
    }
    // 侧栏已被 inert，原本聚焦的顶行按钮已经掉回 body —— 把焦点交给编辑器，
    // 键盘用户不会在「焦点消失」的黑洞里继续按 Tab。
    const frame = window.requestAnimationFrame(() => onRestoreEditorFocus());
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId, focusInSidebar, onRestoreEditorFocus, t]);

  return (
    <p role="status" aria-live="polite" className="sr-only">
      {announcement}
    </p>
  );
}
