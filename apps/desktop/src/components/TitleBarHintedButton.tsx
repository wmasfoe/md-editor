/**
 * @file TitleBarHintedButton.tsx
 * @module apps/desktop/components/TitleBarHintedButton
 * @description
 * 带**可视提示**的标题栏按钮：悬停或键盘聚焦时在按钮下方显示完整文案，移出/失焦后隐藏。
 *
 * 提示的显隐与气泡外观都收敛在 `TitleBarHint`，本组件只负责「按钮 + 无障碍名称 + 气泡」的组合，
 * 保证顶栏里被压缩成图标的控件与文件名走同一套提示行为。
 *
 * 无障碍：
 * - `aria-label` 必须**包含可见文案**（WCAG 2.5.3 Label in Name）：压缩成图标时可见文案消失，
 *   但宽窗下可见的是短标签（如「有更新」），所以调用方传入的 `accessibleName` 会同时包含
 *   短标签与完整状态文案；
 * - 气泡本身 `aria-hidden`，并且不再设置 `title`，避免读屏重复播报与「原生 + DOM」双提示。
 */
import { TitleBarHintBubble, useTitleBarHint } from "./TitleBarHint";
import type { ReactNode } from "react";

export interface TitleBarHintedButtonProps {
  /** 无障碍名称（必须包含可见文案，见文件头说明） */
  readonly accessibleName: string;
  /** 气泡文案（通常是完整状态文案） */
  readonly hint: string;
  /** 按钮的 `data-testid` */
  readonly testId: string;
  /** 提示气泡的 `data-testid` */
  readonly hintTestId: string;
  /** 按钮自身的视觉类名（尺寸、配色由调用方决定） */
  readonly className: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}

export function TitleBarHintedButton({
  accessibleName,
  hint,
  testId,
  hintTestId,
  className,
  onClick,
  disabled = false,
  children,
}: TitleBarHintedButtonProps) {
  // 忙碌（禁用）时不弹提示：那时按钮不可用，提示会误导用户去点。
  const { visible, handlers } = useTitleBarHint(!disabled && hint.length > 0);

  return (
    // 定位参照就是按钮本身：气泡 `absolute` 出去，不改变这一项的宽度。
    <div
      data-testid={`${testId}-wrapper`}
      className="relative flex shrink-0 items-center"
      {...handlers}
    >
      <button
        type="button"
        data-testid={testId}
        className={className}
        aria-label={accessibleName}
        onClick={onClick}
        disabled={disabled}
      >
        {children}
      </button>
      {visible ? <TitleBarHintBubble text={hint} testId={hintTestId} /> : null}
    </div>
  );
}
