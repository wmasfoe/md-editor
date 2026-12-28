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
   * 这次显隐切换会不会让当前焦点失所（焦点在侧栏里，或在 `data-sidebar-focus-vacates`
   * 标记的「切换后立即卸载」控件上）。收起 / 展开两个方向都用它决定焦点去向（§9）。
   */
  focusVacatesOnToggle: boolean;
  /** 展开时把焦点托付给侧栏顶行「文件」按钮的序号（§3.5） */
  revealFocusRequest: number;
  revealKeyboardFocus: boolean;
  /**
   * 收起后**没有编辑器**接手时的焦点回落序号：折叠态左缘把手消费它。
   * 欢迎页（渲染器未挂载）收起侧栏时不能把焦点留在 body。
   */
  handleFocusRequest: number;
  /** 开始一次「收起提示」停留窗口（立即生效，不做交接） */
  beginCollapse: (input: {
    readonly holdMs: number;
    readonly focusVacatesOnToggle: boolean;
  }) => void;
  /** 展开 / 打断：立刻取消停留窗口 */
  cancelReveal: () => void;
  /** 记录一次显隐切换的焦点去向（展开路径用；收起路径由 `beginCollapse` 写入） */
  markToggled: (focusVacatesOnToggle: boolean) => void;
  /** 展开：把焦点托付给侧栏第一颗可聚焦控件 */
  requestRevealFocus: (keyboard?: boolean) => void;
  /** 收起且无编辑器可接手：把焦点交给折叠态左缘把手 */
  requestHandleFocus: () => void;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

let sequence = 0;

export const useSidebarChromeStore = create<SidebarChromeState>((set) => ({
  hold: null,
  announcementId: 0,
  focusVacatesOnToggle: false,
  revealFocusRequest: 0,
  revealKeyboardFocus: false,
  handleFocusRequest: 0,

  beginCollapse: ({ holdMs, focusVacatesOnToggle }) => {
    const now = nowMs();
    const id = ++sequence;
    set((state) => ({
      announcementId: state.announcementId + 1,
      focusVacatesOnToggle,
      hold: { id, from: now, until: now + holdMs },
    }));
  },

  cancelReveal: () => {
    set({ hold: null });
  },

  markToggled: (focusVacatesOnToggle) => {
    set({ focusVacatesOnToggle });
  },

  requestRevealFocus: (keyboard = false) => {
    set((state) => ({
      revealFocusRequest: state.revealFocusRequest + 1,
      revealKeyboardFocus: keyboard,
    }));
  },

  requestHandleFocus: () => {
    set((state) => ({ handleFocusRequest: state.handleFocusRequest + 1 }));
  },
}));
