import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { cx } from "../../lib/cx";
import { SidebarRevealArrow } from "./SidebarRevealArrow";
import {
  FLIGHT_DURATION_MS,
  FLIGHT_HANDOFF_TIMEOUT_MS,
  FLIGHT_ICON_DELAY_MS,
  FLIGHT_ICON_MS,
  FLIGHT_ICON_START_SCALE,
  FLIGHT_PLATE_FADE_MS,
  FLIGHT_PLATE_SIZE,
  REVEAL_HANDLE_CENTER_X,
  REVEAL_HANDLE_HEIGHT,
  REVEAL_HANDLE_INSET_X,
  REVEAL_HANDLE_WIDTH,
  resolveRevealHandleTop,
} from "./sidebar-reveal-geometry";
import { FLIGHT_PLATE_CLASS } from "./sidebar-reveal-visuals";

export interface SidebarFlightLayerProps {
  /** 有悬浮标题栏时落点从顶栏下方 44px 起算，与真箭头共用同一套几何 */
  readonly hasTitleBar: boolean;
  /** 收起瞬间焦点原本在侧栏里时，把焦点交还编辑器（§9） */
  readonly onRestoreEditorFocus?: () => void;
}

/**
 * 收起飞行动效的共享浮层（根层，`fixed inset-0 z-[40] pointer-events-none`）。
 *
 * 元素关系刻意是「ghost 接管，不搬真按钮」（§5.2.1）：顶栏收起按钮是原 `ChevronLeft`
 * 图标（§5.1），左缘箭头是 112° 填充路径（§5.2.1），两者分属不同组件树，
 * 搬动真节点会牵扯布局与命中区。这里只读一次按钮（图标）矩形，让一颗同形于**落地端**的 ghost
 * 从按钮位置沿弧线飞到箭头落点，然后与真箭头同帧交接。
 *
 * **不做形体形变**。旧 ghost 把按钮 `scale(1.75, 0.4375)` 拉成 `16 × 64` 底板、
 * 落地还带一圈 0.5px 环线；现在视觉只剩一条墨迹，起飞处只留 `28 × 28` 的按钮反馈底色，
 * 在 `0–140ms` 内退掉。箭头本身只做**等比缩放 + 旋转**：
 * 起飞时按顶栏 chevron 的墨迹尺度（`FLIGHT_ICON_START_SCALE ≈ 0.24×`）出现，
 * 全程长到 `scale(1)`（= 2× 墨迹 `32 × 40`），落地时几何与真箭头逐像素一致。
 *
 * 三层嵌套产生弧线：外层 X 用「先快后缓」（先贴向左缘）、中层 Y 用「起步慢」，
 * 合起来是先向左、再向下钩进左缘的轨迹，而不是直线。图标只做 180° 旋转（‹ 变 ›），
 * 不随任何容器做非等比缩放。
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
  const plateRef = useRef<HTMLSpanElement>(null);
  const scaleRef = useRef<HTMLSpanElement>(null);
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

  // 展开 / 任意打断：立刻 cancel() 幽灵与停留窗口（§5.2.1 打断）。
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

  const targetTop = resolveRevealHandleTop(viewportHeight, hasTitleBar);
  const targetCenterY = targetTop + REVEAL_HANDLE_HEIGHT / 2;

  useEffect(() => {
    if (!flight) {
      return;
    }
    const xLayer = xLayerRef.current;
    const yLayer = yLayerRef.current;
    const plate = plateRef.current;
    const scale = scaleRef.current;
    const icon = iconRef.current;
    if (!xLayer || !yLayer || !plate || !scale || !icon) {
      return;
    }

    const dx = flight.originX - REVEAL_HANDLE_CENTER_X;
    const dy = flight.originY - targetCenterY;
    const animations: Animation[] = [];
    let settled = false;
    /** 落地交接：清 ghost，并让真箭头在同一帧接管（同一个 store 更新） */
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
    const flightAnimation = run(
      xLayer,
      [{ transform: `translateX(${dx}px)` }, { transform: "translateX(0px)" }],
      {
        duration: FLIGHT_DURATION_MS,
        easing: "cubic-bezier(0.22,1,0.36,1)",
        fill: "both",
      },
    );
    // 中层 Y：起步慢，产生「再向下钩」的弧
    run(yLayer, [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }], {
      duration: FLIGHT_DURATION_MS,
      easing: "cubic-bezier(0.65,0,0.35,1)",
      fill: "both",
    });
    // 起飞底色层：沿用按钮的 28×28 按下反馈面，0–140ms 退掉，落地只剩箭头。
    // 这是**唯一**会消失的层；不做任何 scale，因此不会出现「被拉成底板」的形变。
    run(plate, [{ opacity: 1 }, { opacity: 0 }], {
      duration: FLIGHT_PLATE_FADE_MS,
      easing: "ease-out",
      fill: "both",
    });
    // 起飞颜色取自真实按钮，落地前回到箭头静止色。
    if (flight.originColor) {
      run(icon, [{ color: flight.originColor }, { color: "var(--theme-muted)" }], {
        duration: FLIGHT_DURATION_MS,
        fill: "both",
      });
    }
    // 图标层：40–240ms 旋转 180°（‹ 变 ›），不随任何容器做非等比缩放
    run(icon, [{ transform: "rotate(0deg)" }, { transform: "rotate(180deg)" }], {
      duration: FLIGHT_ICON_MS,
      delay: FLIGHT_ICON_DELAY_MS,
      easing: "cubic-bezier(0.45,0,0.2,1)",
      fill: "both",
    });
    // 尺寸层：起飞时按顶栏图标墨迹尺度出现，`320ms` 长到 2× 墨迹（scale 1）。
    // 与旋转分两层：同为 transform，同元素上会被后面的 keyframes 覆盖。
    // 缓动与 X 一致（先快后缓）：起飞时尺寸快速到位，避免 28×28 底色退场时露出过小的箭头。
    run(scale, [{ transform: `scale(${FLIGHT_ICON_START_SCALE})` }, { transform: "scale(1)" }], {
      duration: FLIGHT_DURATION_MS,
      easing: "cubic-bezier(0.22,1,0.36,1)",
      fill: "both",
    });

    // `animation.finished` 在个别 WebView 上可能丢失：定时器兜底强制交接，
    // 保证 ghost 绝不会残留成一颗幽灵按钮。
    const timeout = window.setTimeout(settle, FLIGHT_HANDOFF_TIMEOUT_MS);
    if (flightAnimation) {
      void flightAnimation.finished.then(settle).catch(() => undefined);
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
            className="pointer-events-none fixed text-[var(--theme-muted)]"
            style={{
              left: REVEAL_HANDLE_INSET_X,
              top: targetTop,
              width: REVEAL_HANDLE_WIDTH,
              height: REVEAL_HANDLE_HEIGHT,
            }}
          >
            <div ref={xLayerRef} className="pointer-events-none absolute inset-0">
              <div ref={yLayerRef} className="pointer-events-none absolute inset-0">
                {/* 起飞底色：28×28 圆角面，与按钮按下时的反馈面同色同形。
                    以箭头盒中心为原点居中，因此 t=0 正好覆盖原按钮。 */}
                <span
                  ref={plateRef}
                  className={cx(
                    FLIGHT_PLATE_CLASS,
                    "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
                  )}
                  style={{ width: FLIGHT_PLATE_SIZE, height: FLIGHT_PLATE_SIZE }}
                />
                {/* 箭头：与真箭头同一笔形（左向镜像），起飞按按钮图标尺度、落地长到 2× 墨迹；
                    旋转与缩放在两层不同的 span 上，互不覆盖（两个 data-testid 供 e2e 冻结时间轴采样） */}
                <span className="pointer-events-none absolute inset-0 grid place-items-center">
                  <span
                    ref={scaleRef}
                    data-testid="sidebar-flight-arrow-scale"
                    className="pointer-events-none block origin-center"
                  >
                    <span
                      ref={iconRef}
                      data-testid="sidebar-flight-arrow-rotate"
                      className="pointer-events-none block origin-center"
                    >
                      <SidebarRevealArrow direction="left" />
                    </span>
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
