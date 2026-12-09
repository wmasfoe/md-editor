import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeftIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { cx } from "../../lib/cx";

export const SIDEBAR_DEFAULT_WIDTH = 272;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 420;
export const SIDEBAR_COLLAPSE_THRESHOLD = 140;

/**
 * 将侧边栏目标宽度限制在合法区间 [220, 420] px 内。
 */
export function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
}

/**
 * 将拖拽中预览宽度限制在 [0, 420] px 内（允许拖至小于最小宽度以提示自动收起）。
 */
export function clampSidebarPreviewWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(0, width));
}

/**
 * 判断拖拽目标宽度是否已进入自动折叠阈值（< 140px）。
 */
export function isSidebarCollapsePreview(targetWidth: number): boolean {
  return targetWidth < SIDEBAR_COLLAPSE_THRESHOLD;
}

export interface SidebarResizerProps {
  /** 当前已固化的侧边栏宽度 */
  readonly width: number;
  /** 拖拽结束时提交的新宽度 */
  readonly onCommitWidth: (width: number) => void;
  /** 拖拽宽度小于折叠阈值（< 140px）松手时触发收起 */
  readonly onCollapse: () => void;
  /** 拖拽进入/离开折叠预提示态时实时通知父组件（< 140px 为 true） */
  readonly onCollapsePreviewChange?: (pendingCollapse: boolean) => void;
}

/**
 * 侧边栏宽度调节控制器（含三段式拖拽预览、安全贴边区与无打扰折叠预提示）。
 *
 * 三段式交互：
 * - [220px, 420px]：正常调宽，预览线跟随指针，松手提交夹取后宽度；
 * - [140px, 220px)：安全贴边吸附区（防误折叠），预览线停靠在 220px 边界，松手提交 220px；
 * - < 140px：进入折叠预提示态，预览线停靠左缘 2px 处并呈现柔和左向收起箭头，松手触发收起。
 *
 * 性能考量：
 * 将拖拽时的 previewWidth 实时状态内聚在组件内部，pointermove 仅刷新 Resizer 自身的虚线，
 * 避免频繁触发外层主应用与编辑器的整体重绘；折叠预提示仅在跨过 140px 阈值边界时通知一次。
 */
export function SidebarResizer({
  width,
  onCommitWidth,
  onCollapse,
  onCollapsePreviewChange,
}: SidebarResizerProps) {
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const lastReportedCollapseRef = useRef(false);
  const collapsePreviewChangeRef = useRef(onCollapsePreviewChange);
  collapsePreviewChangeRef.current = onCollapsePreviewChange;

  const updateCollapsePreview = useCallback((pendingCollapse: boolean) => {
    if (lastReportedCollapseRef.current !== pendingCollapse) {
      lastReportedCollapseRef.current = pendingCollapse;
      collapsePreviewChangeRef.current?.(pendingCollapse);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (lastReportedCollapseRef.current) {
        lastReportedCollapseRef.current = false;
        collapsePreviewChangeRef.current?.(false);
      }
    };
  }, []);

  const isCollapsePreview = previewWidth !== null && isSidebarCollapsePreview(previewWidth);
  const previewOffset =
    previewWidth === null
      ? null
      : isCollapsePreview
        ? -width + 2
        : clampSidebarWidth(previewWidth) - width;

  const handlePreview = (targetWidth: number) => {
    setPreviewWidth(targetWidth);
    updateCollapsePreview(isSidebarCollapsePreview(targetWidth));
  };

  const handleCommit = (targetWidth: number) => {
    setPreviewWidth(null);
    updateCollapsePreview(false);
    if (isSidebarCollapsePreview(targetWidth)) {
      onCollapse();
      return;
    }
    onCommitWidth(clampSidebarWidth(targetWidth));
  };

  const handleCancel = () => {
    setPreviewWidth(null);
    updateCollapsePreview(false);
  };

  return (
    <div className="z-20 hidden h-full w-0 shrink-0 min-[960px]:grid">
      {previewOffset !== null ? (
        <div
          data-testid="sidebar-resize-preview"
          data-collapse-preview={isCollapsePreview ? "true" : undefined}
          className={cx(
            "pointer-events-none relative col-start-1 row-start-1 h-full w-0 border-l border-dashed",
            isCollapsePreview
              ? "border-[var(--theme-primary)]/75 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              : "border-[var(--theme-primary)]",
            !isCollapsePreview &&
              previewWidth !== null &&
              previewWidth < SIDEBAR_MIN_WIDTH &&
              "transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          )}
          style={{ transform: `translateX(${previewOffset}px)` }}
          aria-hidden="true"
        >
          {isCollapsePreview ? (
            <span
              data-testid="sidebar-collapse-preview-indicator"
              className="pointer-events-none absolute left-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-full bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]"
            >
              <ChevronLeftIcon className="size-3.5 stroke-[1.75]" aria-hidden="true" />
            </span>
          ) : null}
        </div>
      ) : null}
      <SidebarResizeHandle
        width={width}
        onPreview={handlePreview}
        onCommit={handleCommit}
        onCancel={handleCancel}
      />
    </div>
  );
}

interface SidebarResizeHandleProps {
  readonly width: number;
  readonly onPreview: (width: number) => void;
  readonly onCommit: (width: number) => void;
  readonly onCancel: () => void;
}

function SidebarResizeHandle({ width, onPreview, onCommit, onCancel }: SidebarResizeHandleProps) {
  const { t } = useTranslation();
  const stopTrackingRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      stopTrackingRef.current?.();
      stopTrackingRef.current = null;
    };
  }, []);

  return (
    <div
      className="group col-start-1 row-start-1 grid h-full w-1.5 -translate-x-1/2 cursor-col-resize touch-none place-items-center"
      role="separator"
      aria-label={t("sidebar.resizeSidebarAria")}
      aria-orientation="vertical"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      onPointerDown={(event) => {
        event.preventDefault();
        stopTrackingRef.current?.();
        const pointerId = event.pointerId;
        const target = event.currentTarget;
        target.setPointerCapture?.(pointerId);
        onPreview(event.clientX);

        const handlePointerMove = (moveEvent: PointerEvent) => {
          onPreview(moveEvent.clientX);
        };

        const stopTracking = () => {
          if (target.hasPointerCapture?.(pointerId)) {
            target.releasePointerCapture?.(pointerId);
          }
          window.removeEventListener("pointermove", handlePointerMove);
          window.removeEventListener("pointerup", handlePointerUp);
          window.removeEventListener("pointercancel", handlePointerCancel);
          if (stopTrackingRef.current === stopTracking) {
            stopTrackingRef.current = null;
          }
        };

        const handlePointerUp = (upEvent: PointerEvent) => {
          stopTracking();
          onCommit(upEvent.clientX);
        };

        const handlePointerCancel = () => {
          stopTracking();
          onCancel();
        };

        stopTrackingRef.current = stopTracking;
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerCancel);
      }}
    >
      <span
        className="pointer-events-none h-full w-px bg-transparent group-hover:bg-[var(--theme-primary)]"
        aria-hidden="true"
      />
    </div>
  );
}
