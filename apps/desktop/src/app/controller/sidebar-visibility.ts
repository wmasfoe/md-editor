/**
 * @file sidebar-visibility.ts
 * @description 侧栏显隐的唯一入口。
 *
 * 背景：侧栏显隐原先由七八处直接写 `setIsSidebarVisible`（顶栏按钮、⌘⇧B / 命令面板 / 原生菜单、
 * 拖拽折叠、窗口缩小自动收起、抽屉遮罩、文件树打开文件夹）。把入口收敛到这里，
 * 调用点只声明**来源**，不再各自判断「要不要提示 / 要不要交还焦点 / 要不要抢焦点」。
 *
 * 收起没有飞行动效（§5.2.1）：侧栏整块滑出 280ms，左缘把手在 t=0 就进入「提示」相位淡入。
 */

import {
  prefersReducedMotion,
  readRevealHintSeen,
  resolveHoldMs,
  writeRevealHintSeen,
} from "../../components/AppSidebar/sidebar-reveal-geometry";
import { capturePanelSnapshot } from "../../components/AppSidebar/sidebar-panel-motion";
import { useSidebarChromeStore } from "../stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../stores/sidebar-motion-store";
import { useSidebarStore } from "../stores/sidebar-store";

/**
 * 收起来源。
 *
 * - `top-bar-toggle` / `collapse-button` / `shortcut` / `menu`：用户主动收起；
 * - `resizer`：拖拽宽度 <140px 触发；
 * - `viewport`：窗口缩到 <960px 自动收起；
 * - `drawer`：窄窗抽屉遮罩关闭；
 * - `reveal`：把手展开（只用于展开方向）。
 *
 * 所有来源的**收起表现都一样**（侧栏滑出 + 左缘把手提示），差别只在「要不要交还焦点」。
 */
export type SidebarVisibilityIntent =
  | "top-bar-toggle"
  | "collapse-button"
  | "shortcut"
  | "menu"
  | "resizer"
  | "viewport"
  | "drawer"
  | "reveal";

/** 侧栏根节点标记：用来判断收起瞬间焦点是否还在侧栏里（§9 焦点交还编辑器） */
export const SIDEBAR_SURFACE_SELECTOR = "[data-sidebar-surface]";

function isFocusInsideSidebar(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const active = document.activeElement;
  return active instanceof Element && active.closest(SIDEBAR_SURFACE_SELECTOR) !== null;
}

/**
 * 设置侧栏显隐。
 *
 * 收起：开始一次「左缘把手停留窗口」（首次 2400ms / 之后 900ms，从当下起算），
 * 并把焦点去向与播报序号写给 `SidebarCollapseAnnouncer`。
 * 展开：立刻取消停留窗口；只有「把手展开」请求把焦点交给侧栏（§3.5）。
 *
 * 布局与动效都交给 `sidebarPanelMotion`：这里只在改状态**之前**拍一张几何快照（aside 宽度、
 * 内容列 / 标题块位置——切完布局就再也量不到旧值了），然后发一个运动请求，由
 * `useSidebarPanelMotion` 在 React 提交之后一次性切布局并起动画。
 */
export function setSidebarVisible(next: boolean, intent: SidebarVisibilityIntent): void {
  const sidebar = useSidebarStore.getState();
  if (sidebar.isSidebarVisible === next) {
    return;
  }

  const chrome = useSidebarChromeStore.getState();
  const focusInSidebar = isFocusInsideSidebar();
  // t0 快照必须最先拍：后面任何一次状态写入都可能在提交里改变布局。
  const snapshot = capturePanelSnapshot();
  const reducedMotion = prefersReducedMotion();

  if (next) {
    chrome.markToggled(focusInSidebar);
    // 展开立刻取消停留窗口：把手随后 100ms 淡出（由 CollapsedSidebarReveal 负责）。
    chrome.cancelReveal();
    if (intent === "reveal") {
      // 把手点开：把手随后卸载，焦点不能掉回 body —— 交给侧栏顶行的「文件」按钮。
      // 快捷键 / 菜单展开不抢焦点（用户可能正落在编辑器里打字）。
      chrome.requestRevealFocus();
    }
    sidebar.setIsSidebarVisible(true);
    useSidebarMotionStore.getState().requestMotion({
      direction: "expand",
      reducedMotion,
      snapshot,
    });
    return;
  }

  const hintSeen = readRevealHintSeen();
  const holdMs = resolveHoldMs(hintSeen);
  chrome.beginCollapse({ holdMs, focusInSidebar });
  // 首次提示只出现一次：收起即记账，不等提示结束（中途退出也不会重放）。
  if (!hintSeen) {
    writeRevealHintSeen();
  }
  sidebar.setIsSidebarVisible(false);
  useSidebarMotionStore.getState().requestMotion({
    direction: "collapse",
    reducedMotion,
    snapshot,
  });
}

/** 切换侧栏显隐（快捷键 / 命令面板 / 原生菜单 / 菜单项） */
export function toggleSidebarVisible(intent: SidebarVisibilityIntent): void {
  const { isSidebarVisible } = useSidebarStore.getState();
  setSidebarVisible(!isSidebarVisible, intent);
}
