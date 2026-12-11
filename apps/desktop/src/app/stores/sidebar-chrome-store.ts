/**
 * @file sidebar-chrome-store.ts
 * @description 折叠侧栏「左缘把手」的共享外壳状态：收起后的停留窗口、播报序号与焦点去向。
 *
 * 为什么需要独立 store：
 * 1. 把手（`CollapsedSidebarReveal`）与收起入口（顶栏按钮 / 快捷键 / 命令面板 / 原生菜单 /
 *    拖拽 / 窗口缩小）分属不同组件树 —— 只能经一个共享层把「现在开始一次停留」传给它；
 * 2. 播报与焦点交还（`SidebarCollapseAnnouncer`）也要在同一次收起里被触发；
 * 3. 所有收起入口都写同一个状态机，避免每条路径各写一份「要不要提示」的判断。
 */
import { create } from "zustand";

/**
 * 把手「显现保持」窗口（`performance.now()` 基准）。
 *
 * `from → until` 之间把手以「提示」相位常显；收起时 `from` 就是当下 —— 侧栏还在滑出
 * （280ms）时它已经被滑出的侧栏遮住，随侧栏离开自然露出来（§5.2.1）。
 */
export interface SidebarRevealHold {
  readonly id: number;
  readonly from: number;
  readonly until: number;
}

export interface SidebarChromeState {
  hold: SidebarRevealHold | null;
  /** 每次收起自增；播报文案在 React 侧按当前语言解析（store 不碰 i18n） */
  announcementId: number;
  /**
   * 切换瞬间焦点是否会因这次收起而丢失（焦点在侧栏里，或在随后会被卸载的顶栏收起按钮上）；
   * 收起时用于把焦点交还编辑器（§9）。
   */
  focusLosesOnCollapse: boolean;
  /** 把手触发展开时的焦点托付序号；侧栏顶行「文件」按钮消费它（§3.5） */
  revealFocusRequest: number;
  /** 开始一次「收起提示」停留窗口（立即生效，不做交接） */
  beginCollapse: (input: {
    readonly holdMs: number;
    readonly focusLosesOnCollapse: boolean;
  }) => void;
  /** 展开 / 打断：立刻取消停留窗口 */
  cancelReveal: () => void;
  /** 记录一次显隐切换的焦点去向（展开路径用；收起路径由 `beginCollapse` 写入） */
  markToggled: (focusLosesOnCollapse: boolean) => void;
  /** 把手展开：把焦点托付给侧栏第一颗可聚焦控件 */
  requestRevealFocus: () => void;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

let sequence = 0;

export const useSidebarChromeStore = create<SidebarChromeState>((set) => ({
  hold: null,
  announcementId: 0,
  focusLosesOnCollapse: false,
  revealFocusRequest: 0,

  beginCollapse: ({ holdMs, focusLosesOnCollapse }) => {
    const now = nowMs();
    const id = ++sequence;
    set((state) => ({
      announcementId: state.announcementId + 1,
      focusLosesOnCollapse,
      hold: { id, from: now, until: now + holdMs },
    }));
  },

  cancelReveal: () => {
    set({ hold: null });
  },

  markToggled: (focusLosesOnCollapse) => {
    set({ focusLosesOnCollapse });
  },

  requestRevealFocus: () => {
    set((state) => ({ revealFocusRequest: state.revealFocusRequest + 1 }));
  },
}));
