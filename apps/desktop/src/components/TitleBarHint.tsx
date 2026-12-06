/**
 * @file TitleBarHint.tsx
 * @module apps/desktop/components/TitleBarHint
 * @description
 * 标题栏通用**可视提示**：悬停或键盘聚焦时在目标下方显示一段完整文案，移出/失焦即隐藏。
 *
 * 为什么需要它（而不是 HTML `title`）：
 * - `title` 的提示由浏览器/系统窗口层绘制，**键盘聚焦时不出现**（macOS 打包运行时是
 *   WKWebView，Chromium 同样不为聚焦元素弹原生提示），截图与自动化也无从验证；
 * - 顶栏会省略长文件名、也会把更新入口压缩成图标，被省略的完整信息必须有一条
 *   鼠标和键盘都能触发的视觉通道。
 *
 * 布局契约：气泡 `absolute` + `pointer-events-none`，**不参与布局**（不占顶栏宽度）、
 * 不吃指针事件；位置在目标下方（顶栏行之外），因此不遮挡同一行的文件名、词数与按钮。
 *
 * 无障碍：气泡本身 `aria-hidden`——完整文案应由宿主用作 `aria-label` / 可见文本，
 * 这里只承担视觉通道，避免读屏把同一句话播报两次（也就避免「双提示」）。
 */
import { useCallback, useState, type FocusEvent, type MouseEvent } from "react";

export interface TitleBarHintSignals {
  /** 当前是否应该显示气泡 */
  readonly visible: boolean;
  /** 挂到可悬停/可聚焦的宿主元素上（React 的 onFocus/onBlur 走 focusin/focusout，会冒泡） */
  readonly handlers: {
    readonly onMouseEnter: (event: MouseEvent<HTMLElement>) => void;
    readonly onMouseLeave: (event: MouseEvent<HTMLElement>) => void;
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
}

/**
 * 提示的显隐信号。
 *
 * `enabled` 为 false 时不显示（例如按钮正在忙碌/禁用，或文件名并没有被省略）——
 * 这种情况不要给用户一个「可以点/可以看」的暗示。
 */
export function useTitleBarHint(enabled = true): TitleBarHintSignals {
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  const onMouseEnter = useCallback(() => setIsHovered(true), []);
  const onMouseLeave = useCallback(() => setIsHovered(false), []);
  const onFocus = useCallback(() => setIsFocused(true), []);
  const onBlur = useCallback(() => setIsFocused(false), []);

  return {
    visible: enabled && (isHovered || isFocused),
    handlers: { onMouseEnter, onMouseLeave, onFocus, onBlur },
  };
}

export interface TitleBarHintBubbleProps {
  readonly text: string;
  readonly testId: string;
  /** 气泡与目标的水平对齐：`end` 用于靠右的按钮，`start` 用于左侧起始的文本 */
  readonly align?: "end" | "start";
  /** 长文案（例如超长文件名）允许换行，并限制在视口内 */
  readonly wrap?: boolean;
}

/** 提示气泡本体（只在需要显示时挂载） */
export function TitleBarHintBubble({
  text,
  testId,
  align = "end",
  wrap = false,
}: TitleBarHintBubbleProps) {
  return (
    <span
      data-testid={testId}
      aria-hidden="true"
      className={`pointer-events-none absolute top-full z-30 mt-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-surface)] px-2 py-1 text-[11px] font-normal text-[var(--theme-text)] shadow-[var(--theme-shadow)] ${
        align === "end" ? "right-0" : "left-0"
      } ${wrap ? "max-w-[min(360px,calc(100vw-32px))] whitespace-normal break-words leading-[1.45]" : "whitespace-nowrap leading-none"}`}
    >
      {text}
    </span>
  );
}
