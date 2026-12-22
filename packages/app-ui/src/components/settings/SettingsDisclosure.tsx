/**
 * @fileoverview 设置页渐进披露容器。
 *
 * 视觉由 `packages/app-ui/styles/tailwind-sources.css` 的 `.ink-disclosure` 统一提供：
 * - `grid-template-rows: 0fr ↔ 1fr`（展开 200ms / 收起 160ms，`--motion-ease-panel`）
 * - 内层 `overflow: hidden` + 打开时淡入延迟 35ms
 * - 外层 `overflow: hidden` 让挂在容器上的行分隔线一起收起
 * - `prefers-reduced-motion: reduce` 下瞬切
 *
 * 行为契约：
 * - 收起时内层 `inert` + `aria-hidden`，内容不可聚焦/不可点击；
 * - 展开时同一帧移除 `inert`，不等待过渡结束；
 * - 触发按钮由调用方提供，必须带 `aria-expanded` 与 `aria-controls`（指向这里传入的 `id`）。
 */

import type { ReactNode } from "react";

export interface SettingsDisclosureProps {
  readonly open: boolean;
  readonly children: ReactNode;
  /** 外层类名；可携带行分隔线令牌，折叠时会被 `overflow: hidden` 一起裁掉。 */
  readonly className?: string;
  /** 内层内容类名（附加到 `.ink-disclosure__inner`）。 */
  readonly innerClassName?: string;
  readonly testId?: string;
  readonly id?: string;
}

export function SettingsDisclosure({
  open,
  children,
  className = "",
  innerClassName = "",
  testId,
  id,
}: SettingsDisclosureProps) {
  return (
    <div
      id={id}
      className={`ink-disclosure ${className}`.trim()}
      data-state={open ? "open" : "closed"}
      data-testid={testId}
    >
      <div
        className={`ink-disclosure__inner ${innerClassName}`.trim()}
        inert={!open}
        aria-hidden={open ? undefined : true}
      >
        {children}
      </div>
    </div>
  );
}
