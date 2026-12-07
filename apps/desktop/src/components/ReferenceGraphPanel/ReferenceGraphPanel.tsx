/**
 * @file ReferenceGraphPanel.tsx
 * @description 主编辑区的关系图谱：状态分支、视图范围切换、画布、引用位置浮层与键盘播报。
 *
 * 布局契约（与设计草图一致）：图谱占据整个主区域，控件以浮层形式贴在画布上 ——
 * 「工作区总览 / 局部图」在左上角，缩放在右上角，中心文档的「打开」动作在左下角。
 * 画布本身不画常驻的工具行，节点与连线因此拥有完整的阅读面积。
 *
 * 本文件只负责「状态 → 该显示什么」以及把宿主的 props 接到画布上：
 * - 状态区交给 `GraphStates`（无工作区/扫描中/暂无引用/读取失败）；
 * - `ready` 时渲染 `GraphCanvas`，画布自己负责布局与键盘导航；
 * - 点开某条连线后由 `GraphEdgeList` 列出引用位置，关闭时把焦点还给触发它的连线。
 *
 * `ready` 但没有文档或视图模型为空属于调用方契约违约（`ready` 的定义就是「有可绘制的关系」）：
 * 这里降级为「暂无引用」，而不是留一片空白。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { ReferenceGraphMode, ReferenceGraphViewEdge } from "../../lib/reference-graph-view";
import { cx } from "../../lib/cx";
import { GraphCanvas } from "./GraphCanvas";
import { GraphEdgeList } from "./GraphEdgeList";
import { GraphStates } from "./GraphStates";
import type { ReferenceGraphPanelProps } from "./types";

/** 两种视图的固定顺序（分段控件遍历用）。 */
const MODE_ORDER: readonly ReferenceGraphMode[] = ["overview", "local"];

const MODE_LABEL_KEYS: Record<ReferenceGraphMode, "graph.overview" | "graph.localGraph"> = {
  overview: "graph.overview",
  local: "graph.localGraph",
};

export function ReferenceGraphPanel({
  status,
  documents,
  errors,
  onRetry,
  onSelectDocument,
  onOpenDocument,
  view,
  onToggleMode,
  onSelectEdge,
  onOpenSourceLine,
}: ReferenceGraphPanelProps) {
  const { t } = useTranslation();
  // 只记边的身份，位置列表每次从**当前视图**取：缓存的 `edge` 对象会带着旧行号，
  // 编辑插入空行后点开仍指向原来的行。
  const [selectedEdgeKey, setSelectedEdgeKey] = useState<{
    readonly from: string;
    readonly to: string;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const edgeTriggerRef = useRef<Element | null>(null);

  const selectedEdge = useMemo(() => {
    if (!selectedEdgeKey) return null;
    return (
      view.edges.find(
        (edge) => edge.from === selectedEdgeKey.from && edge.to === selectedEdgeKey.to,
      ) ?? null
    );
  }, [selectedEdgeKey, view]);

  // 视图变化后旧边可能已经不在图里：直接关掉浮层，避免列出过期位置。
  useEffect(() => {
    if (selectedEdgeKey && !selectedEdge) setSelectedEdgeKey(null);
  }, [selectedEdge, selectedEdgeKey]);

  const handleSelectEdge = (edge: ReferenceGraphViewEdge): void => {
    edgeTriggerRef.current = document.activeElement;
    setSelectedEdgeKey({ from: edge.from, to: edge.to });
    onSelectEdge?.(edge);
  };

  const handleCloseEdgeList = (): void => {
    setSelectedEdgeKey(null);
    const trigger = edgeTriggerRef.current;
    if (trigger instanceof HTMLElement || trigger instanceof SVGElement) trigger.focus();
  };

  const isEmpty = documents.length === 0 || view.nodes.length === 0;
  if (status !== "ready" || isEmpty) {
    return (
      <GraphStates
        status={status === "ready" ? "empty" : status}
        errors={errors}
        onRetry={onRetry}
      />
    );
  }

  const centeredName =
    view.centerPath === null
      ? null
      : (documents.find((document) => document.path === view.centerPath)?.name ?? null);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        role="group"
        aria-label={t("graph.viewModeAria")}
        className="absolute left-2 top-2 z-10 flex items-center gap-0.5 rounded-lg bg-[color-mix(in_srgb,var(--theme-surface)_88%,transparent)] p-0.5"
      >
        {MODE_ORDER.map((mode) => {
          const isActive = view.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              autoFocus={isActive}
              aria-pressed={isActive}
              className={cx(
                "h-7 rounded-md border border-transparent bg-transparent px-2.5 text-[12px] leading-none text-[var(--theme-control-subtle)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none",
                isActive &&
                  "border-[var(--theme-border)] bg-[var(--theme-primary-soft)] text-[var(--theme-title)]",
              )}
              onClick={() => onToggleMode(mode)}
            >
              {t(MODE_LABEL_KEYS[mode])}
            </button>
          );
        })}
      </div>

      <GraphCanvas
        view={view}
        onSelectDocument={onSelectDocument}
        onOpenDocument={onOpenDocument}
        onSelectEdge={handleSelectEdge}
        onAnnounce={setAnnouncement}
      />

      {centeredName !== null && view.centerPath !== null ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-start p-2">
          <button
            type="button"
            className="pointer-events-auto h-7 max-w-[min(320px,100%)] overflow-hidden text-ellipsis whitespace-nowrap rounded-md border-0 bg-transparent px-2 text-[12px] leading-none text-[var(--theme-control-text)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
            onClick={() => onOpenDocument(view.centerPath!)}
          >
            {t("graph.openCentered", { name: centeredName })}
          </button>
        </div>
      ) : null}

      {selectedEdge ? (
        <GraphEdgeList
          edge={selectedEdge}
          onClose={handleCloseEdgeList}
          onOpenDocument={onOpenDocument}
          onOpenSourceLine={onOpenSourceLine}
        />
      ) : null}

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
