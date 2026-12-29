import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "@md-editor/i18n";
import { useAppSettings } from "../../app/settings-context";
import { MAIN_EDITOR_TITLE_BAR_TOP_CLASS } from "../../app/window-chrome-metrics";
import { keyboardShortcutLabel } from "../../app/settings/app-settings";
import {
  useSidebarChromeStore,
  type SidebarRevealHold,
} from "../../app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../app/stores/sidebar-motion-store";
import { cx } from "../../lib/cx";
import { usePrefersReducedMotion } from "../../lib/use-prefers-reduced-motion";
import { SidebarRevealArrow } from "./SidebarRevealArrow";
import {
  REVEAL_ENTER_DELAY_MS,
  REVEAL_EXIT_MS,
  REVEAL_HANDLE_HEIGHT,
  REVEAL_HANDLE_INSET_X,
  REVEAL_HANDLE_WIDTH,
  REVEAL_HIDE_MS,
  REVEAL_LEAVE_DELAY_MS,
  REVEAL_TRIGGER_MAX_HEIGHT,
  REVEAL_TRIGGER_WIDTH,
} from "./sidebar-reveal-geometry";
import { REVEAL_ARROW_INTERACTIVE_CLASS, REVEAL_ARROW_REST_CLASS } from "./sidebar-reveal-visuals";
import {
  canHandOffSidebarFocus,
  isKeyboardFocusVisible,
  SIDEBAR_FOCUS_VACATES_ATTRS,
} from "./sidebar-focus";

export interface CollapsedSidebarRevealProps {
  /** 有悬浮标题栏时容器从顶栏下方 40px 开始，不侵占拖拽区 */
  readonly hasTitleBar: boolean;
  /** 侧栏是否折叠；false 时播 100ms 淡出后卸载（§8.1：展开不飞回） */
  readonly isCollapsed: boolean;
  readonly onReveal: () => void;
}

/**
 * 箭头的显现相位。
 *
 * - `hidden`：静止。宽窗 opacity 0；窄窗（<960px）常驻 0.32；
 * - `reveal`：指针显现 —— opacity + `translateX(-6px)→0`，160ms；
 * - `hint`：收起后的提示 —— 仅 120ms opacity 淡入，停留窗口结束后淡出；
 * - `fading`：退场 —— 仅 opacity，120ms，不做位移回缩。
 *
 * 概念上它们对应规范里的状态机 `hidden / pending / shown / leaving`：
 * `pending` 期间 DOM 仍是 `hidden`（还在 120ms 意图延迟里），`shown` 的两个来源分别是
 * `reveal`（指针）与 `hint`（收起提示）。
 */
type RevealPhase = "hidden" | "reveal" | "hint" | "fading";

function phaseClassName(phase: RevealPhase, reducedMotion: boolean): string {
  // 注意：时长 / 曲线一律写成静态类名 —— Tailwind 只能扫描源码里的字面量类名，
  // 用模板串拼 `duration-${n}` 会静默生成不出 CSS。这里的 160 / 120 / 100
  // 与 `sidebar-reveal-geometry.ts` 的常量一一对应（那边的常量给测试与文档用）。
  switch (phase) {
    case "hidden":
      // 静止态：窄窗保留 0.32 的可发现性（P1），宽窗完全隐藏。
      // 隐藏时把 translate 归位到 -6px —— 此刻 opacity 已为 0，肉眼不可见，
      // 下次显现才能从左边滑进来。窄窗例外：那时箭头是「常驻半透明」的可见控件，
      // 不能把自己推出窗口左缘（否则 32px 只剩 26px）。
      return "pointer-events-none -translate-x-1.5 opacity-0 transition-[opacity] duration-120 ease-out max-[960px]:pointer-events-auto max-[960px]:translate-x-0 max-[960px]:opacity-[0.32]";
    case "reveal":
      return reducedMotion
        ? // 减弱动效：不位移，只 100ms 淡入（§9）
          "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-100 ease-out"
        : "pointer-events-auto translate-x-0 opacity-100 transition-[opacity,transform] duration-160 ease-[var(--motion-ease-out)]";
    case "hint":
      return reducedMotion
        ? "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-100 ease-out"
        : "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-120 ease-out";
    case "fading":
      return reducedMotion
        ? "pointer-events-none translate-x-0 opacity-0 transition-[opacity] duration-100 ease-out"
        : "pointer-events-none translate-x-0 opacity-0 transition-[opacity] duration-120 ease-out";
  }
}

