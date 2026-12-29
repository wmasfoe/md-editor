/**
 * @file sidebar-panel-motion.ts
 * @description 折叠 / 展开侧栏的**布局与动效编排器**（DESIGN.md §4.3 / §5.2.1）。
 *
 * 为什么不再动画 `width` / `flex-basis`：
 * 旧实现让 `<aside>` 的宽度在 260ms 里插值，浏览器每一帧都要重新布局主区 —— 正文逐行重新
 * 换行、文件树被压扁，而且整块 opacity 从第一帧就开始掉。现在改成一次性的「布局瞬切 + 只有
 * transform / opacity 的动画」：
 *
 * 1. **t0 一次性切布局**：aside 脱流成覆盖层（`position:absolute; left:0; width:W`），
 *    主区在同一帧拿到终态宽度（收起时自动铺满；展开时用父级 `padding-left` 撑出侧栏的槽）
 *    —— 整段动画期间不再有任何布局变化；
 * 2. **主区 FLIP**：`translateX(dx)`（dx = 旧位置 − 新位置，实测）→ `0`，让内容「看起来没动」
 *    再滑到新位置。transform 加在内容列外层，绝不加在 `.cm-scroller` / `.cm-content` 上；
 *    位移量按**可读列中心**对齐（居中列的文字位置 = 容器中心 − 列宽/2），否则文字会在 t0
 *    先跳半个侧栏宽；
 * 3. **可中断**：一次运动 = 一组 WAAPI 动画 + 一个 `target`。再次触发时调 `reverse()`
 *    （保留当前进度）并翻转 target；动画真正结束时才把布局对齐到 target —— 反向途中布局不变，
 *    因此不会出现位置跳变（两端的渲染位置在数学上恰好重合，见 `finish()` 注释）。
 *
 * 时序（§4.3）：收起 280ms、展开 260ms，全部 `--motion-ease-panel`。
 */

import { useSidebarMotionStore } from "../../app/stores/sidebar-motion-store";
import {
  EASE_OUT,
  EASE_PANEL,
  isNarrowSidebarViewport,
  SIDEBAR_DRAWER_GUTTER,
  SIDEBAR_DRAWER_MAX_WIDTH,
} from "./sidebar-reveal-geometry";
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from "./SidebarResizer";

// ---------------------------------------------------------------------------
// 时序（DESIGN.md §4.3）
// ---------------------------------------------------------------------------

/** 收起：aside 滑出窗口；主区内容列 / 顶栏标题块同曲线滑回 */
export const PANEL_COLLAPSE_MS = 280;
/** 展开：aside 滑入 + 主区回位 */
export const PANEL_EXPAND_MS = 260;
/** 展开时 aside 的整块淡入：只为不在窗口边缘硬冒一条深色边 */
export const PANEL_EXPAND_OPACITY_MS = 100;
/** 展开时内容容器的浮入窗口起点 / 时长（60–240ms） */
export const PANEL_EXPAND_CONTENT_DELAY_MS = 60;
export const PANEL_EXPAND_CONTENT_MS = 180;
/** 展开时内容容器从左侧浮入的距离：`translateX(-8px) → 0` */
export const PANEL_EXPAND_CONTENT_OFFSET_X = 8;
/** `prefers-reduced-motion`：只保留 120ms 的 opacity 淡入淡出 */
export const PANEL_REDUCED_MOTION_MS = 120;

// ---------------------------------------------------------------------------
// DOM 契约（标记写在 App.tsx / AppSidebar / AppWindowChrome 上）
// ---------------------------------------------------------------------------

/** 侧栏根节点（`AppSidebar` 的 `<aside>`） */
export const SIDEBAR_PANEL_SELECTOR = "[data-sidebar-surface]";
/** 主区内容列外层：FLIP 的落点，不碰 CodeMirror 自己的滚动 / 内容节点 */
export const SIDEBAR_CONTENT_FLIP_SELECTOR = "[data-sidebar-flip-content]";
/** 顶栏标题块：宽度随主区变化，必须跟着内容列一起 FLIP */
export const SIDEBAR_TITLE_FLIP_SELECTOR = "[data-sidebar-flip-title]";
/** aside 内部的内容容器：展开时整块浮入（不逐行 stagger） */
export const SIDEBAR_PANEL_CONTENT_SELECTOR = "[data-sidebar-panel-content]";

