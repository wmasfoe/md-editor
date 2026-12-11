/**
 * @file sidebar-reveal-geometry.ts
 * @description 折叠态左缘展开箭头（`CollapsedSidebarReveal`）与收起飞行动效（`SidebarFlightLayer`）
 * 共用的几何 / 时序事实来源。
 *
 * 为什么单独抽一个模块：飞行 ghost 的落点不能再等真箭头挂载后再 `getBoundingClientRect()`
 * —— 那会在飞行结束的那一帧才拿到位置，交接必然错帧。落点必须由**布局常量**解析计算，
 * 而真箭头自身的布局、e2e 的几何断言、以及 ghost 的关键帧都要消费同一组常量；
 * 任何一处各写一份数字都会在窗口尺寸变化后漂移成 1–2px 的跳变。
 *
 * 规范依据：`DESIGN.md` §4.1 / §4.3 / §5.2.1。
 */

// ---------------------------------------------------------------------------
// 墨迹（glyph）几何
// ---------------------------------------------------------------------------

/**
 * 箭头 SVG 盒子：`32 × 40`（定稿 2× 档；`viewBox="0 0 16 20"` 与路径坐标一一对应，
 * 盒子由 1× 的 `16 × 20` 等比放大而来，路径 `d` 不变）。
 *
 * 盒子只是画布，不是视觉：真正被看见的只有那条 `fill="currentColor"` 的路径墨迹。
 * 2× 下盒子留白（左侧 `8px`、右侧 `10.2px`、上下各 `3.5px`）让「两端细、交点粗」的手写箭头
 * 在任意 DPR 下都不贴边被裁。
 */
export const REVEAL_ICON_BOX_WIDTH = 32;
export const REVEAL_ICON_BOX_HEIGHT = 40;

/**
 * 定稿路径的墨迹包围盒（对 `SIDEBAR_ARROW_PATH` 采样 4000 点/段得到，再按 2× 渲染放大）。
 *
 * 数值必须与路径 / 渲染倍数同步修改：飞行落地交接与原生像素比对都以它为准 ——
 * 「盒子中心」`(16, 20)` 与「墨迹中心」`(14.915, 20)` 差 `1.085px`，
 * 拿盒子中心去量像素会稳定偏右一格多，这正是交接「看起来抖了一下」的经典来源。
 */
export const REVEAL_ICON_INK_LEFT = 8.01;
export const REVEAL_ICON_INK_WIDTH = 13.81;
export const REVEAL_ICON_INK_HEIGHT = 32.976;
export const REVEAL_ICON_INK_CENTER_X = REVEAL_ICON_INK_LEFT + REVEAL_ICON_INK_WIDTH / 2;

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
/** 视觉盒子中心在 x 轴上的位置（飞行落点与焦点环同心计算都消费它） */
export const REVEAL_HANDLE_CENTER_X = REVEAL_HANDLE_INSET_X + REVEAL_HANDLE_WIDTH / 2;
/** 视觉盒子中心在 y 轴上的位置（相对正文区顶）：盒子本身垂直居中 */
export const REVEAL_HANDLE_CENTER_Y_OFFSET = REVEAL_HANDLE_HEIGHT / 2;

/** 统一顶栏高度：正文区从它下方开始（`h-11`） */
export const SIDEBAR_TITLE_BAR_HEIGHT = 44;

/** 桌面分栏 / 窄窗抽屉的分界宽度：`< 960px` 时侧栏是覆盖抽屉，不参与主区重排 */
export const SIDEBAR_DRAWER_MAX_WIDTH = 960;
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
// 收起飞行动效几何
// ---------------------------------------------------------------------------

/**
 * 起飞处沿用的按钮反馈底色：`28 × 28`、`8px` 圆角。
 *
 * 飞行**不做形体形变**（旧的 `scale(1.75, 0.4375)` 把按钮拉成 16×64 底板，
 * 那是被下线的那一版视觉）。这块 28×28 的圆角底色只负责「从按钮原位起飞」的连续性，
 * 在原背景淡出的时段（`0–140ms`）退掉，落地只剩箭头。
 */
export const FLIGHT_PLATE_SIZE = 28;
export const FLIGHT_PLATE_RADIUS = 8;

/** 顶栏收起按钮的图标盒子（`size-3.5`）：`14px`，是飞行起点的视觉尺度 */
export const COLLAPSE_ICON_BOX_SIZE = 14;
/**
 * Heroicons `chevron-left` 的墨迹高度比：`24` 单元 viewBox、y 轴 `7.5–19.5`、`1.5` 圆头描边
 * → 墨迹高 `12 + 1.5 = 13.5`，即 `13.5 / 24`。
 */
const COLLAPSE_ICON_INK_HEIGHT_RATIO = 13.5 / 24;
/**
 * ghost 起飞尺度：让新箭头的**墨迹高度**与顶栏那枚 chevron 的墨迹高度相等。
 *
 * 两者笔形不同（顶栏保留原线性 chevron，左缘是 112° 填充路径），无法逐像素重合，
 * 所以只对齐「被看见的高度」：`14 × 13.5 / 24 ≈ 7.88px`，约为 2× 墨迹高 `32.976px` 的 `0.239×`。
 * 飞行中它长到 `scale(1)`，落地与真箭头同帧交接。
 */
