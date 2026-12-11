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

export interface CollapsedSidebarRevealProps {
  /** 有悬浮标题栏时容器从顶栏下方 44px 开始，不侵占拖拽区 */
  readonly hasTitleBar: boolean;
  /** 侧栏是否折叠；false 时播 100ms 淡出后卸载（§8.1：展开不飞回） */
  readonly isCollapsed: boolean;
  readonly onReveal: () => void;
}

/**
 * 箭头的显现相位。
 *
 * - `hidden`：静止。宽窗 opacity 0；窄窗（760–959px）常驻 0.32；
 * - `flight`：收起飞行 / 侧栏动画进行中（0–360ms）—— 已挂载但不可见，指针进出照样记录；
 * - `reveal`：指针显现 —— opacity + `translateX(-6px)→0`，160ms；
 * - `hint`：收起后的停驻提示（不飞行）—— 仅 120ms opacity 淡入；
 * - `landed`：飞行落地交接 —— 必须**瞬时** opacity 1，任何淡入都会让交接帧发糊；
 * - `fading`：退场 —— 仅 opacity，120ms，不做位移回缩。
 *
 * 概念上它们对应规范里的状态机 `hidden / pending / shown / leaving / flight`：
 * `pending` 期间 DOM 仍是 `hidden`（还在 120ms 意图延迟里），`shown` 的三个来源分别是
 * `reveal`（指针）/ `hint`（停驻提示）/ `landed`（飞行交接，瞬时）。
 */
type RevealPhase = "hidden" | "flight" | "reveal" | "hint" | "landed" | "fading";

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
      return "pointer-events-none -translate-x-1.5 opacity-0 transition-[opacity] duration-120 ease-out max-[959px]:pointer-events-auto max-[959px]:translate-x-0 max-[959px]:opacity-[0.32]";
    case "flight":
      // 飞行 / 侧栏动画进行中：把手已经在 t0 挂载但必须不可见（否则会和 ghost 同屏两颗箭头）。
      // 这里**不**禁用指针事件：动画中点左缘 = 再次展开，不能被吞掉（§5.2.1）。
      return "pointer-events-auto translate-x-0 opacity-0 transition-none";
    case "reveal":
      return reducedMotion
        ? // 减弱动效：不位移，只 100ms 淡入（§9）
          "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-100 ease-out"
        : "pointer-events-auto translate-x-0 opacity-100 transition-[opacity,transform] duration-160 ease-[var(--motion-ease-out)]";
    case "hint":
      return reducedMotion
        ? "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-100 ease-out"
        : "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-120 ease-out";
    case "landed":
      // 与 ghost 同帧交接：不允许任何过渡。
      return "pointer-events-auto translate-x-0 opacity-100 transition-none";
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
 * 为什么不用 `setTimeout` + `setState`：飞行落地交接要求「ghost 移除的同一次 store 更新里，
 * 把手就是可见的」。store 更新会同步触发一次渲染，而这次渲染里 `hold.from` 已经被拨到当下 ——
 * 只要在渲染期判断窗口，交接就是同一帧；靠定时器则至少要晚一个微任务 / 一帧。
 * 定时器只负责在 `from` / `until` 两个边界各推一次重渲染。
 */
function useHoldWindow(hold: SidebarRevealHold | null): {
  readonly active: boolean;
  readonly instant: boolean;
} {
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
  return {
    active: hold !== null && now >= hold.from && now < hold.until,
    instant: hold?.instant ?? false,
  };
}

