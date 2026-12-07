/**
 * @file ReferenceGraphSurface.tsx
 * @description 主编辑区的文档关系图谱：把索引 store、视图 store 与画布拼成一个完整界面。
 *
 * 生命周期：本组件只在图谱打开时挂载；索引 store 由 App 持有（`useWorkspaceReferenceIndex`），
 * 所以关闭图谱只卸载画布，索引与「总览 / 中心 / 已展开」都保留。再次进入时：
 * - 不重扫磁盘（`start()` 幂等）；
 * - 仍停在离开前的视图，不会跳回总览。
 *
 * 索引惰性启动：只有第一次打开图谱才扫描工作区；没进过图谱的会话不会产生任何磁盘读取。
 *
 * 交互契约（与 DESIGN.md 的「文档引用关系」一致）：
 * - 总览单击 → 以该文档为中心进入局部图；
 * - 局部图单击 → 展开该节点的入链与出链，保留中心与已有关系；
 * - 打开正文走独立回调，由宿主负责打开文档并退出图谱。
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { basename, normalizePath } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import type { ReferenceLocation } from "../../app/references/reference-index";
import { useDocumentSnapshot } from "../../app/document-store";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import type { ReferenceIndexStore } from "../../app/stores/reference-index-store";
import { useReferenceGraphStore } from "../../app/stores/reference-graph-store";
import { buildReferenceGraphView, type ReferenceGraphMode } from "../../lib/reference-graph-view";
import { shouldResetGraphCenter } from "../../app/references/graph-center-recovery";
import { resolveReferenceGraphStatus } from "../../app/references/graph-status";
import { GraphTitleBarActions } from "./GraphTitleBarActions";
import { ReferenceGraphPanel } from "./ReferenceGraphPanel";

export interface ReferenceGraphSurfaceProps {
  /** App 持有的索引 store；关闭图谱不会销毁它。 */
  readonly indexStore: ReferenceIndexStore;
  /** 打开正文（宿主要负责退出图谱）。 */
  readonly onOpenDocument: (path: string) => void;
  /** 打开引用所在的文档并跳到该引用位置。 */
  readonly onOpenSourceLine: (location: ReferenceLocation) => void;
  /** 「返回正文」：关闭图谱，恢复编辑器。 */
  readonly onReturn: () => void;
  /**
   * 是否显示图谱自带的顶栏。
   *
   * macOS 用应用自绘标题栏承载「返回正文」；没有自绘标题栏的平台（Windows / Linux）
   * 原生标题栏放不下应用按钮，图谱必须自带一条退出栏，否则用户会被困在图里。
   */
  readonly showHeader?: boolean;
}

