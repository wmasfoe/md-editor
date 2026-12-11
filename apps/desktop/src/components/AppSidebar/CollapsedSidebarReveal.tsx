import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { useAppSettings } from "../../app/settings-context";
import { keyboardShortcutLabel } from "../../app/settings/app-settings";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { cx } from "../../lib/cx";
import { usePrefersReducedMotion } from "../../lib/use-prefers-reduced-motion";
import {
  REVEAL_ENTER_DELAY_MS,
  REVEAL_EXIT_MS,
  REVEAL_HIDE_MS,
  REVEAL_LEAVE_DELAY_MS,
  REVEAL_TRIGGER_MAX_HEIGHT,
  REVEAL_TRIGGER_WIDTH,
} from "./sidebar-reveal-geometry";
import {
  REVEAL_ICON_CLASS,
  REVEAL_SURFACE_CLASS,
  REVEAL_SURFACE_OVERLAY_CLASS,
} from "./sidebar-reveal-visuals";

export interface CollapsedSidebarRevealProps {
  /** 有悬浮标题栏时把手容器从顶栏下方 44px 开始，不侵占拖拽区 */
  readonly hasTitleBar: boolean;
  /** 侧栏是否折叠；false 时播 100ms 淡出后卸载（§8.1：展开不飞回） */
  readonly isCollapsed: boolean;
  readonly onReveal: () => void;
}

/**
 * 把手的显现相位。
 *
 * - `hidden`：静止。宽窗 opacity 0；窄窗（760–959px）常驻 0.32；
 * - `reveal`：指针显现 —— opacity + `translateX(-6px)→0`，160ms；
 * - `hint`：收起后的停驻提示（不飞行）—— 仅 120ms opacity 淡入；
 * - `landed`：飞行落地交接 —— 必须**瞬时** opacity 1，任何淡入都会让交接帧发糊；
 * - `fading`：退场 —— 仅 opacity，120ms，不做位移回缩。
 */
type RevealPhase = "hidden" | "reveal" | "hint" | "landed" | "fading";

