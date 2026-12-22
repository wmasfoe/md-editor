/**
 * @file CollapsibleReveal.tsx
 * @description 设置页渐进式披露容器：仅用 `grid-template-rows: 0fr → 1fr` 200ms 过渡，禁止动画 height。
 */

import type { ReactNode } from "react";

export interface CollapsibleRevealProps {
  readonly open: boolean;
  readonly children: ReactNode;
  /** 外层类名（可携带行分隔线等）。 */
  readonly className?: string;
  /** 内层内容类名。 */
  readonly innerClassName?: string;
  readonly testId?: string;
}

export function CollapsibleReveal({
  open,
  children,
  className = "",
  innerClassName = "",
  testId,
}: CollapsibleRevealProps) {
  return (
    <div
      className={`grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${className}`}
      style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      aria-hidden={open ? undefined : true}
      inert={open ? undefined : true}
      data-state={open ? "open" : "closed"}
      data-testid={testId}
    >
      <div className={`min-h-0 overflow-hidden ${innerClassName}`}>{children}</div>
    </div>
  );
}