/** 动画期间临时写在 aside 上的内联属性；结束时必须逐条清掉，不留残留。
 *  ⚠️ 必须是 **CSS 属性名**（连字符小写）：`style.removeProperty("zIndex")` 静默无效，
 *  会把 `z-index` / `will-change` 永久留在节点上。 */
const ASIDE_MOTION_STYLES = [
  "position",
  "left",
  "top",
  "bottom",
  "width",
  "z-index",
  "will-change",
  "transform",
  "opacity",
] as const;

/** transform 相关临时属性（主区 / 标题块） */
const FLIP_MOTION_STYLES = ["transform", "will-change"] as const;

/** 内容列宽度变化小于该值视为「没变」，不做 FLIP（避免亚像素抖动被放大成位移） */
const FLIP_MIN_DELTA_PX = 0.5;

// ---------------------------------------------------------------------------
// 纯几何
// ---------------------------------------------------------------------------

export interface FlipRect {
  readonly left: number;
  readonly width: number;
}

/**
 * FLIP 位移：`旧位置 − 新位置`。
 *
 * `anchor` 决定「位置」取左缘还是中心 —— 关键是让**被看见的内容**原地不动：
 * - 顶栏标题块是 `flex-1` + 居中排版，容器变宽时可见文字移动的是中心；
 * - 主区内容列同样是**居中可读列**（`DESIGN.md` §6：`.cm-content` 全宽 + 对称内边距形成
 *   最大 `820px` 的可读列），它的左缘是主区左缘、随侧栏一起跳，但文字的横向位置等于
 *   「容器中心 − 可读列宽/2」，所以也必须按中心对齐。
 *
 * 用左缘会怎样（实测 1280×720、侧栏 272）：文字在 t0 先向右跳 `136px`，再用 280ms 滑回来
 * —— 比不动更难看。中心对齐下文字全程只做一次 `136px` 的左移（= 半个侧栏宽），与侧栏
 * 同曲线同时到位。
 */
export function resolveFlipDelta(
  before: FlipRect,
  after: FlipRect,
  anchor: "left" | "center" = "left",
): number {
  if (anchor === "center") {
    return before.left + before.width / 2 - (after.left + after.width / 2);
  }
  return before.left - after.left;
}

/** 内容列宽度真的变了才做 FLIP（窄窗抽屉模式本来就没有回流） */
export function shouldRunFlip(before: FlipRect | null, after: FlipRect | null): boolean {
  if (!before || !after) {
    return false;
  }
  return Math.abs(after.width - before.width) > FLIP_MIN_DELTA_PX;
}

/**
 * 侧栏展开宽度（px）。
 *
 * 与 `AppSidebar` 的类名一一对应：`≥960px` 夹取在 `[220, 420]`；`<960px` 抽屉模式取
 * `min(声明宽度, 100vw − 64px)`。收起态拿不到 aside 的实际宽度（那时它是 `w-0`），
 * 所以展开方向必须由这个纯函数解析，而不是量一个 0。
 */
export function resolvePanelWidth(
  declaredWidth: number,
  viewportWidth: number,
  isDrawer = viewportWidth < SIDEBAR_DRAWER_MAX_WIDTH,
): number {
  const declared =
    Number.isFinite(declaredWidth) && declaredWidth > 0 ? declaredWidth : SIDEBAR_DEFAULT_WIDTH;
  if (isDrawer) {
    return Math.min(declared, Math.max(0, viewportWidth - SIDEBAR_DRAWER_GUTTER));
  }
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, declared));
}

// ---------------------------------------------------------------------------
// 快照（t0 切布局之前测量）
// ---------------------------------------------------------------------------

export interface PanelSnapshot {
  /** 窄窗抽屉（aside 本来就是覆盖层）：不重排主区、不做 FLIP */
  readonly isDrawer: boolean;
  /** 桌面分栏状态：t0 之前侧栏是否真的占了宽度（用于识别「同帧两连击」） */
  readonly panelShown: boolean;
  readonly panelWidth: number;
  readonly content: FlipRect | null;
  readonly title: FlipRect | null;
}

const EMPTY_SNAPSHOT: PanelSnapshot = {
  isDrawer: false,
  panelShown: false,
  panelWidth: SIDEBAR_DEFAULT_WIDTH,
  content: null,
  title: null,
};

function readFlipRect(element: HTMLElement | null): FlipRect | null {
  if (!element) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) {
    return null;
  }
  return { left: rect.left, width: rect.width };
}

/**
 * 在**布局切换之前**测量（调用方必须在改 `isSidebarVisible` 之前调用）。
 *
 * 切完布局再量就只会量到终点，所以快照必须在改状态之前拍。
 */
