import { useEffect, useRef, useState } from "react";
import { ChevronLeftIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { cx } from "../../lib/cx";
import {
  FLIGHT_BACKGROUND_MS,
  FLIGHT_DURATION_MS,
  FLIGHT_HANDOFF_TIMEOUT_MS,
  FLIGHT_ICON_DELAY_MS,
  FLIGHT_ICON_MS,
  REVEAL_HANDLE_CENTER_X,
  REVEAL_HANDLE_HEIGHT,
  resolveRevealCenterY,
} from "./sidebar-reveal-geometry";
import { REVEAL_SURFACE_CLASS } from "./sidebar-reveal-visuals";

export interface SidebarFlightLayerProps {
  /** 有悬浮标题栏时落点从顶栏下方 44px 起算，与真把手共用同一套几何 */
  readonly hasTitleBar: boolean;
  /** 收起瞬间焦点原本在侧栏里时，把焦点交还编辑器（§9） */
  readonly onRestoreEditorFocus?: () => void;
}

/**
 * 收起飞行动效的共享浮层（根层，`fixed inset-0 z-[40] pointer-events-none`）。
 *
 * 元素关系刻意是「ghost 接管，不搬真按钮」（§7.1）：收起按钮在侧栏顶行、把手在窗口左缘，
 * 两者分属不同组件树，搬动真节点会牵扯布局与命中区。这里只读一次按钮矩形，
 * 让一个同外观的 ghost 从按钮位置沿弧线飞到把手落点，然后与真把手同帧交接。
 *
 * 三层嵌套产生弧线：外层 X 用「先快后缓」（先贴向左缘）、中层 Y 用「起步慢」，
 * 合起来是先向左、再向下钩进左缘的轨迹，而不是直线。形体与图标各自独立成层：
 * 形体 `scale(1.75, 0.4375) → scale(1, 1)`（28×28 → 16×64），图标只做 180° 旋转、
 * 不随形体拉伸。
 *
 * 只用 `Element.animate`（WAAPI，WKWebView / WebView2 均支持），只动 transform / opacity，
 * 不动 left / top / width / height，不引任何动画库。
 */
export function SidebarFlightLayer({ hasTitleBar, onRestoreEditorFocus }: SidebarFlightLayerProps) {
  const { t } = useTranslation();
  const flight = useSidebarChromeStore((state) => state.flight);
  const announcementId = useSidebarChromeStore((state) => state.announcementId);
  const focusInSidebar = useSidebarChromeStore((state) => state.focusInSidebar);
  const isSidebarVisible = useSidebarStore((state) => state.isSidebarVisible);

  const xLayerRef = useRef<HTMLDivElement>(null);
  const yLayerRef = useRef<HTMLDivElement>(null);
  const shapeRef = useRef<HTMLSpanElement>(null);
  const iconRef = useRef<HTMLSpanElement>(null);

  const [announcement, setAnnouncement] = useState("");
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);

  // 窗口尺寸变化：幽灵直接落地（不带着旧落点继续飞），落点按新视口重算。
  useEffect(() => {
    const onResize = () => {
      useSidebarChromeStore.getState().landFlight();
      setViewportHeight(window.innerHeight);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 展开 / 任意打断：立刻 cancel() 幽灵与停留窗口（§7.4）。
  useEffect(() => {
    if (!isSidebarVisible) {
      return;
    }
    useSidebarChromeStore.getState().cancelReveal();
  }, [isSidebarVisible]);

  // 收起播报 + 焦点交接（§9）：两者都只在「真的收起了一次」时发生。
  useEffect(() => {
    if (announcementId === 0) {
      return;
    }
    setAnnouncement(t("sidebar.collapsedAnnouncement"));
    if (!focusInSidebar || !onRestoreEditorFocus) {
      return;
    }
    // 侧栏已被 inert，原本聚焦的顶行按钮已经掉回 body —— 把焦点交给编辑器，
    // 键盘用户不会在「焦点消失」的黑洞里继续按 Tab。
    const frame = window.requestAnimationFrame(() => onRestoreEditorFocus());
    return () => window.cancelAnimationFrame(frame);
  }, [announcementId, focusInSidebar, onRestoreEditorFocus, t]);

  const targetCenterY = resolveRevealCenterY(viewportHeight, hasTitleBar);

  useEffect(() => {
    if (!flight) {
      return;
    }
    const xLayer = xLayerRef.current;
    const yLayer = yLayerRef.current;
    const shape = shapeRef.current;
    const icon = iconRef.current;
    if (!xLayer || !yLayer || !shape || !icon) {
      return;
    }

    const dx = flight.originX - REVEAL_HANDLE_CENTER_X;
    const dy = flight.originY - targetCenterY;
    const animations: Animation[] = [];
    let settled = false;
    /** 落地交接：清 ghost，并让真把手在同一帧接管（同一个 store 更新） */
    const settle = () => {
      if (settled) return;
      settled = true;
      useSidebarChromeStore.getState().landFlight();
    };

    const run = (element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      if (typeof element.animate !== "function") {
        return null;
      }
      try {
        const animation = element.animate(keyframes, options);
        animations.push(animation);
        return animation;
      } catch (error) {
        // 极老的 WebView 可能拒绝 WAAPI：不阻断交接，交给兜底定时器。
        console.warn("侧栏飞行动效不可用，直接交接", error);
        return null;
      }
    };

    // 外层 X：先快后缓，先把按钮「贴向左缘」
    run(xLayer, [{ transform: `translateX(${dx}px)` }, { transform: "translateX(0px)" }], {
      duration: FLIGHT_DURATION_MS,
      easing: "cubic-bezier(0.22,1,0.36,1)",
      fill: "both",
    });
    // 中层 Y：起步慢，产生「再向下钩」的弧
    run(yLayer, [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }], {
      duration: FLIGHT_DURATION_MS,
      easing: "cubic-bezier(0.65,0,0.35,1)",
      fill: "both",
    });
    // 形体层：28×28 → 16×64，origin center
    const shapeAnimation = run(
      shape,
      [{ transform: "scale(1.75, 0.4375)" }, { transform: "scale(1, 1)" }],
      { duration: FLIGHT_DURATION_MS, easing: "cubic-bezier(0.22,1,0.36,1)", fill: "both" },
    );
    // 背景层：0–140ms 由半透明淡入到 chrome + 0.5px 环（与形体层同一节点，不同属性）
    run(shape, [{ opacity: 0.6 }, { opacity: 1 }], {
      duration: FLIGHT_BACKGROUND_MS,
      easing: "ease-out",
      fill: "both",
    });
    // 图标层：40–240ms 旋转 180°（‹ 变 ›），不随形体缩放
    run(icon, [{ transform: "rotate(0deg)" }, { transform: "rotate(180deg)" }], {
      duration: FLIGHT_ICON_MS,
      delay: FLIGHT_ICON_DELAY_MS,
      easing: "cubic-bezier(0.45,0,0.2,1)",
      fill: "both",
    });

    // `animation.finished` 在个别 WebView 上可能丢失：定时器兜底强制交接，
    // 保证 ghost 绝不会残留成一颗幽灵按钮。
    const timeout = window.setTimeout(settle, FLIGHT_HANDOFF_TIMEOUT_MS);
    if (shapeAnimation) {
      void shapeAnimation.finished.then(settle).catch(() => undefined);
    }

    return () => {
      window.clearTimeout(timeout);
      for (const animation of animations) {
        animation.cancel();
      }
    };
    // `flight` 只在「新一次飞行」与「落地/打断」时换对象，因此按对象作为依赖即可；
    // `targetCenterY` 变化前 resize 监听已经先行落地（flight 变 null → 清理动画）。
  }, [flight, targetCenterY]);

  return (
    <>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[40]">
        {flight ? (
          <div
            data-testid="sidebar-flight-ghost"
            data-flight-id={flight.id}
            className="pointer-events-none fixed left-0 w-4"
            style={{ top: targetCenterY - REVEAL_HANDLE_HEIGHT / 2, height: REVEAL_HANDLE_HEIGHT }}
          >
            <div ref={xLayerRef} className="pointer-events-none absolute inset-0">
              <div ref={yLayerRef} className="pointer-events-none absolute inset-0">
                {/* 形体 + 背景层：只做 scale / opacity，不承载图标 */}
                <span ref={shapeRef} className={cx(REVEAL_SURFACE_CLASS, "origin-center")} />
                <span className="pointer-events-none absolute inset-0 grid translate-x-[0.5px] place-items-center">
                  <span ref={iconRef} className="pointer-events-none grid place-items-center">
                    <ChevronLeftIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 fill-none stroke-[1.5]"
                    />
                  </span>
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </div>
      {/* 礼貌播报：侧栏收起后告知入口挪到了窗口左缘（§9） */}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );
}
