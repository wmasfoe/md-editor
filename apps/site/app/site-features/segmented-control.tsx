"use client";

import { useRef, type KeyboardEvent, type MouseEvent } from "react";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface SegmentedControlProps<T extends string> {
  readonly ariaLabel: string;
  /** 供现场绘制引擎消费的目标标记；主题预览不需要划线。 */
  readonly drawTarget?: "stroke";
  readonly value: T;
  readonly options: readonly SegmentedOption<T>[];
  readonly onChange: (next: T) => void;
  /**
   * 段位切换发生在编辑区旁边时，鼠标按下不抢走正文焦点；
   * 键盘用户仍可通过 Tab 进入并用方向键切换。
   */
  readonly keepFocusOnMouseDown?: boolean;
}

/**
 * 可复用的分段选择器：radiogroup 语义、方向键切换、单一 Tab 停靠点。
 * 供源码／排版与局部主题切换共用。
 */
export function SegmentedControl<T extends string>({
  ariaLabel,
  drawTarget,
  value,
  options,
  onChange,
  keepFocusOnMouseDown = false,
}: SegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);

  const focusOption = (index: number) => {
    const buttons = groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[index]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const next = options[nextIndex];
    if (!next) {
      return;
    }
    onChange(next.value);
    focusOption(nextIndex);
  };

  const handleMouseDown = keepFocusOnMouseDown
    ? (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }
    : undefined;

  return (
    <div
      ref={groupRef}
      className="sf-segmented"
      role="radiogroup"
      aria-label={ariaLabel}
      data-draw={drawTarget}
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="sf-segmented__item"
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            onMouseDown={handleMouseDown}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