export function capturePanelSnapshot(): PanelSnapshot {
  if (typeof document === "undefined") {
    return EMPTY_SNAPSHOT;
  }
  const aside = document.querySelector<HTMLElement>(SIDEBAR_PANEL_SELECTOR);
  const content = document.querySelector<HTMLElement>(SIDEBAR_CONTENT_FLIP_SELECTOR);
  const title = document.querySelector<HTMLElement>(SIDEBAR_TITLE_FLIP_SELECTOR);
  const viewportWidth = typeof window === "undefined" ? 0 : window.innerWidth;
  const measuredWidth = aside?.getBoundingClientRect().width ?? 0;
  const declaredWidth = Number.parseFloat(
    aside?.style.getPropertyValue("--app-sidebar-width") ?? "",
  );
  // innerWidth is rounded to an integer; CSS mode comes from the media query.
  const isDrawer = isNarrowSidebarViewport();
  return {
    isDrawer,
    panelShown: measuredWidth > FLIP_MIN_DELTA_PX,
    panelWidth:
      measuredWidth > FLIP_MIN_DELTA_PX
        ? measuredWidth
        : resolvePanelWidth(declaredWidth, viewportWidth, isDrawer),
    content: readFlipRect(content),
    title: readFlipRect(title),
  };
}

// ---------------------------------------------------------------------------
// 编排器
// ---------------------------------------------------------------------------

export type PanelDirection = "collapse" | "expand";
export type PanelTarget = "collapsed" | "expanded";

export interface PanelMotionRequest {
  readonly id: number;
  readonly direction: PanelDirection;
  readonly reducedMotion: boolean;
  readonly snapshot: PanelSnapshot;
}

interface PanelElements {
  readonly aside: HTMLElement;
  readonly parent: HTMLElement;
  readonly content: HTMLElement | null;
  readonly title: HTMLElement | null;
  readonly asideContent: HTMLElement | null;
}

interface ActivePanelMotion {
  requestId: number;
  target: PanelTarget;
  readonly elements: PanelElements;
  readonly animations: Animation[];
  readonly primary: Animation | null;
  timer: number;
  settled: boolean;
}

function resolveTarget(direction: PanelDirection): PanelTarget {
  return direction === "expand" ? "expanded" : "collapsed";
}

function resolvePanelElements(): PanelElements | null {
  if (typeof document === "undefined") {
    return null;
  }
  const aside = document.querySelector<HTMLElement>(SIDEBAR_PANEL_SELECTOR);
  const parent = aside?.parentElement ?? null;
  if (!aside || !parent) {
    return null;
  }
  return {
    aside,
    parent,
    content: document.querySelector<HTMLElement>(SIDEBAR_CONTENT_FLIP_SELECTOR),
    title: document.querySelector<HTMLElement>(SIDEBAR_TITLE_FLIP_SELECTOR),
    asideContent: aside.querySelector<HTMLElement>(SIDEBAR_PANEL_CONTENT_SELECTOR),
  };
}

function clearInlineStyles(element: HTMLElement | null, properties: readonly string[]): void {
  if (!element) {
    return;
  }
  for (const property of properties) {
    element.style.removeProperty(property);
  }
}

/**
 * 侧栏折叠 / 展开编排器（单例）。
 *
 * 只碰 DOM 与 WAAPI，不做 React 状态；`request` 由 `sidebar-visibility` 在**切换状态之前**
 * 组装（含 t0 快照），`useSidebarPanelMotion` 在 React 提交之后、绘制之前调用 `start()`。
 */
class SidebarPanelMotion {
  private active: ActivePanelMotion | null = null;

  /** React 提交后调用：一次性切布局 + 启动动画，或按当前进度反向 */
  start(request: PanelMotionRequest): void {
    if (this.active) {
      if (this.active.requestId === request.id) {
        return;
      }
      this.reverse(this.active, request);
      return;
    }

    // 同一帧内的两连击（收起→展开 / 展开→收起）会在提交前互相覆盖 request：
    // 侧栏的 DOM 状态从没变过，就不要凭空播一遍动画。
    if (request.snapshot.panelShown === (request.direction === "expand")) {
      useSidebarMotionStore.getState().settle();
      return;
    }

    const elements = resolvePanelElements();
    if (!elements) {
      useSidebarMotionStore.getState().settle();
      return;
    }
    this.beginFresh(request, elements);
  }

