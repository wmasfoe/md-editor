/**
 * @file sidebar-visibility.ts
 * @description 侧栏显隐的唯一入口：把「谁触发的收起」翻译成「要不要播飞行动效 / 停驻提示」。
 *
 * 背景：侧栏显隐原先由七八处直接写 `setIsSidebarVisible`（顶栏按钮、⌘⇧B / 命令面板 / 原生菜单、
 * 拖拽折叠、窗口缩小自动收起、抽屉遮罩、文件树打开文件夹）。飞行动效必须按**来源**区分：
 * 只有用户主动收起（点按钮、快捷键、菜单）才飞；拖拽与窗口缩小这类「布局自己动」的收起不飞
 * （§7.4）。把判断留在这里，调用点只声明来源，不再各自猜规则。
 */

import {
  RAPID_TOGGLE_MS,
  prefersReducedMotion,
  readCollapseButtonCenter,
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
 * - `top-bar-toggle` / `collapse-button` / `shortcut` / `menu`：用户主动收起 → 飞；
 * - `resizer`：拖拽宽度 <140px 触发 → 不飞（指针还在侧栏边缘，飞行会误导）；
 * - `viewport`：窗口缩到 <960px 自动收起 → 不飞（用户没打算离开侧栏）；
 * - `drawer`：窄窗抽屉遮罩关闭 → 不飞（抽屉不是桌面分栏的收起）；
 * - `reveal`：把手展开（只用于展开方向）。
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

const FLY_INTENTS: ReadonlySet<SidebarVisibilityIntent> = new Set<SidebarVisibilityIntent>([
  "top-bar-toggle",
  "collapse-button",
  "shortcut",
  "menu",
]);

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
 * 收起时按来源决定：飞行（ghost 360ms 落地 → 交接给把手）或仅停驻提示（把手淡入 + 停留）。
 * 展开时立刻取消一切飞行 / 停留状态（§7.4 打断）。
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
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const focusInSidebar = isFocusInsideSidebar();
  // t0 快照必须最先拍：后面任何一次状态写入都可能在提交里改变布局。
  const snapshot = capturePanelSnapshot();
  const reducedMotion = prefersReducedMotion();

  if (next) {
    chrome.markToggled(focusInSidebar);
    // 展开立刻打断飞行：ghost cancel()，把手按 100ms 淡出（由 CollapsedSidebarReveal 负责）。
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

  // 快速连按（<1500ms）不飞：ghost 不堆叠，只留一次停驻提示。
  const isRapidToggle = now - chrome.lastToggleAt < RAPID_TOGGLE_MS;
  const hintSeen = readRevealHintSeen();
  const holdMs = resolveHoldMs(hintSeen);
  const wantsFlight = FLY_INTENTS.has(intent) && !isRapidToggle && !reducedMotion;
  // 按钮不在 DOM / 不可见（例如收起入口被隐藏）时读不到起点：退化为停驻提示，不飞。
  // 也必须在切布局之前读：收起后顶栏那颗按钮就不再渲染了。
  const flightOrigin = wantsFlight ? readCollapseButtonCenter() : null;

  chrome.beginCollapse({ flightOrigin, holdMs, focusInSidebar });
  // 首次提示只出现一次：起飞/停驻即记账，不等动画结束（中途退出也不会重放）。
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