export const FLIGHT_ICON_START_SCALE =
  (COLLAPSE_ICON_BOX_SIZE * COLLAPSE_ICON_INK_HEIGHT_RATIO) / REVEAL_ICON_INK_HEIGHT;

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
/** 收起提示（不飞行时）的淡入时长 */
export const REVEAL_HINT_FADE_MS = 120;
/** 展开时箭头的淡出时长（无底板，因此不做缩放） */
export const REVEAL_EXIT_MS = 100;

/** 飞行总时长：比侧栏收起 280ms 多 80ms，让眼睛跟着 ghost 落点 */
export const FLIGHT_DURATION_MS = 360;
/** 起飞底色（28×28 按钮反馈面）的退场时长：与旧版背景淡入同一时段（0–140ms） */
export const FLIGHT_PLATE_FADE_MS = 140;
/** 图标旋转窗口：60–280ms */
export const FLIGHT_ICON_DELAY_MS = 60;
export const FLIGHT_ICON_MS = 220;
/** 交接兜底：`animation.finished` 丢失时用定时器强制落地，确保 ghost 不残留 */
export const FLIGHT_HANDOFF_TIMEOUT_MS = 400;

// ---------------------------------------------------------------------------
// 统一动效曲线（DESIGN.md §4.3）
// ---------------------------------------------------------------------------
//
// 三组曲线同时是 CSS 变量（`--motion-ease-*`，定义在 `apps/desktop/src/styles.css`）
// 与 WAAPI 关键帧的缓动字符串 —— 两边必须逐字相同，否则「aside 滑出」与「主区滑回」
// 会在中途脱拍。JS 侧只在 WAAPI 用得到（`Element.animate` 不接受 var()），
// CSS 侧只在过渡 / 类名里用得到，因此两处都写成常量而不是各写一个字面量。

/** 结构性运动：侧栏滑出 / 滑入、主区 FLIP、ghost 的 X 轴与尺寸 */
export const EASE_PANEL = "cubic-bezier(0.32, 0.72, 0, 1)";
/** 小元素淡入：箭头显现、aside 淡入、内容容器浮入 */
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
/** 图标旋转（‹ 变 ›） */
export const EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.2, 1)";
/** ghost 的 Y 轴：起步慢，与 X 合成为「先贴左、再向下钩」的弧 */
export const EASE_FLIGHT_Y = "cubic-bezier(0.5, 0, 0.2, 1)";

/** 落地后箭头停留时长（首次使用提示更长一些，只在本机出现一次） */
export const REVEAL_HOLD_MS = 900;
export const REVEAL_HOLD_FIRST_MS = 2400;

/** 距上一次侧栏切换小于该值时不再飞（快速连按不堆叠 ghost） */
export const RAPID_TOGGLE_MS = 1500;

/** 首次收起提示的持久化键（本机只提示一次） */
export const REVEAL_HINT_SEEN_STORAGE_KEY = "sidebarRevealHintSeen";

/** 顶行收起按钮的定位钩子：飞行起点取它的矩形（§5 要求加这个 data 属性） */
export const REVEAL_COLLAPSE_BUTTON_SELECTOR = "[data-sidebar-collapse-button]";

// ---------------------------------------------------------------------------
// 解析函数
// ---------------------------------------------------------------------------

/**
 * 正文区起点：有悬浮标题栏时顶栏下方 44px，否则贴顶。
 *
 * 不碰顶栏拖拽区：箭头容器在这条线以下，顶栏 44px 内没有任何命中（§12.3）。
 */
export function resolveRevealBodyTop(hasTitleBar: boolean): number {
  return hasTitleBar ? SIDEBAR_TITLE_BAR_HEIGHT : 0;
}

/** 箭头 / ghost 落点的中心 y：正文区垂直中点（不是窗口中点） */
export function resolveRevealCenterY(viewportHeight: number, hasTitleBar: boolean): number {
  const top = resolveRevealBodyTop(hasTitleBar);
  return top + (viewportHeight - top) / 2;
}

/** 视觉盒子的左上角 y：中心减去盒高的一半 */
export function resolveRevealHandleTop(viewportHeight: number, hasTitleBar: boolean): number {
  return resolveRevealCenterY(viewportHeight, hasTitleBar) - REVEAL_HANDLE_CENTER_Y_OFFSET;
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

/** 收起按钮矩形中心（飞行起点）；按钮不在 DOM / 不可见时返回 null，调用方退化为「停驻提示」 */
export function readCollapseButtonCenter(): { x: number; y: number; color: string } | null {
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
  const icon = button.querySelector("svg");
  const iconRect = icon?.getBoundingClientRect();
  return {
    x:
      iconRect && iconRect.width > 0
        ? iconRect.left + iconRect.width / 2
        : rect.left + rect.width / 2,
    y:
      iconRect && iconRect.height > 0
        ? iconRect.top + iconRect.height / 2
        : rect.top + rect.height / 2,
    color: getComputedStyle(button).color,
  };
}
