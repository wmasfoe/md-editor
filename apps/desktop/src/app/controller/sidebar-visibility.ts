/**
 * @file sidebar-visibility.ts
 * @description 侧栏显隐的唯一入口。
 *
 * 背景：侧栏显隐原先由七八处直接写 `setIsSidebarVisible`（顶栏按钮、⌘⇧B / 命令面板 / 原生菜单、
 * 拖拽折叠、窗口缩小自动收起、抽屉遮罩、文件树打开文件夹）。把入口收敛到这里，
 * 调用点只声明**来源**，不再各自判断「要不要提示 / 要不要交还焦点 / 要不要抢焦点」。
 *
 * 「直接写 `setIsSidebarVisible`」是硬错误：绕过本入口就没有 t0 几何快照、没有 `cancelReveal`、
 * 没有 `markToggled`，侧栏会**瞬间跳开 / 跳回**而不是走 260ms / 280ms 的编排运动。
 *
 * 收起没有飞行动效（§5.2.1）：侧栏整块滑出 280ms，左缘把手在 t=0 就进入「提示」相位淡入。
 */

import {
  isNarrowSidebarViewport,
  prefersReducedMotion,
  readRevealHintSeen,
  resolveHoldMs,
  writeRevealHintSeen,
} from "../../components/AppSidebar/sidebar-reveal-geometry";
import { capturePanelSnapshot } from "../../components/AppSidebar/sidebar-panel-motion";
import {
  SIDEBAR_EDITOR_REGION_SELECTOR,
  SIDEBAR_FOCUS_VACATES_SELECTOR,
  SIDEBAR_SURFACE_SELECTOR,
} from "../../components/AppSidebar/sidebar-focus";
import { useSidebarChromeStore } from "../stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../stores/sidebar-motion-store";
import { useSidebarStore } from "../stores/sidebar-store";
import { useWorkspaceSearchUiStore } from "../stores/workspace-search-ui-store";

/**
 * 收起来源。
 *
 * - `top-bar-toggle` / `shortcut` / `menu`：用户主动收起；
 * - `resizer`：拖拽宽度 <140px 触发；
 * - `viewport`：窗口缩到 <960px 自动收起；
 * - `drawer`：窄窗抽屉遮罩关闭；
 * - `reveal`：把手展开（只用于展开方向）；
 * - `file-tree`：打开文件夹时自动展开（只用于展开方向）。
 *
 * 所有来源的**收起表现都一样**（侧栏滑出 + 左缘把手提示），而且**焦点去向不再按来源分叉**：
 * 只看「这次切换会不会让当前持焦元素消失」（`focusVacatesOnToggle`）。`intent` 保留为调用点
 * 必须声明的语义标注（测试与文档按来源覆盖），唯一例外是 `reveal`：macOS 上鼠标点击不一定会
 * 让按钮拿到焦点，但把手随后卸载，所以这条入口总要交一次焦点。
 */
export type SidebarVisibilityIntent =
  | "top-bar-toggle"
  | "shortcut"
  | "menu"
  | "resizer"
  | "viewport"
  | "drawer"
  | "reveal"
  | "file-tree"
  | "search-navigation";

/**
 * 这次切换会不会让当前持焦元素消失（→ 必须先安排焦点去向，§9）。
 *
 * 两个来源，都不是「按入口枚举」而是按 DOM 事实：
 * 1. 焦点在侧栏里（收起后整块 aside 变 `inert`）；
 * 2. 焦点在打了 `data-sidebar-focus-vacates` 的控件上 —— 顶栏收起按钮 / 窄窗抽屉遮罩 /
 *    左缘把手，这些都随切换立即卸载（标记的完整清单见 `sidebar-focus.ts`）。
 */
function focusVacatesOnToggle(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const active = document.activeElement;
  if (!(active instanceof Element)) {
    return false;
  }
  return (
    active.closest(SIDEBAR_SURFACE_SELECTOR) !== null ||
    active.closest(SIDEBAR_FOCUS_VACATES_SELECTOR) !== null
  );
}

/**
 * 设置侧栏显隐。
 *
 * 收起：开始一次「左缘把手停留窗口」（首次 2400ms / 之后 900ms，从当下起算），
 * 并把焦点去向与播报序号写给 `SidebarCollapseAnnouncer`。
 * 展开：立刻取消停留窗口；这次切换会让焦点失所时把焦点交给侧栏（§3.5）。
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
  // User-driven hiding cancels pending positioning; navigation's own drawer close does not.
  if (!next && intent !== "search-navigation") {
    useWorkspaceSearchUiStore.getState().cancelNavigation();
  }

  const chrome = useSidebarChromeStore.getState();
  const narrow = isNarrowSidebarViewport();
  const active = typeof document !== "undefined" ? document.activeElement : null;
  const openingFromEditor =
    next &&
    narrow &&
    intent === "shortcut" &&
    (active === document.body || !!active?.closest(SIDEBAR_EDITOR_REGION_SELECTOR));
  // An interrupted handoff may still have the old focus in the inert region,
  // or the browser may already have moved it to BODY.
  const interruptedHandoff =
    !next &&
    narrow &&
    chrome.focusVacatesOnToggle &&
    (active === document.body || !!active?.closest(`${SIDEBAR_EDITOR_REGION_SELECTOR}[inert]`));
  const focusVacates = focusVacatesOnToggle() || openingFromEditor || interruptedHandoff;
  // t0 快照必须最先拍：后面任何一次状态写入都可能在提交里改变布局。
  const snapshot = capturePanelSnapshot();
  const reducedMotion = prefersReducedMotion();

  if (next) {
    chrome.markToggled(focusVacates);
    // 展开立刻取消停留窗口：把手随后 100ms 淡出（由 CollapsedSidebarReveal 负责）。
    chrome.cancelReveal();
    // 展开时的焦点去向只看「这把焦点会不会失所」，不按来源分叉：
    // 焦点在把手上（点开它，或者用 ⌘⇧B / 菜单展开）都交给侧栏顶行「文件」按钮；
    // 焦点本来就在编辑器里（快捷键 / 命令面板）则不抢，用户可能正在打字。
    // `reveal` 额外总要交一次：macOS 上鼠标点击不一定会让按钮拿到焦点，
    // 但把手随后就卸载了，不能把焦点留在无主的位置。
    if (focusVacates || intent === "reveal") {
      chrome.requestRevealFocus(openingFromEditor);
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
  chrome.beginCollapse({ holdMs, focusVacatesOnToggle: focusVacates });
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
