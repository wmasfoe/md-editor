/**
 * @file ai-settings-beam-types.ts
 * @description AI 引擎开关拨动时交给光晕编排器的 DOM 来源信息。
 */

export type AiEngineId = "cloud" | "local";

export interface AiEngineToggleSource {
  /** 触发本次开关的原生控件（用于读取中心 CSS 坐标，必须在布局展开前同步测量）。 */
  readonly switchElement: HTMLElement | null;
  /** 控件所在的引擎卡片容器（1 → 2 轻量呼应时作为坐标基准）。 */
  readonly cardElement: HTMLElement | null;
  /**
   * 本次开关变化是否来自同一控件的真实用户指针点击（可信主指针 pointerdown
   * 后由可信 click 且 detail >= 1 确认）。键盘 Space/Enter、脚本、同步/恢复事件均为 false；
   * 仅用于原生触感门控。
   */
  readonly trustedPointerClick?: boolean;
}