export function ReferenceGraphSurface({
  indexStore,
  onOpenDocument,
  onOpenSourceLine,
  onReturn,
  showHeader = false,
}: ReferenceGraphSurfaceProps) {
  const { t } = useTranslation();
  const snapshot = useDocumentSnapshot();
  const hasFolder = useFileTreeStore((state) => state.folder !== null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const indexStatus = indexStore((state) => state.status);
  const documents = indexStore((state) => state.documents);
  const forward = indexStore((state) => state.forward);
  const reverse = indexStore((state) => state.reverse);
  const errors = indexStore((state) => state.errors);
  const startIndex = indexStore((state) => state.start);
  const retryIndex = indexStore((state) => state.retry);

  const graphMode = useReferenceGraphStore((state) => state.mode);
  const graphCenterPath = useReferenceGraphStore((state) => state.centerPath);
  const graphExpandedPaths = useReferenceGraphStore((state) => state.expandedPaths);
  const selectGraphOverview = useReferenceGraphStore((state) => state.selectOverview);
  const setGraphCenter = useReferenceGraphStore((state) => state.setCenter);
  const expandGraphNode = useReferenceGraphStore((state) => state.expand);

  // 惰性扫描：图谱第一次打开时才启动；`start()` 幂等，重复进入不会重扫。
  useEffect(() => {
    void startIndex();
  }, [startIndex]);

  // 中心失效自愈：切换工作区后旧中心不在新索引里，局部图会算成空视图。
  useEffect(() => {
    const needsReset = shouldResetGraphCenter({
      mode: graphMode,
      centerPath: graphCenterPath,
      indexStatus,
      documents,
    });
    if (needsReset) selectGraphOverview();
  }, [documents, graphCenterPath, graphMode, indexStatus, selectGraphOverview]);

  /**
   * 打开图谱时的默认视图：以当前文档为中心的局部图。
   *
   * 只在当前文档确实在索引里时切中心；没有打开文档、或文档还没进索引（未命名草稿、
   * 工作区外文件）时保持上一次的视图，避免把用户探索中的局部图清掉。
   */
  const appliedDefaultView = useRef(false);
  useEffect(() => {
    if (appliedDefaultView.current || documents.length === 0) return;
    appliedDefaultView.current = true;
    const activePath = snapshot.filePath ? normalizePath(snapshot.filePath) : null;
    if (!activePath || !documents.some((document) => document.path === activePath)) return;
    if (graphMode === "local" && graphCenterPath === activePath) return;
    setGraphCenter(activePath);
  }, [documents, graphCenterPath, graphMode, setGraphCenter, snapshot.filePath]);

  // Escape 只在焦点还停在画布外的控件上时退出图谱；画布内的 Escape 用于把焦点送回中心。
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="list"]')) return;
      event.preventDefault();
      onReturn();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onReturn]);

  const view = useMemo(
    () =>
      buildReferenceGraphView({
        index: { documents, forward, reverse },
        mode: graphMode,
        centerPath: graphCenterPath,
        expandedPaths: graphExpandedPaths,
      }),
    [documents, forward, reverse, graphMode, graphCenterPath, graphExpandedPaths],
  );

  const graphDocuments = useMemo(
    () => documents.map((document) => ({ path: document.path, name: basename(document.path) })),
    [documents],
  );

  const status = resolveReferenceGraphStatus({
    hasWorkspace: hasFolder,
    indexStatus,
    errorCount: errors.length,
    documentCount: documents.length,
  });

  /** 总览单击 = 以该文档为中心；局部图单击 = 展开它的入链与出链。 */
  const handleSelectDocument = useCallback(
    (path: string) => {
      if (graphMode === "overview") setGraphCenter(path);
      else expandGraphNode(path);
    },
    [expandGraphNode, graphMode, setGraphCenter],
  );

  /** 切回局部图时需要一个中心：优先已有中心，其次当前文档，最后工作区第一篇。 */
  const handleToggleMode = useCallback(
    (mode: ReferenceGraphMode) => {
      if (mode === graphMode) return;
      if (mode === "overview") {
        selectGraphOverview();
        return;
      }
      const activePath = snapshot.filePath ? normalizePath(snapshot.filePath) : null;
      const target =
        graphCenterPath ??
        (activePath && documents.some((document) => document.path === activePath)
          ? activePath
          : (documents[0]?.path ?? null));
      if (target) setGraphCenter(target);
    },
    [documents, graphCenterPath, graphMode, selectGraphOverview, setGraphCenter, snapshot.filePath],
  );

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={t("graph.surfaceAria")}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--theme-surface)]"
    >
      {showHeader ? (
        <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-[var(--theme-border)] px-3">
          <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-medium leading-none text-[var(--theme-title)]">
            {t("graph.title")}
          </strong>
          <GraphTitleBarActions onBack={onReturn} />
        </div>
      ) : null}
      <ReferenceGraphPanel
        status={status}
        documents={graphDocuments}
        errors={errors}
        view={view}
        onRetry={() => void retryIndex()}
        onSelectDocument={handleSelectDocument}
        onOpenDocument={onOpenDocument}
        onOpenSourceLine={onOpenSourceLine}
        onToggleMode={handleToggleMode}
      />
    </div>
  );
}