  /** 动画进行中 / 测试用：读取当前目标 */
  getActiveTarget(): PanelTarget | null {
    return this.active?.target ?? null;
  }

  /** 取消并直接落终态（resize / 卸载） */
  cancelToTerminal(): void {
    const active = this.active;
    if (!active) {
      return;
    }
    this.finish(active);
  }

  private reverse(active: ActivePanelMotion, request: PanelMotionRequest): void {
    const target = resolveTarget(request.direction);
    active.requestId = request.id;
    if (active.target === target) {
      return;
    }
    active.target = target;
    for (const animation of active.animations) {
      try {
        animation.reverse();
      } catch {
        // 个别 WebView 上 reverse() 不可用：退回「重新开始一组动画」代价更大，
        // 交给兜底定时器把布局对齐到新目标即可。
      }
    }
  }

  private beginFresh(request: PanelMotionRequest, elements: PanelElements): void {
    const { direction, reducedMotion, snapshot } = request;
    const collapsing = direction === "collapse";
    const width = snapshot.panelWidth;

    // 1) 一次性切到目标布局：aside 脱流成覆盖层，主区立刻拿到终态宽度。
    //    展开时 aside 脱流会让主区回到全宽，所以要用父级 padding 把侧栏的槽先撑出来。
    const asideStyle = elements.aside.style;
    asideStyle.position = "absolute";
    asideStyle.left = "0px";
    asideStyle.top = "0px";
    asideStyle.bottom = "0px";
    asideStyle.width = `${width}px`;
    asideStyle.zIndex = "30";
    asideStyle.willChange = "transform";
    if (!snapshot.isDrawer) {
      elements.parent.style.paddingLeft = collapsing ? "0px" : `${width}px`;
    }

    // 2) 切完布局再读终点，据此算出 FLIP 位移（两处都按中心对齐，见 resolveFlipDelta）
    const useFlip = !snapshot.isDrawer && !reducedMotion;
    const afterContent = readFlipRect(elements.content);
    const afterTitle = readFlipRect(elements.title);
    const flipContent =
      useFlip && shouldRunFlip(snapshot.content, afterContent)
        ? resolveFlipDelta(snapshot.content!, afterContent!, "center")
        : 0;
    const flipTitle =
      useFlip && shouldRunFlip(snapshot.title, afterTitle)
        ? resolveFlipDelta(snapshot.title!, afterTitle!, "center")
        : 0;

    // 3) 起点内联值（WAAPI 不可用时这就是终态起点，随后立即 finish）
    const asideStartX = collapsing ? 0 : -width;
    asideStyle.transform = `translateX(${asideStartX}px)`;
    if (elements.content && flipContent !== 0) {
      elements.content.style.transform = `translateX(${flipContent}px)`;
      elements.content.style.willChange = "transform";
    }
    if (elements.title && flipTitle !== 0) {
      elements.title.style.transform = `translateX(${flipTitle}px)`;
      elements.title.style.willChange = "transform";
    }

    const animations: Animation[] = [];
    const run = (
      element: Element | null,
      keyframes: Keyframe[],
      options: KeyframeAnimationOptions,
    ) => {
      if (!element || typeof element.animate !== "function") {
        return null;
      }
      try {
        const animation = element.animate(keyframes, options);
        animations.push(animation);
        return animation;
      } catch (error) {
        console.warn("侧栏折叠动效不可用，直接落终态", error);
        return null;
      }
    };

    let primary: Animation | null = null;
    if (reducedMotion) {
      // 减弱动态：不位移、不缩放、不飞；aside 原地淡出 / 淡入后落终态。
      asideStyle.transform = "translateX(0px)";
      primary = run(
        elements.aside,
        [{ opacity: collapsing ? 1 : 0 }, { opacity: collapsing ? 0 : 1 }],
        { duration: PANEL_REDUCED_MOTION_MS, easing: EASE_OUT, fill: "both" },
      );
    } else if (collapsing) {
      primary = run(
        elements.aside,
        [{ transform: "translateX(0px)" }, { transform: `translateX(${-width}px)` }],
        { duration: PANEL_COLLAPSE_MS, easing: EASE_PANEL, fill: "both" },
      );
      run(
        elements.content,
        [{ transform: `translateX(${flipContent}px)` }, { transform: "translateX(0px)" }],
        {
          duration: PANEL_COLLAPSE_MS,
          easing: EASE_PANEL,
          fill: "both",
        },
      );
      run(
        elements.title,
        [{ transform: `translateX(${flipTitle}px)` }, { transform: "translateX(0px)" }],
        {
          duration: PANEL_COLLAPSE_MS,
          easing: EASE_PANEL,
          fill: "both",
        },
      );
    } else {
      // 展开：aside 滑入 + 整块淡入；内容容器 60–240ms 浮入。
      primary = run(
        elements.aside,
        [{ transform: `translateX(${-width}px)` }, { transform: "translateX(0px)" }],
        { duration: PANEL_EXPAND_MS, easing: EASE_PANEL, fill: "both" },
      );
      run(elements.aside, [{ opacity: 0 }, { opacity: 1 }], {
        duration: PANEL_EXPAND_OPACITY_MS,
        easing: EASE_OUT,
        fill: "both",
      });
      run(
        elements.asideContent,
        [
          { transform: `translateX(-${PANEL_EXPAND_CONTENT_OFFSET_X}px)`, opacity: 0 },
          { transform: "translateX(0px)", opacity: 1 },
        ],
        {
          duration: PANEL_EXPAND_CONTENT_MS,
          delay: PANEL_EXPAND_CONTENT_DELAY_MS,
          easing: EASE_OUT,
          fill: "both",
        },
      );
      run(
        elements.content,
        [{ transform: `translateX(${flipContent}px)` }, { transform: "translateX(0px)" }],
        {
          duration: PANEL_EXPAND_MS,
          easing: EASE_PANEL,
          fill: "both",
        },
      );
      run(
        elements.title,
        [{ transform: `translateX(${flipTitle}px)` }, { transform: "translateX(0px)" }],
        {
          duration: PANEL_EXPAND_MS,
          easing: EASE_PANEL,
          fill: "both",
        },
      );
    }

    if (animations.length === 0) {
      // 一条动画都没跑起来（老 WebView 不支持 WAAPI）：直接落终态，不留中间姿态。
      this.finish({
        requestId: request.id,
        target: resolveTarget(direction),
        elements,
        animations: [],
        primary: null,
        timer: 0,
        settled: false,
      });
      return;
    }

    const motion: ActivePanelMotion = {
      requestId: request.id,
      target: resolveTarget(direction),
      elements,
      animations,
      primary,
      timer: 0,
      settled: false,
    };
    this.active = motion;

    // 主动画的 `finish` 是交接时刻；定时器兜底（`finished` 在某些 WebView 上会丢）。
    const settle = () => this.finish(motion);
    if (primary) {
      primary.finished.then(settle).catch(() => undefined);
      primary.onfinish = settle;
    }
    motion.timer = window.setTimeout(
      settle,
      (reducedMotion ? PANEL_REDUCED_MOTION_MS : PANEL_EXPAND_MS) + 400,
    );
    if (motion.primary === null) {
      settle();
    }
  }

