/**
 * @file useDynamicTitleBarOrder.ts
 * @description 动态标题栏图标的出现顺序：没有固定槽位，按「谁先触发」排。
 *
 * 规则（属主确认）：动态图标紧贴固定图标的左侧；先触发显示条件的那一个在**右边**，
 * 后来触发的新图标插在它左边。图标隐藏后从顺序里移除，再次出现按新触发时间重新排。
 */

import { useRef } from "react";

export interface DynamicTitleBarOrder {
  /** 更新后的首次触发顺序（只保留当前仍然可见的 id）。 */
  readonly firstSeen: readonly string[];
  /** 渲染顺序（左 → 右）：首次触发顺序的倒序。 */
  readonly ordered: readonly string[];
}

/** 纯函数：从「首次触发顺序」与当前可见性算出下一帧的渲染顺序。 */
export function advanceDynamicTitleBarOrder(
  firstSeen: readonly string[],
  active: Readonly<Record<string, boolean>>,
): DynamicTitleBarOrder {
  const next = [...firstSeen];
  for (const [id, isActive] of Object.entries(active)) {
    if (isActive && !next.includes(id)) next.push(id);
  }
  const visible = next.filter((id) => active[id] === true);
  return { firstSeen: visible, ordered: visible.toReversed() };
}

export function useDynamicTitleBarOrder(
  active: Readonly<Record<string, boolean>>,
): readonly string[] {
  const firstSeen = useRef<readonly string[]>([]);
  const next = advanceDynamicTitleBarOrder(firstSeen.current, active);
  firstSeen.current = next.firstSeen;
  return next.ordered;
}