/**
 * 展开时箭头的退场：100ms 淡出 + `scale(0.96)`（origin left center）。
 *
 * 把手视觉只剩一条墨迹，缩放幅度必须很小 —— 它读作「按下去的一块实体被带走」，
 * 而不是「图形缩没了」；`prefers-reduced-motion` 下取消缩放，只留 opacity。
 */
function exitClassName(reducedMotion: boolean): string {
  return reducedMotion
    ? "pointer-events-none translate-x-0 opacity-0 origin-left transition-[opacity] duration-100 ease-out"
    : "pointer-events-none translate-x-0 scale-[0.96] opacity-0 origin-left transition-[opacity,transform] duration-100 ease-[var(--motion-ease-out)]";
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * 停留窗口（`hold.from → hold.until`）的**渲染期**推导。
 *
 * 为什么不用 `setTimeout` + `setState`：收起时 `hold.from` 就是「当下」，store 更新会同步触发
 * 一次渲染 —— 只要在渲染期判断窗口，把手在**同一帧**就进入提示相位，不必多等一帧。
 * 定时器只负责在 `until` 边界推一次重渲染（`from` 已在过去，无需再等）。
 */
function useHoldWindow(hold: SidebarRevealHold | null): { readonly active: boolean } {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!hold) {
      return;
    }
    const now = nowMs();
    const timers: number[] = [];
    if (now < hold.from) {
      timers.push(window.setTimeout(() => tick((value) => value + 1), hold.from - now));
    }
    if (now < hold.until) {
      // +1ms：保证回调落在窗口外，避免被同一毫秒的边界判断吞掉。
      timers.push(window.setTimeout(() => tick((value) => value + 1), hold.until - now + 1));
    }
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [hold]);

  const now = nowMs();
  return { active: hold !== null && now >= hold.from && now < hold.until };
}

/**
 * 折叠态左缘展开箭头（只负责展开）。
 *
 * 三层结构，视觉与命中彻底解耦（§3.4）：
 * 1. 感应热区 `32 × min(240px, 正文区 50%)`：**纯几何区域**，`pointer-events: none`，
 *    只用来回答「指针在不在左缘」，不接收任何事件 —— 点击不经它展开；
 * 2. 视觉盒子 `32 × 60`，距窗口左缘 `0.5px`，**无底板、无边框、无投影**，
 *    里面只有一条 `32 × 40` 的填充箭头墨迹（`--theme-muted`）；
 * 3. 透明可点击面积 `32 × 96`（伪元素：上下各外扩 18，宽度跟随视觉盒，不再向右外扩）。
 *
 * 能叫回侧栏的只有两处（这一点容易被上面那条热区描述误导）：视觉把手本身（它的透明外翻
 * 命中区落在热区之内），以及**侧栏动画进行中**那次 window 级「点左缘 = 再次展开」的兜底；
 * 静息态的点击一律落到正文，不拦截光标 / 选词。
 *
 * **指针追踪走 window 级 `pointermove` + 热区矩形命中测试**，不依赖 `pointerenter`：
 * 元素在静止指针下新出现时，浏览器不会补发 enter 事件（这正是旧版「第一次 hover 不显示」、
 * 「折叠动画期间 hover / 点击没反应」的根因）。热区挂载时、侧栏动画结束时、停留窗口结束时
 * 各复检一次当前坐标，因此「指针全程没动过」也能得到正确状态。
 *
 * 时序：进入 120ms 延迟才显现（滤掉沿左缘路过），离开 240ms 后才消失，
 * 期间指针在箭头上或键盘聚焦都不消失。
 */