  /**
   * 落终态并清理临时属性。
   *
   * 为什么反向途中不改布局、只在结束时对齐：两组终态在动画两端的**渲染位置**恰好重合
   * （收起结束 α=1：aside overlay `x=0,translateX(-W)` ≡ 文档流宽 0；展开结束 α=0：
   * aside overlay `x=0,translateX(0)` ≡ 文档流宽 W；内容列 `translateX(0)` ≡ 新自然位置）。
   * 因此「动画跑完 → 去掉内联覆盖 → React 的类接管」不会产生任何一帧跳变，
   * 中途反向也就只需要翻转 target 与 `reverse()`，无需重算任何几何。
   */
  private finish(motion: ActivePanelMotion): void {
    if (motion.settled) {
      return;
    }
    motion.settled = true;
    window.clearTimeout(motion.timer);
    for (const animation of motion.animations) {
      try {
        animation.cancel();
      } catch {
        // cancel 失败只意味着动画对象已结束，不影响清理。
      }
    }
    const { aside, parent, content, title } = motion.elements;
    clearInlineStyles(aside, ASIDE_MOTION_STYLES);
    clearInlineStyles(content, FLIP_MOTION_STYLES);
    clearInlineStyles(title, FLIP_MOTION_STYLES);
    parent.style.removeProperty("padding-left");
    // `inert` / 指针穿透由 React 侧按「折叠态 + 是否在动」推导，这里不改。
    if (this.active === motion) {
      this.active = null;
    }
    useSidebarMotionStore.getState().settle();
  }
}

/** 单例：同一时刻只允许一段侧栏运动（新请求会先反向旧的那段） */
export const sidebarPanelMotion = new SidebarPanelMotion();
