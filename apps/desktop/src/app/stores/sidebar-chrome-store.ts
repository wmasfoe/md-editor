/**
 * @file sidebar-chrome-store.ts
 * @description 折叠侧栏「左缘把手」的共享外壳状态：飞行动效的起点、落地后停留窗口、
 * 收起播报序号与快速连按节流时间戳。
 *
 * 为什么需要独立 store：
 * 1. 飞行 ghost 挂在根层（`SidebarFlightLayer`），而收起按钮在侧栏 / 顶栏里，
 *    两者分属不同组件树 —— 只能经一个共享层交接「起点 + 停留时长」；
 * 2. 把手（`CollapsedSidebarReveal`）需要知道「此刻是否处在飞行落地的停留窗口内」，
 *    并且必须与 ghost 的移除发生在**同一帧**，否则交接会闪一下；
 * 3. 所有收起入口（顶行按钮 / 快捷键 / 命令面板 / 原生菜单 / 拖拽 / 窗口缩小）都写同一个
 *    状态机，避免每条路径各写一份「要不要飞」的判断。
 */
import { create } from "zustand";
import { FLIGHT_DURATION_MS } from "../../components/AppSidebar/sidebar-reveal-geometry";

/** 一次收起飞行的起点与停留时长（起点为收起按钮中心，viewport 坐标） */
export interface SidebarFlightRequest {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly originColor?: string;
  readonly holdMs: number;
}

/**
 * 把手「显现保持」窗口（`performance.now()` 基准）。
 *
 * - `from` 之前把手保持隐藏：飞行期间真把手还不能亮，否则会和 ghost 同时在左缘出现；
 * - `from` 之后以显现态常显到 `until`；
 * - `instant` 为 true 表示这是飞行落地交接（不允许淡入，否则交接帧会糊）。
 */
export interface SidebarRevealHold {
  readonly id: number;
  readonly from: number;
  readonly until: number;
  readonly instant: boolean;
}

export interface SidebarChromeState {
  flight: SidebarFlightRequest | null;
  hold: SidebarRevealHold | null;
  /** 每次收起自增；播报文案在 React 侧按当前语言解析（store 不碰 i18n） */
  announcementId: number;
  /** 最近一次侧栏显隐切换的时间戳（`performance.now()` 基准） */
  lastToggleAt: number;
  /** 收起瞬间焦点是否在侧栏内（用于把焦点交还编辑器，§9） */
  focusInSidebar: boolean;
  /** 把手触发展开时的焦点托付序号；侧栏顶行「文件」按钮消费它（§3.5） */
  revealFocusRequest: number;
  beginCollapse: (input: {
    readonly flightOrigin: {
      readonly x: number;
      readonly y: number;
      readonly color?: string;
    } | null;
    readonly holdMs: number;
    readonly focusInSidebar: boolean;
  }) => void;
  /** 飞行落地：清 ghost，并让把手在**同一帧**接管停留窗口 */
  landFlight: () => void;
  /** 展开 / 打断：立刻取消 ghost 与停留窗口 */
  cancelReveal: () => void;
  /** 记录一次显隐切换（快速连按节流） */
  markToggled: (focusInSidebar: boolean) => void;
  /** 把手展开：把焦点托付给侧栏第一颗可聚焦控件 */
  requestRevealFocus: () => void;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

let sequence = 0;

export const useSidebarChromeStore = create<SidebarChromeState>((set, get) => ({
  flight: null,
  hold: null,
  announcementId: 0,
  lastToggleAt: Number.NEGATIVE_INFINITY,
  focusInSidebar: false,
  revealFocusRequest: 0,

  beginCollapse: ({ flightOrigin, holdMs, focusInSidebar }) => {
    const now = nowMs();
    const id = ++sequence;
    // 飞行落地时刻即停留窗口起点：两者必须是同一个数字，否则 ghost 移除后
    // 把手会晚一帧才亮（或早一帧就亮），交接就会出现位移 / 明暗跳变。
    const landingAt = now + FLIGHT_DURATION_MS;
    set((state) => ({
      announcementId: state.announcementId + 1,
      lastToggleAt: now,
      focusInSidebar,
      flight: flightOrigin
        ? {
            id,
            originX: flightOrigin.x,
            originY: flightOrigin.y,
            originColor: flightOrigin.color,
            holdMs,
          }
        : null,
      hold: flightOrigin
        ? { id, from: landingAt, until: landingAt + holdMs, instant: true }
        : // 不飞行时：把手 120ms 淡入（reduced-motion 下 100ms），不做位移。
          { id, from: now, until: now + holdMs, instant: false },
    }));
  },

  landFlight: () => {
    const { flight, hold } = get();
    if (!flight) {
      return;
    }
    const now = nowMs();
    // 提前落地（resize / 兜底定时器）：保留原定的停留结束时刻，只把起点挪到现在。
    set({
      flight: null,
      hold: hold && hold.until > now ? { ...hold, from: now, instant: true } : null,
    });
  },

  cancelReveal: () => {
    const { flight, hold } = get();
    if (!flight && !hold) {
      return;
    }
    set({ flight: null, hold: null });
  },

  markToggled: (focusInSidebar) => {
    set({ lastToggleAt: nowMs(), focusInSidebar });
  },

  requestRevealFocus: () => {
    set((state) => ({ revealFocusRequest: state.revealFocusRequest + 1 }));
  },
}));

/** 供 `CollapsedSidebarReveal` 判断「当前是否处在落地停留窗口内」 */
export function resolveActiveHold(
  hold: SidebarRevealHold | null,
  now: number = nowMs(),
): SidebarRevealHold | null {
  if (!hold || now < hold.from || now >= hold.until) {
    return null;
  }
  return hold;
}

/** 停留窗口的剩余毫秒数（供把手与测试端定时） */
export function resolveHoldRemainingMs(
  hold: SidebarRevealHold | null,
  now: number = nowMs(),
): number {
  if (!hold) {
    return 0;
  }
  return Math.max(0, hold.until - now);
}