/**
 * 折叠态左缘展开箭头（只负责展开）。
 *
 * 三层结构，视觉与命中彻底解耦（§3.4）：
 * 1. 感应触发区 `32 × min(240px, 正文区 50%)`（透明，指针进出决定显现，点击也会展开）；
 * 2. 视觉盒子 `32 × 60`，距窗口左缘 `0.5px`，**无底板、无边框、无投影**，
 *    里面只有一条 `32 × 40` 的填充箭头墨迹（`--theme-muted`）；
 * 3. 透明可点击面积 `32 × 96`（伪元素：上下各外扩 18，宽度跟随视觉盒，不再向右外扩）。
 *
 * **指针追踪走 window 级 `pointermove` + 热区矩形命中测试**，不依赖 `pointerenter`：
 * 元素在静止指针下新出现时，浏览器不会补发 enter 事件（这正是旧版「第一次 hover 不显示」、
 * 「折叠动画期间 hover / 点击没反应」的根因）。热区挂载时、侧栏动画结束时、飞行交接时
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
  const flight = useSidebarChromeStore((state) => state.flight);
  const holdWindow = useHoldWindow(hold);
  const isPanelAnimating = useSidebarMotionStore((state) => state.active);

  const [isLeaving, setIsLeaving] = useState<"idle" | "fading" | "hidden">("hidden");
  const [isPointerInside, setIsPointerInside] = useState(false);
  const [isPointerRevealed, setIsPointerRevealed] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  /** 点击展开后，指针离开触发区一次之前不再显现（避免展开时闪回） */
  const [isSuppressed, setIsSuppressed] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [isMounted, setIsMounted] = useState(isCollapsed);

  const triggerRef = useRef<HTMLDivElement>(null);
  /** 当前渲染出的相位（window 级事件监听器要在事件时刻读最新值，不能闭包捕获） */
  const resolvedPhaseRef = useRef<RevealPhase | "exiting">("hidden");
  /** 最后一次已知指针坐标（window 级追踪；页面加载后指针没动过时为 null） */
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const isPointerInsideRef = useRef(false);
  isPointerInsideRef.current = isPointerInside;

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
    const inside = isPointInsideTrigger(pointer.x, pointer.y);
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

  // 飞行交接（hold.instant 起算的那一刻）：指针若已在热区，直接进入 shown，
  // 不走「先显示 900ms 再消失」的停驻计时。
  useEffect(() => {
    if (!holdWindow.active || !holdWindow.instant) {
      return;
    }
    const pointer = lastPointerRef.current;
    if (!pointer || !isPointInsideTrigger(pointer.x, pointer.y)) {
      return;
    }
    setIsPointerInside(true);
    setIsPointerRevealed(true);
  }, [holdWindow.active, holdWindow.instant, isPointInsideTrigger]);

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

  const isFlight = flight !== null;
  const pointerShown = isPointerRevealed && !isSuppressed && !isFlight;
  const holdShown = holdWindow.active && !isFlight;
  const wantVisible = isFocused || pointerShown || holdShown;

  /**
   * 显现相位在**渲染期**推导，不用 effect。
   *
   * 飞行交接要求「ghost 移除的同一次渲染里把手就是 opacity 1」：`landFlight()` 把
   * `flight` 置空、把 `hold.from` 拨到当下的同一次 store 更新会立刻重渲染，而在这里推导
   * 的相位同一帧就是 `landed`（`transition-none`）。若改由 effect 设置，交接帧会先掉成 0。
   */
  const shownPhase: RevealPhase =
    holdShown && !pointerShown ? (holdWindow.instant ? "landed" : "hint") : "reveal";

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
    // `landed` / `flight` 没有过渡属性：同一帧改 opacity 浏览器不会启动过渡。
    // 先回到带过渡的「同视觉」相位，下一帧才真正淡出。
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
   * 侧栏正在滑出（`flight` 相位）时点左缘 = 再次展开。
   *
   * 热区本身**不参与命中测试**（`pointer-events: none`）—— 它是一条 32px 宽的透明层，
   * 若接收指针事件就会把正文最左侧的点击 / 选词全部吞掉（静息时它没有任何处理函数）。
   * 所以这条「打断」路径放到 window 级 `pointerdown` + 几何命中：
   * - 点击落在可见把手（`32 × 96` 命中区）上时由把手自己的 `onPointerDown` 处理，这里跳过；
   * - 其余落在 `32 × min(240px, 50%)` 热区里的点击，才在这里拦下并反向展开；
   * - 其他相位一律不拦：静息态点左缘必须落到正文（放光标 / 选词）。
   */
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || resolvedPhaseRef.current !== "flight") {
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
    : isFlight
      ? "flight"
      : wantVisible
        ? shownPhase
        : isLeaving === "fading"
          ? "fading"
          : isLeaving === "hidden"
            ? "hidden"
            : "reveal";
  resolvedPhaseRef.current = resolvedPhase;
  const handleMotionClass =
    resolvedPhase === "exiting"
      ? exitClassName(reducedMotion)
      : phaseClassName(resolvedPhase, reducedMotion);

  if (!isMounted) {
    return null;
  }

  const label = t("sidebar.showSidebar");
  const tooltip = shortcut ? t("sidebar.withShortcut", { label, shortcut }) : label;

  return (
    <div
      data-testid="collapsed-sidebar-reveal"
      data-has-title-bar={hasTitleBar ? "true" : "false"}
      className={cx(
        // 贴窗口左缘、不悬浮不留缝；固定定位保证 x 恒为定稿偏移，与飞行落点共用同一套几何常量。
        "pointer-events-none fixed inset-x-0 bottom-0 left-0 z-[17]",
        hasTitleBar ? "top-11" : "top-0",
      )}
    >
      {/*
        感应热区：**只有几何形状，不参与命中测试**（`pointer-events: none`）。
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
        <div className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2">
          <button
            type="button"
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
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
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
      </div>
    </div>
  );
}