export function CollapsedSidebarReveal({
  hasTitleBar,
  isCollapsed,
  onReveal,
}: CollapsedSidebarRevealProps) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const reducedMotion = usePrefersReducedMotion();
  const hold = useSidebarChromeStore((state) => state.hold);
  const holdWindow = useHoldWindow(hold);
  const isPanelAnimating = useSidebarMotionStore((state) => state.active);

  const [isLeaving, setIsLeaving] = useState<"idle" | "fading" | "hidden">("hidden");
  const [isPointerInside, setIsPointerInside] = useState(false);
  const [isPointerRevealed, setIsPointerRevealed] = useState(false);
  /** 键盘焦点（`:focus-visible`）才算显现意图；见下方 `wantVisible` */
  const [isKeyboardFocused, setIsKeyboardFocused] = useState(false);
  /** 点击展开后，指针离开触发区一次之前不再显现（避免展开时闪回） */
  const [isSuppressed, setIsSuppressed] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [isMounted, setIsMounted] = useState(isCollapsed);

  const triggerRef = useRef<HTMLDivElement>(null);
  const handleButtonRef = useRef<HTMLButtonElement>(null);
  /** 最后一次已知指针坐标（window 级追踪；页面加载后指针没动过时为 null） */
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  /**
   * 收起时没有编辑器可接手（欢迎页）→ 焦点回落到这把手上（§9）。
   *
   * 放在这里而不是让播报区直接 `querySelector`：把手是「折叠态才挂载」的，请求常常先到、
   * DOM 后到；用 store 序号 + `isMounted` 一起消费，挂载晚一帧也不会丢。
   */
  const handleFocusRequest = useSidebarChromeStore((state) => state.handleFocusRequest);
  const handledHandleFocus = useRef(handleFocusRequest);
  useEffect(() => {
    if (!isMounted || handleFocusRequest === handledHandleFocus.current) {
      return;
    }
    const collapseMotionId = useSidebarMotionStore.getState().request?.id;
    const frame = window.requestAnimationFrame(() => {
      handledHandleFocus.current = handleFocusRequest;
      // The reveal button can still be fading out after the user reopens the drawer.
      if (
        useSidebarMotionStore.getState().request?.id === collapseMotionId &&
        canHandOffSidebarFocus()
      ) {
        handleButtonRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isMounted, handleFocusRequest]);

  /**
   * 坐标是否落在感应热区内（热区矩形恒定 `32 × min(240px, 50%)`）。
   *
   * 热区只作为一个**几何区域**存在，不参与命中测试（`pointer-events: none`）；
   * 所有指针判定都从这里算，`pointerenter` 一律不用。
   */
  const isPointInsideTrigger = useCallback((x: number, y: number) => {
    const trigger = triggerRef.current;
    if (!trigger) {
      return false;
    }
    const rect = trigger.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom
    );
  }, []);

  /**
   * 用最后已知坐标复检「指针是否在热区里」。
   *
   * 这是整个交互的**唯一**命中判据：`pointerenter` 在元素后出现时不会补发，只有几何命中测试
   * 才能回答「现在指针在不在这里」。
   */
  const reevaluatePointer = useCallback(() => {
    const pointer = lastPointerRef.current;
    if (!pointer) {
      return;
    }
    const inside = handleButtonRef.current !== null && isPointInsideTrigger(pointer.x, pointer.y);
    setIsPointerInside((previous) => (previous === inside ? previous : inside));
  }, [isPointInsideTrigger]);

  const trackPointer = useCallback(
    (event: { readonly clientX: number; readonly clientY: number }) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      reevaluatePointer();
    },
    [reevaluatePointer],
  );

  // window 级追踪：组件常驻挂载（即使折叠态不渲染 DOM），因此坐标在收起之前就已经在更新 ——
  // 「指针停在左缘不动，然后点收起」时也有坐标可用（旧版 bug 2 的场景）。
  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => trackPointer(event);
    const onPointerOut = (event: PointerEvent) => {
      // 指针离开窗口（relatedTarget 为空）：视为不在热区。
      if (event.relatedTarget === null) {
        lastPointerRef.current = null;
        setIsPointerInside(false);
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerMove, { passive: true });
    document.addEventListener("pointerout", onPointerOut);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerMove);
      document.removeEventListener("pointerout", onPointerOut);
    };
  }, [trackPointer]);

  // 热区挂载 / 侧栏动画结束：各复检一次（元素新出现时不会补发 enter）。
  useEffect(() => {
    if (!isMounted) {
      return;
    }
    if (isPanelAnimating) {
      // 动画还在跑：t=0 只记录一次意图，不动相位。
      reevaluatePointer();
      return;
    }
    reevaluatePointer();
    // 再补一帧：布局刚刚稳定（aside 脱流 / 主区 FLIP 结束），矩形可能与首帧差一像素。
    const frame = window.requestAnimationFrame(reevaluatePointer);
    return () => window.cancelAnimationFrame(frame);
  }, [isMounted, isPanelAnimating, reevaluatePointer]);

  // 新的折叠周期：清掉上一轮「点击展开后抑制显现」的残留（§5.2.1 打断）。
  useEffect(() => {
    if (isCollapsed) {
      setIsSuppressed(false);
    }
  }, [isCollapsed]);

  // 指针离开过热区 → 解除抑制（下次进入可以正常显现）。
  useEffect(() => {
    if (!isPointerInside) {
      setIsSuppressed(false);
    }
  }, [isPointerInside]);

  // 停留结束（箭头回到静止值的时刻）再复检一次：此时把手若应该保持显现（指针还在热区），
  // 必须在同一帧就知道，不能等下一次 pointermove。
  useEffect(() => {
    if (holdWindow.active) {
      return;
    }
    reevaluatePointer();
  }, [holdWindow.active, reevaluatePointer]);

  const shortcut = useMemo(() => {
    const binding = settings.shortcuts.find((item) => item.id === "view.toggleSidebarPrimary");
    const key = binding?.key ?? binding?.defaultKey;
    return key ? keyboardShortcutLabel(key) : "";
  }, [settings.shortcuts]);

  // 进入 120ms / 离开 240ms 的延迟：进入时先等，离开时先留。
  useEffect(() => {
    if (!isPointerInside || isSuppressed) {
      const timer = window.setTimeout(
        () => setIsPointerRevealed(false),
        isPointerInside ? 0 : REVEAL_LEAVE_DELAY_MS,
      );
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => setIsPointerRevealed(true), REVEAL_ENTER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [isPointerInside, isSuppressed]);

  const pointerShown = isPointerRevealed && !isSuppressed;
  const holdShown = holdWindow.active;
  /**
   * 显现意图 = 键盘焦点 / 指针停留 / 收起提示。
   *
   * 为什么焦点要区分「键盘」：收起时若没有编辑器接手（欢迎页），焦点会落到这把手上 ——
   * 那是为了不把焦点丢给 body，不是要用户看见箭头。看得到的焦点（`:focus-visible`）
   * 才显现，否则鼠标收起后箭头会一直亮着，宽窗静止态就不再是「全隐藏」；
   * 焦点已经在把手上再按任意键，按钮的 `onKeyDown` 会把它升级成键盘焦态。
   */
  const wantVisible = isKeyboardFocused || pointerShown || holdShown;

  /**
   * 显现相位在**渲染期**推导，不用 effect。
   *
   * 收起时 `hold.from` 就是当下：store 更新同步重渲染，这一帧就直接是 `hint`
   * （120ms opacity 淡入），不会先掉一帧 `hidden` 再淡入。
   */
  const shownPhase: RevealPhase = holdShown && !pointerShown ? "hint" : "reveal";

  // 退场：`idle` 是「还是可见、但已装上 opacity 过渡」的过渡帧（同视觉，不闪不跳）。
  // 注意 deps **不能**带 `isLeaving`：本 effect 自己会写它，带上去就会每帧重置回 `idle`，
  // 永远跑不到 `hidden`（淡出定时器被反复取消）。
  const leavingRef = useRef(isLeaving);
  leavingRef.current = isLeaving;
  useEffect(() => {
    if (wantVisible) {
      setIsLeaving("idle");
      return;
    }
    if (leavingRef.current === "hidden") {
      return;
    }
    // 先回到带过渡的「同视觉」相位，下一帧才真正淡出：否则同一帧改 opacity，
    // 浏览器不会启动过渡（会直接跳变）。
    setIsLeaving("idle");
    const frame = window.requestAnimationFrame(() => setIsLeaving("fading"));
    return () => window.cancelAnimationFrame(frame);
  }, [wantVisible]);

  // 淡出结束 → 回到静止态（此时才把 translate 归位，不产生可见的回缩位移）。
  useEffect(() => {
    if (isLeaving !== "fading") {
      return;
    }
    const timer = window.setTimeout(() => setIsLeaving("hidden"), REVEAL_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [isLeaving]);

  // 展开：箭头 100ms 淡出后卸载 DOM。
  useEffect(() => {
    if (isCollapsed) {
      setIsMounted(true);
      setIsExiting(false);
      return;
    }
    if (!isMounted) {
      return;
    }
    setIsExiting(true);
    const timer = window.setTimeout(() => {
      setIsExiting(false);
      setIsMounted(false);
      // DOM 卸载后不可能还有焦点停在把手上（React 不会为被移除的元素补发 blur）：
      // 键盘焦态必须跟着清掉，否则下一次折叠重新挂载时箭头会凭空亮着。
      setIsKeyboardFocused(false);
    }, REVEAL_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [isCollapsed, isMounted]);

  const reveal = useCallback(() => {
    setIsSuppressed(true);
    onReveal();
  }, [onReveal]);

  const handleActivate = (event: ReactPointerEvent<HTMLButtonElement>) => {
    // 仅左键立即展开；中键/右键不触发（§3.4 触发行为）。
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    reveal();
  };

  /**
   * 侧栏正在滑出时点左缘 = 再次展开。
   *
   * 热区本身**不参与命中测试**（`pointer-events: none`）—— 它是一条 32px 宽的透明层，
   * 若接收指针事件就会把正文最左侧的点击 / 选词全部吞掉（静息时它没有任何处理函数）。
   * 所以这条「打断」路径放到 window 级 `pointerdown` + 几何命中：
   * - 点击落在可见把手（`32 × 96` 命中区）上时由把手自己的 `onPointerDown` 处理，这里跳过；
   * - 其余落在 `32 × min(240px, 50%)` 热区里的点击，才在这里拦下并反向展开；
   * - 动画之外一律不拦：静息态点左缘必须落到正文（放光标 / 选词）。
   */
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      // Read the request at input time, including the gap before React mounts the hint.
      const { active, request } = useSidebarMotionStore.getState();
      if (event.button !== 0 || !active || request?.direction !== "collapse") {
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest('[data-testid="sidebar-reveal-handle"]')) {
        return;
      }
      if (!isPointInsideTrigger(event.clientX, event.clientY)) {
        return;
      }
      // 这一次点击的意图是「叫回侧栏」，不能同时把光标丢进正文。
      event.preventDefault();
      event.stopPropagation();
      reveal();
    };
    // capture：要赶在 CodeMirror 的 mousedown 之前把事件拦下来。
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => window.removeEventListener("pointerdown", onPointerDown, { capture: true });
  }, [isPointInsideTrigger, reveal]);

  const resolvedPhase: RevealPhase | "exiting" = isExiting
    ? "exiting"
    : wantVisible
      ? shownPhase
      : isLeaving === "fading"
        ? "fading"
        : isLeaving === "hidden"
          ? "hidden"
          : "reveal";
  const handleMotionClass =
    resolvedPhase === "exiting"
      ? exitClassName(reducedMotion)
      : phaseClassName(resolvedPhase, reducedMotion);

  const label = t("sidebar.showSidebar");
  const tooltip = shortcut ? t("sidebar.withShortcut", { label, shortcut }) : label;

  return (
    <div
      data-testid="collapsed-sidebar-reveal"
      data-has-title-bar={hasTitleBar ? "true" : "false"}
      className={cx(
        // 贴窗口左缘、不悬浮不留缝；固定定位保证 x 恒为定稿偏移。
        "pointer-events-none fixed inset-x-0 bottom-0 left-0 z-[17]",
        hasTitleBar ? MAIN_EDITOR_TITLE_BAR_TOP_CLASS : "top-0",
      )}
    >
      {/*
        感应热区常驻，与把手分开挂载。它只有几何形状，不参与命中测试（`pointer-events: none`）。
        它是 32px 宽的透明区，若接收事件就会把正文最左侧的点击 / 选词全吞掉；
        hover 判定走 window 级坐标追踪 + 这里的矩形，不靠 `pointerenter`（§5.2.1）。
        子层的视觉把手可以自己把 `pointer-events` 重新打开，所以窄窗常驻把手仍然可点。
      */}
      <div
        ref={triggerRef}
        data-testid="sidebar-reveal-trigger"
        className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2"
        style={{ width: REVEAL_TRIGGER_WIDTH, height: `min(${REVEAL_TRIGGER_MAX_HEIGHT}px, 50%)` }}
      >
        {isMounted && (
          <div className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2">
            <button
              ref={handleButtonRef}
              type="button"
              {...SIDEBAR_FOCUS_VACATES_ATTRS}
              data-testid="sidebar-reveal-handle"
              data-reveal-phase={resolvedPhase}
              // 视觉盒子 32 × 60、距窗口左缘 0.5px。**没有底板**：背景透明、无边框、无投影，
              // 只剩一条 currentColor 的填充箭头（§3.3 常驻控件按纸面处理）。
              style={{
                width: REVEAL_HANDLE_WIDTH,
                height: REVEAL_HANDLE_HEIGHT,
                marginLeft: REVEAL_HANDLE_INSET_X,
              }}
              className={cx(
                "group/handle relative block cursor-pointer touch-none select-none border-0 bg-transparent p-0",
                REVEAL_ARROW_REST_CLASS,
                REVEAL_ARROW_INTERACTIVE_CLASS,
                // 透明可点击面积 32×96：宽度跟随视觉盒，上下各外扩 18px（REVEAL_HIT_INSET_Y，
                // 单测会拿常量拼出这个类名比对，改常量必须同步改这里）。
                "after:absolute after:-top-[18px] after:-bottom-[18px] after:inset-x-0 after:content-['']",
                // 焦点环不用 button 自己的 outline：WKWebView 把父级 outline 画在子元素背景之下，
                // 会被子层盖住、只剩圆角弧（原生验收实测）。改由内部叠层画环。
                "outline-none",
                handleMotionClass,
              )}
              aria-label={label}
              title={tooltip}
              onPointerDown={handleActivate}
              onClick={() => {
                // 保留给键盘 Enter / Space（键盘没有 pointerdown）。
                if (!isSuppressed) {
                  setIsSuppressed(true);
                }
                onReveal();
              }}
              onFocus={(event) => setIsKeyboardFocused(isKeyboardFocusVisible(event.currentTarget))}
              // 浏览器只在**键盘操作**那一刻才把 `:focus-visible` 打开（Chrome 是 keydown），
              // 而 `onFocus` 早已跑过：鼠标收起把焦点落到把手上后，用户改用 Enter / 空格 /
              // Tab 接着操作时，焦点环会亮但箭头还隐着。这里把键盘焦态补上，
              // 保证「焦点环出现时箭头一定也在」；不重算 `:focus-visible`，所以
              // `isKeyboardFocusVisible` 的兼容兜底不受影响。
              //
              // 带 ⌘ / Ctrl / Alt 的组合键例外：那是**全局快捷键**（⌘⇧B 收起 / 展开等），
              // 不是「在用键盘操作这颗按钮」，浏览器对它也不按键盘焦态处理；
              // 否则快捷键恰好落在持焦的把手上时，箭头会被一直点亮。
              onKeyDown={(event) => {
                if (event.metaKey || event.ctrlKey || event.altKey) {
                  return;
                }
                setIsKeyboardFocused(true);
              }}
              onBlur={() => setIsKeyboardFocused(false)}
            >
              {/* 焦点环叠层：定稿的短环 32 × 60、右侧 12px 圆角、2px 内收 `--theme-primary`，
                贴窗口左缘那一侧也是完整直边（不被窗口边裁切、不被子层覆盖）。
                pointer-events-none 不拦指针；aria-hidden 不进 AX 树（可访问名由按钮提供）。 */}
              <span
                aria-hidden="true"
                data-testid="sidebar-reveal-focus-ring"
                className={cx(
                  "pointer-events-none absolute inset-0 rounded-r-[12px] border-2 border-[var(--theme-primary)] opacity-0",
                  // 键盘焦点才显现（鼠标点击不显示），失焦即回到透明。
                  "group-focus-visible/handle:opacity-100",
                  // forced-colors：自定义色会被系统强制覆盖，用系统焦点色兜底，
                  // 保证高对比模式下仍有焦点提示。
                  "forced-colors:border-[CanvasText]",
                )}
              />
              {/* 箭头墨迹：盒子 32×40，在 32×60 的视觉盒子里垂直居中（上下各 10px 呼吸） */}
              <span className="pointer-events-none absolute inset-0 grid place-items-center">
                <SidebarRevealArrow direction="right" />
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
