/**
 * @file sidebar-focus.ts
 * @description 侧栏显隐切换的**焦点去向**事实来源（spec §9）。
 *
 * 判据只有一条：**这次切换会不会让当前持焦的元素消失**。不再按入口手工维护选择器清单 ——
 * 任何「切换后立即卸载、且可能正持焦」的控件都打上 `data-sidebar-focus-vacates`，
 * 判定自动覆盖它；新增入口（新的关闭按钮 / 遮罩）不需要回来改 `sidebar-visibility`。
 *
 * 目前打这个标记的三处：
 * 1. 顶栏「收起侧栏」按钮（`TitleBarSidebarCollapseButton`，折叠态直接不渲染）；
 * 2. 窄窗（<960px）抽屉遮罩关闭按钮（`AppSidebar`，收起后随侧栏一起消失）；
 * 3. 折叠态左缘把手（`CollapsedSidebarReveal`，展开后 100ms 淡出卸载）。
 *
 * 注意：鼠标点击在 WebView2 / Chromium 上同样会把焦点落到 `<button>` 上，所以这个判定
 * 不只服务键盘用户。
 */

/** 统一标记：该元素会在侧栏显隐切换后卸载，且可能正持有焦点 */
export const SIDEBAR_FOCUS_VACATES_ATTR = "data-sidebar-focus-vacates" as const;

/** `SIDEBAR_FOCUS_VACATES_ATTR` 的 JSX 展开形态：`<button {...SIDEBAR_FOCUS_VACATES_ATTRS} />` */
export const SIDEBAR_FOCUS_VACATES_ATTRS = { [SIDEBAR_FOCUS_VACATES_ATTR]: "" } as const;

/** 匹配所有打了统一标记的控件 */
export const SIDEBAR_FOCUS_VACATES_SELECTOR = `[${SIDEBAR_FOCUS_VACATES_ATTR}]`;

/** 侧栏根节点标记：焦点在侧栏里时，收起会让整块 aside 变 `inert`（焦点同样失所） */
export const SIDEBAR_SURFACE_SELECTOR = "[data-sidebar-surface]";
export const SIDEBAR_EDITOR_REGION_SELECTOR = "[data-sidebar-editor-region]";

/** Defer handoff while the browser or a more specific control already has focus. */
export function canHandOffSidebarFocus(): boolean {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    !active.isConnected ||
    active.closest(`[inert],${SIDEBAR_FOCUS_VACATES_SELECTOR}`) !== null
  );
}

/**
 * 当前焦点是不是「看得见的焦点」（`:focus-visible`）。
 *
 * 收起时若没有编辑器接手（欢迎页），焦点会落到折叠态左缘把手上 —— 那是为了不把焦点丢给 body，
 * 不是为了把箭头点亮：鼠标收起后箭头必须仍然回复到静止值。只有键盘焦点才显现，
 * 否则「聚焦了却看不见焦点在哪」；而程序化 / 鼠标点击带来的焦点既不需要也不应该亮箭头。
 *
 * 不支持 `:focus-visible` 的引擎（老 WebKit / 自定义匹配器）按「是」处理，
 * 保持「聚焦即显现」的原有契约。
 */
export function isKeyboardFocusVisible(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}