function phaseClassName(phase: RevealPhase, reducedMotion: boolean): string {
  // 注意：时长 / 曲线一律写成静态类名 —— Tailwind 只能扫描源码里的字面量类名，
  // 用模板串拼 `duration-${n}` 会静默生成不出 CSS。这里的 160 / 120 / 100
  // 与 `sidebar-reveal-geometry.ts` 的常量一一对应（那边的常量给测试与文档用）。
  switch (phase) {
    case "hidden":
      // 静止态：窄窗保留 0.32 的可发现性（P1），宽窗完全隐藏。
      // 隐藏时把 translate 归位到 -6px —— 此刻 opacity 已为 0，肉眼不可见，
      // 下次显现才能从左边滑进来。窄窗例外：那时把手是「常驻半透明」的可见控件，
      // 不能把自己推出窗口左缘（否则 16px 只剩 10px）。
      return "pointer-events-none -translate-x-1.5 opacity-0 transition-[opacity] duration-120 ease-out max-[959px]:pointer-events-auto max-[959px]:translate-x-0 max-[959px]:opacity-[0.32]";
    case "reveal":
      return reducedMotion
        ? // 减弱动效：不位移，只 100ms 淡入（§9）
          "pointer-events-auto translate-x-0 opacity-100 transition-[opacity] duration-100 ease-out"
        : "pointer-events-auto translate-x-0 opacity-100 transition-[opacity,transform] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)]";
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

/** 展开时把手的退场：100ms 淡出 + `scale(0.96)` 按下反馈，origin 左中（§8.1） */
function exitClassName(reducedMotion: boolean): string {
  return reducedMotion
    ? "pointer-events-none translate-x-0 opacity-0 origin-left transition-[opacity] duration-100 ease-out"
    : "pointer-events-none translate-x-0 origin-left scale-[0.96] opacity-0 transition-[opacity,transform] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)]";
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * 折叠态左缘把手（只负责展开）。
 *
 * 结构分成两个互不干扰的命中层（`§3.4`）：
 * 1. 感应触发区 16 × 240（透明，指针进出决定显现）；高度取 240 与正文区 50% 的较小值，
 *    刻意不做整条左缘高度 —— 否则会挡住编辑器 gutter 的行内工具条与顶栏拖拽区；
 * 2. 视觉把手 16 × 64，可点击面积 24 × 96（伪元素上下外扩 16 / 向右外扩 8，左侧贴边不扩）。
 *
 * 时序：进入 120ms 延迟才显现（滤掉沿左缘路过），离开 240ms 后才消失，
 * 期间指针在把手上或键盘聚焦都不消失。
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

  const [phase, setPhase] = useState<RevealPhase>("hidden");
  const [isPointerInside, setIsPointerInside] = useState(false);
  const [isPointerRevealed, setIsPointerRevealed] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  /** 点击展开后，指针离开触发区一次之前不再显现（避免展开时闪回） */
  const [isSuppressed, setIsSuppressed] = useState(false);
  const [isHoldActive, setIsHoldActive] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [isMounted, setIsMounted] = useState(isCollapsed);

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

  // 停留窗口：[from, until) 之间把手以显现态常显（飞行落地 / 停驻提示共用）。
  useEffect(() => {
    if (!hold) {
      setIsHoldActive(false);
      return;
    }
    const now = nowMs();
    if (now >= hold.until) {
      setIsHoldActive(false);
      return;
    }
    if (now < hold.from) {
      setIsHoldActive(false);
      const timer = window.setTimeout(() => setIsHoldActive(true), hold.from - now);
      return () => window.clearTimeout(timer);
    }
    setIsHoldActive(true);
    const timer = window.setTimeout(() => setIsHoldActive(false), hold.until - now);
    return () => window.clearTimeout(timer);
  }, [hold]);

  const wantVisible = isFocused || isHoldActive || (isPointerRevealed && !isSuppressed);

  // 可见性翻转 → 相位。只在翻转时驱动，避免每次渲染覆盖 fade 定时进度。
  const wantVisibleRef = useRef(false);
  useEffect(() => {
    if (wantVisible === wantVisibleRef.current) {
      return;
    }
    wantVisibleRef.current = wantVisible;
    if (wantVisible) {
      setPhase(isHoldActive ? (hold?.instant ? "landed" : "hint") : "reveal");
      return;
    }
    // 退场分两帧：先切到带 opacity 过渡的「同视觉」相位（landed 没有过渡属性，
    // 同一帧改数值浏览器不会启动过渡），下一帧再真正淡出。
    setPhase("reveal");
    const handle = window.requestAnimationFrame(() => setPhase("fading"));
    return () => window.cancelAnimationFrame(handle);
  }, [wantVisible, hold?.instant, isHoldActive]);

  // 淡出结束 → 回到静止态（此时才把 translate 归位，不产生可见的回缩位移）。
  useEffect(() => {
    if (phase !== "fading") {
      return;
    }
    const timer = window.setTimeout(() => setPhase("hidden"), REVEAL_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // 展开：把手 100ms 淡出（带 scale(0.96) 按下反馈）后卸载 DOM。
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

  const handleActivate = (event: ReactPointerEvent<HTMLButtonElement>) => {
    // 仅左键立即展开；中键/右键不触发（§3.4 触发行为）。
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    setIsSuppressed(true);
    onReveal();
  };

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
        // 贴窗口左缘、不悬浮不留缝；固定定位保证 x 恒为 0，与飞行落点共用同一套几何常量。
        "pointer-events-none fixed inset-x-0 bottom-0 left-0 z-[17]",
        hasTitleBar ? "top-11" : "top-0",
      )}
    >
      {/* 感应触发区：与按钮分离的透明层，只负责指针进出 */}
      <div
        data-testid="sidebar-reveal-trigger"
        className="pointer-events-auto absolute left-0 top-1/2 -translate-y-1/2"
        style={{ width: REVEAL_TRIGGER_WIDTH, height: `min(${REVEAL_TRIGGER_MAX_HEIGHT}px, 50%)` }}
        onPointerEnter={() => setIsPointerInside(true)}
        onPointerLeave={() => {
          setIsPointerInside(false);
          setIsSuppressed(false);
        }}
      >
        <div className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2">
          <button
            type="button"
            data-testid="sidebar-reveal-handle"
            data-reveal-phase={isExiting ? "exiting" : phase}
            className={cx(
              // 视觉 16×64；贴边侧直角 + 外侧 8px 圆角；不缩放、不随窗口变小而变形。
              "group/handle relative block h-16 w-4 cursor-pointer touch-none select-none border-0 bg-transparent p-0 text-[var(--theme-muted)]",
              // 可点击面积 24×96（上下外扩 16、向右外扩 8，左侧贴窗口边不扩）
              "after:absolute after:-inset-y-4 after:-right-2 after:left-0 after:content-['']",
              // 焦点环不用 button 自己的 outline：WKWebView 把父级 outline 画在子元素背景之下，
              // 会被把手里的 chrome 面整块盖住、只剩圆角弧（原生验收实测）。改由内部叠层画环。
              "outline-none focus-visible:text-[var(--theme-title)]",
              isExiting ? exitClassName(reducedMotion) : phaseClassName(phase, reducedMotion),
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
            <span aria-hidden="true" className={REVEAL_SURFACE_CLASS} />
            <span
              aria-hidden="true"
              className={cx(
                REVEAL_SURFACE_OVERLAY_CLASS,
                "bg-[var(--theme-control-hover)] group-hover/handle:opacity-100 group-active/handle:bg-[var(--theme-control-active)]",
              )}
            />
            <span
              aria-hidden="true"
              data-testid="sidebar-reveal-focus-ring"
              className={cx(
                // 焦点环叠层：位于 chrome 面与 hover 叠层之上，四边完整（含贴窗口左缘的左侧），
                // 内收 2px 与 `outline-offset: -2px` 等价，圆角与把手同心（8 − 2 = 6）。
                // pointer-events-none 不拦指针；aria-hidden 不进 AX 树（读屏靠按钮自身的可访问名）。
                "pointer-events-none absolute inset-[2px] rounded-[6px] border-2 border-[var(--theme-primary)] opacity-0",
                // 键盘焦点才显现（鼠标点击不显示），失焦即回到透明。
                "group-focus-visible/handle:opacity-100",
                // forced-colors：自定义色与 box-shadow 会被系统覆盖，用系统焦点色兜底，
                // 保证高对比模式下仍有焦点提示。
                "forced-colors:border-[CanvasText]",
              )}
            />
            <span className="relative grid h-full w-full place-items-center">
              <ChevronRightIcon aria-hidden="true" className={REVEAL_ICON_CLASS} />
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
