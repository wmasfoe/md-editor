/**
 * @file sidebar-motion-store.ts
 * @description 侧栏折叠 / 展开动效的**跨组件交接层**（DESIGN.md §4.3 / §5.2.1）。
 *
 * 为什么需要独立一层：
 * 1. 折叠动作发起于「控制器 / 按钮 / 菜单」，而布局切换（`isSidebarVisible`）、aside 脱流、
 *    主区 FLIP 必须发生在**不同的时刻**：t0 先测量快照，React 提交后才切布局并起动画。
 *    测量结果必须有个地方交给提交后的 `useLayoutEffect` 消费；
 * 2. `AppSidebar` 需要知道「此刻是否正有一段运动在跑」——动画期间 aside 必须 `inert` 且
 *    不拦指针，而这个状态与 `isSidebarVisible` 不是同一个时刻（反向时两者会短暂不一致）。
 */
import { create } from "zustand";
import type { PanelMotionRequest } from "../../components/AppSidebar/sidebar-panel-motion";

export interface SidebarMotionState {
  /** 最近一次运动请求；由 `useSidebarPanelMotion` 在 React 提交后消费 */
  request: PanelMotionRequest | null;
  /** 正在跑动画（aside 需要 inert + 指针穿透，直到动画真正结束） */
  active: boolean;
  requestMotion: (input: Omit<PanelMotionRequest, "id">) => void;
  settle: () => void;
}

let sequence = 0;

export const useSidebarMotionStore = create<SidebarMotionState>((set) => ({
  request: null,
  active: false,

  requestMotion: (input) => {
    const id = ++sequence;
    set({ request: { ...input, id }, active: true });
  },

  settle: () => {
    set({ active: false });
  },
}));
