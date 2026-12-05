/**
 * @file TitleBarHintedButton.tsx
 * @module apps/desktop/components/TitleBarHintedButton
 * @description
 * 带**可视提示**的标题栏按钮：悬停或键盘聚焦时在按钮下方显示完整文案，移出/失焦后隐藏。
 *
 * 为什么不用 HTML `title`：
 * - `title` 的提示由浏览器/系统窗口层绘制，**键盘聚焦时不出现**（macOS 打包运行时是
 *   WKWebView，Chromium 同样不会为聚焦元素弹原生提示），自动化与截图也无从验证；
 * - 「窄窗口降为图标后，用户仍必须能发现完整文案」是用户批准过的验收项，需要可验证的视觉通道。
 *
 * 布局契约：提示是 `absolute` 定位、`pointer-events-none`，**不参与布局**，
 * 因此顶栏宽度只由按钮本身决定；提示右对齐挂在按钮下方（顶栏行之外），不遮挡同一行的文件名与词数。
 *
 * 无障碍：文案先作为按钮的 `aria-label`（真正的无障碍名称），提示本身 `aria-hidden`，
 * 避免读屏把同一句话播报两次；也不再设置 `title`，避免「原生提示 + DOM 提示」双提示。
 */
import { useState, type ReactNode } from "react";

export interface TitleBarHintedButtonProps {
  /** 提示文案（同时作为按钮的无障碍名称） */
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
  hint,
  testId,
  hintTestId,
  className,
  onClick,
  disabled = false,
  children,
}: TitleBarHintedButtonProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  // 忙碌（禁用）时不弹提示：那时按钮不可用，提示会误导用户去点。
  const showHint = !disabled && (isHovered || isFocused) && hint.length > 0;

  return (
    // 定位参照就是按钮本身：提示 `absolute` 出去，不改变这一项的宽度。
    <div
      data-testid={`${testId}-wrapper`}
      className="relative flex shrink-0 items-center"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      // React 的 onFocus/onBlur 走 focusin/focusout，冒泡到包裹层，键盘与程序化聚焦都覆盖。
      onFocus={() => setIsFocused(true)}
      onBlur={() => setIsFocused(false)}
    >
      <button
        type="button"
        data-testid={testId}
        className={className}
        aria-label={hint}
        onClick={onClick}
        disabled={disabled}
      >
        {children}
      </button>
      {showHint ? (
        <span
          data-testid={hintTestId}
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-full z-30 mt-1.5 whitespace-nowrap rounded-md border border-[var(--theme-border)] bg-[var(--theme-surface)] px-2 py-1 text-[11px] font-normal leading-none text-[var(--theme-text)] shadow-[var(--theme-shadow)]"
        >
          {hint}
        </span>
      ) : null}
    </div>
  );
}
