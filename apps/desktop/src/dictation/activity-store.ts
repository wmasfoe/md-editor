/**
 * @fileoverview 听写活动状态：顶栏据此显示动态麦克风指示灯。
 *
 * 为什么单独放一个极小 store：
 * - 顶栏（`EditorTitleBarControls`）与懒加载的听写运行宿主位于不同的 React 子树，
 *   宿主只在「已开启听写」时才被加载，顶栏却必须随时能订阅「正在录音」这一个布尔值；
 * - 走 store 而不是 props/context，顶栏不需要认识听写模块，未开启听写时也零成本
 *   （不 import 听写实现、不挂监听、不占槽位）；
 * - 只暴露 `active`，不暴露 phase / 电平：指示灯只表达「正在使用麦克风」，
 *   细分状态属于底部浮条，顶栏不该因为每帧电平变化重渲染。
 *
 * 用 zustand（与 `app/ai/ai-activity.ts` 同一套做法），包体几乎为零。
 */
import { create } from "zustand";

export interface DictationActivityState {
  /** 是否正在使用麦克风听写（`preparing | listening | finalizing`）。 */
  readonly active: boolean;
}

export const useDictationActivityStore = create<DictationActivityState>()(() => ({
  active: false,
}));

/**
 * 更新听写活动状态。
 *
 * 幂等：宿主会在每次 phase 变化与卸载时调用，写入相同值不触发任何订阅者重渲染。
 */
export function setDictationActive(active: boolean): void {
  useDictationActivityStore.setState((state) => (state.active === active ? state : { active }));
}
