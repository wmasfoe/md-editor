import { useEffect, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";

export interface SidebarCollapseAnnouncerProps {
  /** 收起会导致焦点丢失时（焦点在侧栏里或顶栏收起按钮上），把焦点交还编辑器（§9） */
  readonly onRestoreEditorFocus?: () => void;
}

/**
 * 收起侧栏的**无障碍收尾**：礼貌播报 + 焦点交还。
 *
 * 为什么单独留一个组件：收起现在只有「侧栏整块滑出 + 左缘把手淡入」两件事，没有 ghost、
 * 没有弧线，但「侧栏已收起，可从窗口左缘展开」的播报与「焦点不能掉回 body」的交接仍然必须发生
 * （§9）。两者都只在**真的收起了一次**时触发，所以挂在 `announcementId` 上。
 *
 * 播报区的文本走**命令式**写入（`textContent`），不是 React 状态：见下方 effect 注释 ——
 * 声明式写法在「清空 → 写入同一句文案」这条路径上会被 React 合批成零次 DOM 变化。
 */
export function SidebarCollapseAnnouncer({ onRestoreEditorFocus }: SidebarCollapseAnnouncerProps) {
  const { t } = useTranslation();
  const announcementId = useSidebarChromeStore((state) => state.announcementId);
  const focusLosesOnCollapse = useSidebarChromeStore((state) => state.focusLosesOnCollapse);
  const isSidebarVisible = useSidebarStore((state) => state.isSidebarVisible);
  const liveRegionRef = useRef<HTMLParagraphElement | null>(null);

  // 文案作为普通字符串参与依赖：语言变了字符串才会变，`t` 的身份变化不会重放播报。
  const announcementText = t("sidebar.collapsedAnnouncement");

  // 展开 / 任意打断：立刻取消停留窗口（§5.2.1 打断）。
  useEffect(() => {
    if (!isSidebarVisible) {
      return;
    }
    useSidebarChromeStore.getState().cancelReveal();
  }, [isSidebarVisible]);

  // 收起播报（§9）：每次收起都必须让 live region 的文本**真的变化两次**（文案 → 空 → 文案），
  // 读屏才会重复播报同一句文案。
  //
  // 为什么直接写 DOM 而不是 `setAnnouncement`：一次 effect 里「先置空、下一帧再写文案」会被
  // React 合成一个批次 —— 终值与旧值相同，DOM 一次都没变，第二次收起以后 `role="status"`
  // 就彻底静音了（这正是 review 报的那个 bug）。`textContent` 写入每次都落到真实 DOM 上；
  // 这个 `<p>` 没有 React 子节点，React 不会回冲这里写的内容。
  useEffect(() => {
    const node = liveRegionRef.current;
    if (announcementId === 0 || !node) {
      return;
    }
    node.textContent = "";
    const frame = window.requestAnimationFrame(() => {
      node.textContent = announcementText;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId, announcementText]);

  // 焦点交接（§9）：收起会让焦点丢失时（侧栏整块 inert，或顶栏收起按钮被卸载），
  // 把焦点交给编辑器，键盘用户不会在「焦点掉回 body」的黑洞里继续按 Tab。
  useEffect(() => {
    if (announcementId === 0 || !focusLosesOnCollapse || !onRestoreEditorFocus) {
      return;
    }
    const frame = window.requestAnimationFrame(() => onRestoreEditorFocus());
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId, focusLosesOnCollapse, onRestoreEditorFocus]);

  return <p ref={liveRegionRef} role="status" aria-live="polite" className="sr-only" />;
}
