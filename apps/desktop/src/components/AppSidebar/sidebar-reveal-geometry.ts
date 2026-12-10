/**
 * @file sidebar-reveal-geometry.ts
 * @description 折叠态左缘把手（`CollapsedSidebarReveal`）与收起飞行动效（`SidebarFlightLayer`）
 * 共用的几何 / 时序事实来源。
 *
 * 为什么单独抽一个模块：飞行 ghost 的落点不能再等真把手挂载后再 `getBoundingClientRect()`
 * —— 那会在飞行结束的那一帧才拿到位置，交接必然错帧。落点必须由**布局常量**解析计算，
 * 而真把手自身的布局、e2e 的几何断言、以及 ghost 的关键帧都要消费同一组常量；
 * 任何一处各写一份数字都会在窗口尺寸变化后漂移成 1–2px 的跳变。
 *
 * 规范依据：`DESIGN.md` §4.1 / §4.3 / §5.2.1（同名小节由本次改动补入）。
 */

/** 把手视觉尺寸：16 × 64（宽:高 = 1:4 的纵向把手，贴窗口左缘内缩 0） */
export const REVEAL_HANDLE_WIDTH = 16;
export const REVEAL_HANDLE_HEIGHT = 64;
/** 贴边侧直角、外侧 8px 圆角（`rounded-r-lg`） */
export const REVEAL_HANDLE_RADIUS = 8;
/** 把手中心在 x 轴上的位置（贴边，因此就是宽的一半） */
export const REVEAL_HANDLE_CENTER_X = REVEAL_HANDLE_WIDTH / 2;

/** 统一顶栏高度：正文区从它下方开始（`h-11`） */
export const SIDEBAR_TITLE_BAR_HEIGHT = 44;

/** 感应触发区：左缘 16px 宽；高度取 240px 与正文区高度 50% 的较小值 */
export const REVEAL_TRIGGER_WIDTH = 16;
export const REVEAL_TRIGGER_MAX_HEIGHT = 240;

/** 可点击面积 24 × 96 = 视觉 16×64 向上下外扩 16px、向右外扩 8px（左侧贴窗口边不扩） */
export const REVEAL_HIT_INSET_Y = 16;
export const REVEAL_HIT_INSET_RIGHT = 8;

/** 指针进入触发区后的显现延迟：滤掉沿左缘移向交通灯 / Dock 的路过 */
export const REVEAL_ENTER_DELAY_MS = 120;
/** 指针离开后的消失延迟 */
export const REVEAL_LEAVE_DELAY_MS = 240;
/** 显现：opacity 0→1 + translateX(-6px)→0 */
export const REVEAL_SHOW_MS = 160;
/** 消失：仅 opacity 1→0，不做位移回缩 */
export const REVEAL_HIDE_MS = 120;
/** 收起提示（不飞行时）的淡入时长 */
export const REVEAL_HINT_FADE_MS = 120;
/** 展开时把手的按下反馈式淡出（scale(0.96)） */
export const REVEAL_EXIT_MS = 100;

/** 飞行总时长：比侧栏 260ms 多 60ms，让眼睛跟着 ghost 落点 */
export const FLIGHT_DURATION_MS = 320;
/** ghost 背景（chrome + 0.5px 环）淡入时长 */
export const FLIGHT_BACKGROUND_MS = 140;
/** 图标旋转窗口：40–240ms */
export const FLIGHT_ICON_DELAY_MS = 40;
export const FLIGHT_ICON_MS = 200;
/** 交接兜底：`animation.finished` 丢失时用定时器强制落地，确保 ghost 不残留 */
export const FLIGHT_HANDOFF_TIMEOUT_MS = 360;

/** 落地后把手停留时长（首次使用提示更长一些，只在本机出现一次） */
export const REVEAL_HOLD_MS = 900;
export const REVEAL_HOLD_FIRST_MS = 2400;

/** 距上一次侧栏切换小于该值时不再飞（快速连按不堆叠 ghost） */
export const RAPID_TOGGLE_MS = 1500;

/** 侧栏宽度过渡时长（与 `AppSidebar` 的 `duration-[260ms]` 保持一致） */
export const SIDEBAR_TRANSITION_MS = 260;

/** 首次收起提示的持久化键（本机只提示一次） */
export const REVEAL_HINT_SEEN_STORAGE_KEY = "sidebarRevealHintSeen";

/** 顶行收起按钮的定位钩子：飞行起点取它的矩形（§5 要求加这个 data 属性） */
export const REVEAL_COLLAPSE_BUTTON_SELECTOR = "[data-sidebar-collapse-button]";

/**
 * 正文区起点：有悬浮标题栏时顶栏下方 44px，否则贴顶。
 *
 * 不碰顶栏拖拽区：把手容器在这条线以下，顶栏 44px 内没有任何命中（§12.3）。
 */
export function resolveRevealBodyTop(hasTitleBar: boolean): number {
  return hasTitleBar ? SIDEBAR_TITLE_BAR_HEIGHT : 0;
}

/** 把手 / ghost 落点的中心 y：正文区垂直中点（不是窗口中点） */
export function resolveRevealCenterY(viewportHeight: number, hasTitleBar: boolean): number {
  const top = resolveRevealBodyTop(hasTitleBar);
  return top + (viewportHeight - top) / 2;
}

/** 感应触发区高度：240px 与正文区高度 50% 的较小值 */
export function resolveTriggerZoneHeight(bodyHeight: number): number {
  return Math.min(REVEAL_TRIGGER_MAX_HEIGHT, bodyHeight * 0.5);
}

/** 首次使用提示停留 2400ms，之后每次 900ms */
export function resolveHoldMs(isHintSeen: boolean): number {
  return isHintSeen ? REVEAL_HOLD_MS : REVEAL_HOLD_FIRST_MS;
}

/** `prefers-reduced-motion: reduce`（jsdom / 老 WebView 缺 matchMedia 时保守按「不减弱」处理） */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 是否已经提示过「收起后把手在左缘」。
 *
 * 读盘失败（隐私模式 / 存储被禁）时按「已提示」处理：宁可不提示，也不要在每次收起时
 * 反复亮 2.4 秒，把一个装饰性提示变成干扰。
 */
export function readRevealHintSeen(): boolean {
  try {
    return window.localStorage.getItem(REVEAL_HINT_SEEN_STORAGE_KEY) === "1";
  } catch {
    return true;
  }
}

/** 标记提示已出现过（写盘失败不抛，提示逻辑本身不是关键路径） */
export function writeRevealHintSeen(): void {
  try {
    window.localStorage.setItem(REVEAL_HINT_SEEN_STORAGE_KEY, "1");
  } catch {
    // 存储不可用时只是下次仍会提示一次，不影响功能。
  }
}

/** 收起按钮矩形中心（飞行起点）；按钮不在 DOM / 不可见时返回 null，调用方退化为「停驻提示」 */
export function readCollapseButtonCenter(): { x: number; y: number } | null {
  if (typeof document === "undefined") {
    return null;
  }
  const button = document.querySelector<HTMLElement>(REVEAL_COLLAPSE_BUTTON_SELECTOR);
  if (!button) {
    return null;
  }
  const rect = button.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}
