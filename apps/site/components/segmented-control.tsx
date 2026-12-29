"use client";

import React, {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

interface SegmentedControlProps<T extends string> {
  items: T[];
  value: T;
  onChange: (value: T) => void;
  getLabel: (item: T) => React.ReactNode;
  getAriaLabel?: (item: T) => string;
  getItemTitle?: (item: T) => string | undefined;
  disabledItems?: T[];
  ariaLabel?: string;
  className?: string;
}

/**
 * 寻找距离目标位置最近的可用项索引
 */
function findNearestEnabledIndex<T extends string>(
  targetIdx: number,
  items: T[],
  disabledItems?: T[],
): number {
  if (!disabledItems || disabledItems.length === 0) {
    return Math.max(0, Math.min(items.length - 1, targetIdx));
  }

  if (!disabledItems.includes(items[targetIdx])) {
    return targetIdx;
  }

  let left = targetIdx - 1;
  let right = targetIdx + 1;
  while (left >= 0 || right < items.length) {
    if (left >= 0 && !disabledItems.includes(items[left])) {
      return left;
    }
    if (right < items.length && !disabledItems.includes(items[right])) {
      return right;
    }
    left--;
    right++;
  }

  return targetIdx;
}

export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
  getLabel,
  getAriaLabel,
  getItemTitle,
  disabledItems = [],
  ariaLabel,
  className = "",
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const activeIndex = items.indexOf(value);
  const count = items.length;

  // 连续位置状态（用于拖拽跟随）
  const [dragPos, setDragPos] = useState<number | null>(null);
  const isPointerDownRef = useRef(false);
  const dragCtx = useRef<{ startX: number; hasMoved: boolean; targetIdxOnDown: number }>({
    startX: 0,
    hasMoved: false,
    targetIdxOnDown: -1,
  });

  const transitionTo = useCallback(
    (targetIndex: number) => {
      const targetItem = items[targetIndex];
      if (!targetItem || disabledItems.includes(targetItem)) return;
      onChange(targetItem);
    },
    [items, disabledItems, onChange],
  );

  // 指针拖拽计算连续位置
  const applyPointerX = useCallback(
    (clientX: number) => {
      const el = containerRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const pad = 4;
      const slot = (rect.width - pad * 2) / count;
      const raw = (clientX - rect.left - pad - slot / 2) / slot;
      const pos = Math.max(0, Math.min(count - 1, raw));
      setDragPos(pos);
      return pos;
    },
    [count],
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const el = containerRef.current;
    let clickedIdx = -1;
    if (el) {
      const rect = el.getBoundingClientRect();
      const pad = 4;
      const slot = (rect.width - pad * 2) / count;
      const raw = (e.clientX - rect.left - pad) / slot;
      clickedIdx = Math.max(0, Math.min(count - 1, Math.floor(raw)));
    }

    if (clickedIdx >= 0 && disabledItems.includes(items[clickedIdx])) {
      return;
    }

    dragCtx.current = { startX: e.clientX, hasMoved: false, targetIdxOnDown: clickedIdx };
    isPointerDownRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPointerDownRef.current) return;
    if (!dragCtx.current.hasMoved && Math.abs(e.clientX - dragCtx.current.startX) > 4) {
      dragCtx.current.hasMoved = true;
    }
    if (dragCtx.current.hasMoved) {
      applyPointerX(e.clientX);
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }

    if (dragCtx.current.hasMoved) {
      if (dragPos !== null) {
        const rawTarget = Math.round(dragPos);
        const enabledTarget = findNearestEnabledIndex(rawTarget, items, disabledItems);
        transitionTo(enabledTarget);
      }
      setDragPos(null);
    } else {
      const clickedIdx = dragCtx.current.targetIdxOnDown;
      if (
        clickedIdx >= 0 &&
        clickedIdx !== activeIndex &&
        !disabledItems.includes(items[clickedIdx])
      ) {
        transitionTo(clickedIdx);
      }
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    e.preventDefault();

    let targetIdx = activeIndex;
    if (e.key === "ArrowRight") {
      let next = activeIndex + 1;
      while (next < count && disabledItems.includes(items[next])) {
        next++;
      }
      if (next < count) targetIdx = next;
    } else if (e.key === "ArrowLeft") {
      let prev = activeIndex - 1;
      while (prev >= 0 && disabledItems.includes(items[prev])) {
        prev--;
      }
      if (prev >= 0) targetIdx = prev;
    } else if (e.key === "Home") {
      let first = 0;
      while (first < count && disabledItems.includes(items[first])) {
        first++;
      }
      if (first < count) targetIdx = first;
    } else if (e.key === "End") {
      let last = count - 1;
      while (last >= 0 && disabledItems.includes(items[last])) {
        last--;
      }
      if (last >= 0) targetIdx = last;
    }

    if (targetIdx !== activeIndex) {
      transitionTo(targetIdx);
      const nextItem = items[targetIdx];
      containerRef.current?.querySelector<HTMLButtonElement>(`[data-item="${nextItem}"]`)?.focus();
    }
  };

  const effectivePos = dragPos !== null ? dragPos : Math.max(0, activeIndex);
  const isDragging = dragPos !== null;

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={`relative h-12 touch-pan-y select-none overflow-hidden rounded-xl bg-surface-soft p-1 ${
        isDragging ? "cursor-grabbing" : "cursor-default"
      } ${className}`}
    >
      {activeIndex >= 0 && (
        <div
          aria-hidden
          className={`absolute inset-y-1 left-1 rounded-lg bg-accent/12 ${
            isDragging
              ? "transition-none"
              : "transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          }`}
          style={{
            width: `calc((100% - 8px) / ${count})`,
            transform: `translateX(${effectivePos * 100}%)`,
          }}
        />
      )}

      <div
        aria-hidden
        className="relative z-10 grid h-full w-full pointer-events-none items-center"
        style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      >
        {items.map((item, idx) => {
          const isActive = idx === activeIndex;
          const isDisabled = disabledItems.includes(item);
          const itemTitle = getItemTitle?.(item);

          return (
            <div
              key={item}
              title={itemTitle}
              className={`flex items-center justify-center text-[13px] transition-colors sm:text-sm ${
                isDisabled
                  ? "opacity-55 text-muted select-none"
                  : isActive
                    ? "font-medium text-ink"
                    : "font-medium text-muted"
              }`}
            >
              {getLabel(item)}
            </div>
          );
        })}
      </div>

      <div
        className="absolute inset-1 z-20 grid"
        style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      >
        {items.map((item, idx) => {
          const isActive = idx === activeIndex;
          const isDisabled = disabledItems.includes(item);
          const itemTitle = getItemTitle?.(item);

          return (
            <div
              key={item}
              title={itemTitle}
              className={`h-full w-full ${isDisabled ? "cursor-not-allowed" : ""}`}
            >
              <button
                type="button"
                role="tab"
                id={`segmented-tab-${item}`}
                data-item={item}
                disabled={isDisabled}
                aria-disabled={isDisabled}
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                title={itemTitle}
                onClick={() => !isDisabled && transitionTo(idx)}
                className={`inline-flex h-full w-full items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                  isDisabled ? "cursor-not-allowed pointer-events-none" : "cursor-pointer"
                }`}
              >
                <span className="sr-only">
                  {getAriaLabel
                    ? getAriaLabel(item)
                    : typeof getLabel(item) === "string"
                      ? (getLabel(item) as string)
                      : item}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
