/**
 * @file GraphEdgeList.tsx
 * @description 点开一条边后列出的「引用位置」浮层：每一处引用一行，可跳到源文档。
 *
 * 位置来自索引的 `ReferenceLocation`（源文档 + 源内范围 + 地址原文），面板不解析 Markdown。
 * 浮层是临时界面：只用边框与底色分层，不做卡片阴影或渐变。
 */

import { ArrowTopRightOnSquareIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { basename } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import { useEffect, useRef } from "react";
import type { ReferenceLocation } from "../../app/references/reference-index";
import type { ReferenceGraphViewEdge } from "../../lib/reference-graph-view";

export interface GraphEdgeListProps {
  readonly edge: ReferenceGraphViewEdge;
  readonly onClose: () => void;
  readonly onOpenDocument: (path: string) => void;
  readonly onOpenSourceLine?: (location: ReferenceLocation) => void;
}

const rowIconClassName =
  "size-4 shrink-0 fill-none stroke-current stroke-[1.35] [stroke-linecap:round] [stroke-linejoin:round]";

export function GraphEdgeList({
  edge,
  onClose,
  onOpenDocument,
  onOpenSourceLine,
}: GraphEdgeListProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // 打开即接管焦点：键盘用户不必再 Tab 一遍整个画布才能关掉浮层。
  useEffect(() => {
    dialogRef.current?.focus();
  }, [edge]);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-label={t("graph.referenceLocations")}
      tabIndex={-1}
      className="absolute inset-x-1 bottom-1 z-10 flex max-h-[70%] flex-col overflow-hidden rounded-lg border border-[var(--theme-border)] bg-[var(--theme-chrome)] outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--theme-border)] px-2 py-1.5">
        <p className="m-0 text-[13px] font-medium leading-5 text-[var(--theme-title)]">
          {t("graph.referenceLocations")}
        </p>
        <button
          type="button"
          className="grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-subtle)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
          aria-label={t("graph.closeLocationsAria")}
          title={t("graph.closeLocationsAria")}
          onClick={onClose}
        >
          <XMarkIcon aria-hidden="true" className={rowIconClassName} />
        </button>
      </div>
      <ul className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto p-1">
        {edge.locations.map((location) => {
          const sourceName = basename(location.sourcePath);
          const line = location.line;
          return (
            <li key={`${location.sourcePath}:${location.sourceRange.from}`}>
              <button
                type="button"
                className="flex w-full min-w-0 items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-[13px] leading-5 text-[var(--theme-control-text)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
                title={location.sourcePath}
                onClick={() => {
                  if (onOpenSourceLine && line !== null) {
                    onOpenSourceLine(location);
                  } else onOpenDocument(location.sourcePath);
                }}
              >
                <ArrowTopRightOnSquareIcon aria-hidden="true" className={rowIconClassName} />
                <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                  {sourceName}
                </span>
                <span className="ml-auto min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[11px] leading-4 text-[var(--theme-control-subtle)]">
                  {line === null ? location.rawTarget : `${t("graph.locationLine", { line })}`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
