/**
 * @file sidebar-reveal-geometry.ts
 * @description 折叠态左缘展开箭头（`CollapsedSidebarReveal`）的几何 / 时序事实来源。
 *
 * 单测、e2e 与组件本身都从这里取数字：视觉盒、命中区、感应触发区、显现 / 停留 /
 * 退场时长、桌面对话的抽屉分界。任何一处手抄第二份数字都会在窗口尺寸变化后漂移成
 * 1–2px 的跳变，所以「几何只写一次」。
 *
 * 收起侧栏**不播飞行动效**（没有 ghost、没有弧线）：侧栏整块滑出后，把手直接在左缘
 * 以「提示」相位淡入（§5.2.1）。
 *
 * 规范依据：`DESIGN.md` §4.1 / §4.3 / §5.2.1。
 */

// ---------------------------------------------------------------------------
// 箭头控件（无底板）几何
// ---------------------------------------------------------------------------

/** 视觉盒子宽度：`32px`（与感应触发区同宽，也是焦点环宽度） */
export const REVEAL_HANDLE_WIDTH = 32;
/**
 * 视觉盒子高度：`60px`。
 *
 * 这就是焦点环的定稿尺寸（`32 × 60`，右侧 `12px` 圆角、`2px` 内收），
 * 也是箭头 `40px` 盒子上下各留 `10px` 呼吸的容器。控件本体**没有底板**，
 * 所以「高度」只在焦点环出现时才被看见（§5.2.1）。
 */
export const REVEAL_HANDLE_HEIGHT = 60;
/**
 * 视觉盒子相对窗口左缘的偏移：`0.5px`（定稿样图里 `left: 1px` 经 2× 缩放后的实际值）。
 *
 * 这一格偏移让墨迹左缘落在 `8.5px`、右缘落在 `22.3px`，与样图逐像素对齐；
 * Retina（DPR 2）下正好是 1 个设备像素，不会糊。
 */
export const REVEAL_HANDLE_INSET_X = 0.5;
/** 右侧圆角：`12px`；贴窗口左缘一侧保持直角，焦点环与箭头都不被窗口边裁切 */
export const REVEAL_HANDLE_RADIUS = 12;

/** 桌面分栏 / 窄窗抽屉的分界宽度：`< 960px` 时侧栏是覆盖抽屉，不参与主区重排 */
export const SIDEBAR_DRAWER_MAX_WIDTH = 960;
/** 与 Tailwind `max-[960px]` 一样排除 960px，同时覆盖 959 到 960 之间的分数宽度。 */
export const NARROW_SIDEBAR_MEDIA_QUERY = `not all and (min-width: ${SIDEBAR_DRAWER_MAX_WIDTH}px)`;

export function isNarrowSidebarViewport(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.(NARROW_SIDEBAR_MEDIA_QUERY).matches ??
    window.innerWidth < SIDEBAR_DRAWER_MAX_WIDTH
  );
}
/** 窄窗抽屉模式下侧栏宽度上限要扣掉的窗口边距（`calc(100vw - 64px)`） */
export const SIDEBAR_DRAWER_GUTTER = 64;

/** 感应触发区：左缘 32px 宽；高度取 240px 与正文区高度 50% 的较小值 */
export const REVEAL_TRIGGER_WIDTH = 32;
export const REVEAL_TRIGGER_MAX_HEIGHT = 240;

/**
 * 透明可点击面积：`32 × 96px`。
 *
 * 视觉只剩一条墨迹（墨迹本身约 `13.8 × 33`），所以命中区必须与视觉解耦：
 * 宽跟随视觉盒 `32`（**不再向右外扩**，避免比感应区更宽地侵入正文点击）、
 * 高 `96`（上下各扩 `18`，以视觉盒子为中心）。
 */
export const REVEAL_HIT_WIDTH = 32;
export const REVEAL_HIT_HEIGHT = 96;
/** 命中区相对视觉盒的上下外扩量（`32 × 96` 去掉 `60` 高之后的一半） */
export const REVEAL_HIT_INSET_Y = (REVEAL_HIT_HEIGHT - REVEAL_HANDLE_HEIGHT) / 2;

// ---------------------------------------------------------------------------
// 时序
// ---------------------------------------------------------------------------

/** 指针进入触发区后的显现延迟：滤掉沿左缘移向交通灯 / Dock 的路过 */
export const REVEAL_ENTER_DELAY_MS = 120;
/** 指针离开后的消失延迟 */
export const REVEAL_LEAVE_DELAY_MS = 240;
/** 显现：opacity 0→1 + translateX(-6px)→0 */
export const REVEAL_SHOW_MS = 160;
/** 消失：仅 opacity 1→0，不做位移回缩 */
export const REVEAL_HIDE_MS = 120;
/** 收起后的「提示」相位淡入时长（§5.2.1：收起不播飞行，只淡入把手） */
export const REVEAL_HINT_FADE_MS = 120;
/** 展开时箭头的淡出时长（无底板，因此不做缩放） */
export const REVEAL_EXIT_MS = 100;

/** 收起后把手停留时长：首次使用提示更长一些（只在本机出现一次），之后每次 `900ms` */
export const REVEAL_HOLD_MS = 900;
export const REVEAL_HOLD_FIRST_MS = 2400;

/** 首次收起提示的持久化键（本机只提示一次） */
export const REVEAL_HINT_SEEN_STORAGE_KEY = "sidebarRevealHintSeen";

// ---------------------------------------------------------------------------
// 统一动效曲线（DESIGN.md §4.3）
// ---------------------------------------------------------------------------
//
// 两条曲线同时是 CSS 变量（`--motion-ease-panel` / `--motion-ease-out`，定义在
// `apps/desktop/src/styles.css`）与 WAAPI 关键帧的缓动字符串 —— 两边必须逐字相同，
// 否则「aside 滑出」与「主区滑回」会在中途脱拍。JS 侧只在 WAAPI 用得到
// （`Element.animate` 不接受 `var()`），CSS 侧只在过渡 / 类名里用得到，
// 因此两处都写成常量而不是各写一个字面量。

/** 结构性运动：侧栏滑出 / 滑入、主区 FLIP */
export const EASE_PANEL = "cubic-bezier(0.32, 0.72, 0, 1)";
/** 小元素淡入：箭头显现、aside 淡入、内容容器浮入 */
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

// ---------------------------------------------------------------------------
// 解析函数
// ---------------------------------------------------------------------------

/** 感应触发区高度：240px 与正文区高度 50% 的较小值 */
export function resolveTriggerZoneHeight(bodyHeight: number): number {
  return Math.min(REVEAL_TRIGGER_MAX_HEIGHT, bodyHeight * 0.5);
}

/**
 * `prefers-reduced-motion: reduce`（jsdom / 老 WebView 缺 `matchMedia` 时保守按「不减弱」处理）。
 *
 * 收起 / 展开的侧栏本体动画据此决定「只做 opacity 淡化」还是「位移 + FLIP」。
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 首次收起停留 2400ms，之后每次 900ms */
export function resolveHoldMs(isHintSeen: boolean): number {
  return isHintSeen ? REVEAL_HOLD_MS : REVEAL_HOLD_FIRST_MS;
}

/**
 * 是否已经提示过「收起后箭头在左缘」。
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
