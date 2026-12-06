/**
 * @file GraphCanvas.tsx
 * @description 图谱画布：确定性径向布局 + SVG 边/节点 + 键盘导航。
 *
 * 职责边界：本文件只画「已经算好的视图模型」。坐标由 `layoutReferenceGraph` 按容器实测尺寸
 * 给出，容器宽度变化（拖侧栏、缩放窗口）只重新布局，不保存任何坐标状态。
 *
 * 交互契约：
 * - 单击节点 = `onSelectDocument`（切换/展开关系），双击 = `onOpenDocument`；
 * - 节点悬停或聚焦时出现独立的「打开正文」按钮，右键同样唤出它 —— 打开正文不能只有隐式手势；
 * - 边可点击/可聚焦，触发 `onSelectEdge` 打开引用位置列表；
 * - 容器 `role="list"`，节点 `role="listitem"` 走 roving tabindex：Tab 进一次，方向键在相邻
 *   节点间移动，Enter 展开，Mod+Enter 打开正文，Escape 回到中心。
 */

import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { layoutReferenceGraph } from "../../lib/reference-graph-layout";
import type { ReferenceGraphView, ReferenceGraphViewEdge } from "../../lib/reference-graph-view";
import { GraphNode, GRAPH_NODE_BOX } from "./GraphNode";

/** 边的可见线段两端各内缩多少，避免压住节点方框与箭头。 */
const EDGE_START_INSET = 26;
const EDGE_END_INSET = 30;
/** 引用处数标签相对线段中点的垂直偏移。 */
const EDGE_LABEL_OFFSET = 9;
/** 边的点击热区宽度（视觉线宽仍是一条细线）。 */
const EDGE_HIT_WIDTH = 14;
/** 方向键选中相邻节点的最小方向余弦：约 70° 锥角内的邻居才算「那个方向」。 */
const MIN_DIRECTION_SCORE = 0.35;
/** 「打开正文」浮层按钮相对节点方框右上角的偏移。 */
const OPEN_BUTTON_SIZE = 28;
const OPEN_BUTTON_OFFSET_X = 8;
const OPEN_BUTTON_OFFSET_Y = 8;

const ARROW_VECTORS: Record<string, readonly [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

interface EdgeGeometry {
  readonly d: string;
  readonly labelX: number;
  readonly labelY: number;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 节点中心到节点中心的直线，两端内缩后作为可见线段；中点旁给引用处数留位置。 */
function createEdgeGeometry(from: CanvasPoint, to: CanvasPoint): EdgeGeometry | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) return null;

  const ux = dx / length;
  const uy = dy / length;
  const startInset = Math.min(EDGE_START_INSET, length * 0.35);
  const endInset = Math.min(EDGE_END_INSET, length * 0.35);
  const startX = from.x + ux * startInset;
  const startY = from.y + uy * startInset;
  const endX = to.x - ux * endInset;
  const endY = to.y - uy * endInset;
  return {
    d: `M ${roundCoordinate(startX)} ${roundCoordinate(startY)} L ${roundCoordinate(endX)} ${roundCoordinate(endY)}`,
    labelX: roundCoordinate((startX + endX) / 2 - uy * EDGE_LABEL_OFFSET),
    labelY: roundCoordinate((startY + endY) / 2 + ux * EDGE_LABEL_OFFSET),
  };
}

export interface GraphCanvasProps {
  readonly view: ReferenceGraphView;
  readonly onSelectDocument: (path: string) => void;
  readonly onOpenDocument: (path: string) => void;
  readonly onSelectEdge: (edge: ReferenceGraphViewEdge) => void;
  /** 键盘操作的播报文案由面板翻译后回传，画布不持有文案。 */
  readonly onAnnounce: (message: string) => void;
}

/**
 * 关系画布。
 *
 * `focusedPath` 是 roving tabindex 的游标；视图变化后失效时自动回落到中心（或第一个节点）。
 */
export function GraphCanvas({
  view,
  onSelectDocument,
  onOpenDocument,
  onSelectEdge,
  onAnnounce,
}: GraphCanvasProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const arrowId = `reference-graph-arrow-${useId().replace(/[:]/g, "")}`;

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => layoutReferenceGraph(view, viewport), [view, viewport]);
  // 大图等比缩进视口：300 篇总览布局约 1.2 万 px 见方，按原尺寸渲染时首屏只会看到空白。
  const fitted = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) {
      return { width: layout.width, height: layout.height };
    }
    const scale = Math.min(
      1,
      viewport.width / Math.max(layout.width, 1),
      viewport.height / Math.max(layout.height, 1),
    );
    return {
      width: Math.max(1, Math.round(layout.width * scale)),
      height: Math.max(1, Math.round(layout.height * scale)),
    };
  }, [layout.height, layout.width, viewport.height, viewport.width]);
  const positions = useMemo(() => {
    const map = new Map<string, CanvasPoint>();
    for (const node of layout.nodes) map.set(node.path, { x: node.x, y: node.y });
    return map;
  }, [layout]);
  const nameOfPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of view.nodes) map.set(node.path, node.name);
    return map;
  }, [view]);

  const tabbablePath = useMemo(() => {
    if (focusedPath && view.nodes.some((node) => node.path === focusedPath)) return focusedPath;
    return view.centerPath ?? view.nodes[0]?.path ?? null;
  }, [focusedPath, view]);

  function findNodeElement(path: string): SVGGElement | null {
    const candidates = containerRef.current?.querySelectorAll<SVGGElement>("[data-graph-node]");
    for (const candidate of candidates ?? []) {
      if (candidate.dataset.graphNode === path) return candidate;
    }
    return null;
  }

  function focusNode(path: string | null): void {
    if (!path) return;
    setFocusedPath(path);
    findNodeElement(path)?.focus();
  }

  /**
   * 方向键选节点：先取与焦点节点直接相连的邻居；邻居里没有「朝向按键方向」的节点时，
   * 回退到图中所有节点。
   *
   * 回退是必要行为：总览里每个孤立文档都自成连通分量，只枚举邻居会让键盘用户在
   * 第一个孤立节点上原地卡住，永远到不了其他分量。
   */
  function pickAdjacentPath(fromPath: string, key: string): string | null {
    const direction = ARROW_VECTORS[key];
    const from = positions.get(fromPath);
    if (!direction || !from) return null;

    const scoreAmong = (candidatePaths: Iterable<string>): string | null => {
      let best: { readonly path: string; readonly score: number } | null = null;
      for (const path of [...candidatePaths].toSorted(comparePaths)) {
        if (path === fromPath) continue;
        const target = positions.get(path);
        if (!target) continue;
        const dx = target.x - from.x;
        const dy = target.y - from.y;
        const length = Math.hypot(dx, dy);
        if (length === 0) continue;
        const score = (dx / length) * direction[0] + (dy / length) * direction[1];
        if (score <= MIN_DIRECTION_SCORE) continue;
        if (!best || score > best.score) best = { path, score };
      }
      return best?.path ?? null;
    };

    const neighbours = new Set<string>();
    for (const edge of view.edges) {
      if (edge.from === fromPath) neighbours.add(edge.to);
      else if (edge.to === fromPath) neighbours.add(edge.from);
    }

    const amongNeighbours = scoreAmong(neighbours);
    if (amongNeighbours) return amongNeighbours;
    return scoreAmong(view.nodes.map((node) => node.path));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      focusNode(view.centerPath ?? view.nodes[0]?.path ?? null);
      return;
    }

    // 事件来自节点组本身或它内部的图标/文本：向上找到最近的节点祖先。
    const target = event.target instanceof Element ? event.target : null;
    const nodePath = target?.closest("[data-graph-node]")?.getAttribute("data-graph-node") ?? null;
    if (!nodePath) return;

    if (event.key === "Enter") {
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) onOpenDocument(nodePath);
      else handleSelect(nodePath);
      return;
    }

    const next = pickAdjacentPath(nodePath, event.key);
    if (!next) return;
    event.preventDefault();
    focusNode(next);
  }

  function handleSelect(path: string): void {
    onSelectDocument(path);
    onAnnounce(
      view.mode === "overview"
        ? t("graph.localGraphAnnounce", { name: nameOfPath.get(path) ?? path })
        : t("graph.expandedAnnounce", { name: nameOfPath.get(path) ?? path }),
    );
  }

  function handleEdgeKeyDown(
    event: KeyboardEvent<SVGPathElement>,
    edge: ReferenceGraphViewEdge,
  ): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelectEdge(edge);
  }

  function handleNodeContextMenu(event: MouseEvent<Element>, path: string): void {
    event.preventDefault();
    setHoveredPath(path);
  }

  // 「打开正文」按钮只在鼠标悬停/右键，或键盘真的把焦点交给某个节点时出现：
  // 常驻按钮会把安静的侧栏塞满图标，但只有悬停才可用又会把键盘用户挡在外面。
  const openPath = hoveredPath ?? focusedPath;
  const openPoint = openPath ? positions.get(openPath) : undefined;
  const showOpenButton = openPoint !== undefined && openPath !== null;

  return (
    <div
      ref={containerRef}
      role="list"
      aria-label={t("graph.listAria")}
      className="relative min-h-0 flex-1 overflow-auto p-0"
      onKeyDown={handleKeyDown}
      onMouseLeave={() => setHoveredPath(null)}
      onBlur={(event) => {
        // 焦点离开整张图时清掉游标，roving tabindex 回到中心节点。
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFocusedPath(null);
      }}
    >
      <div
        className="relative"
        style={{ width: fitted.width, height: fitted.height, minWidth: "100%", minHeight: "100%" }}
      >
        <svg
          role="presentation"
          width={fitted.width}
          height={fitted.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          preserveAspectRatio="xMidYMid meet"
          className="block overflow-visible"
        >
          <defs>
            <marker
              id={arrowId}
              viewBox="0 0 8 8"
              refX={6.5}
              refY={4}
              markerWidth={8}
              markerHeight={8}
              orient="auto"
            >
              <path
                d="M0 0.5 L6.5 4 L0 7.5 z"
                className="fill-[var(--theme-border-strong)]"
                aria-hidden="true"
              />
            </marker>
          </defs>

          <g>
            {view.edges.map((edge) => {
              const from = positions.get(edge.from);
              const to = positions.get(edge.to);
              if (!from || !to) return null;
              const geometry = createEdgeGeometry(from, to);
              if (!geometry) return null;
              const edgeLabel = t("graph.edgeAria", {
                from: nameOfPath.get(edge.from) ?? edge.from,
                to: nameOfPath.get(edge.to) ?? edge.to,
                places: String(edge.count),
              });
              return (
                <g key={`${edge.from}\u0000${edge.to}`} role="listitem" aria-label={edgeLabel}>
                  <path
                    d={geometry.d}
                    fill="none"
                    strokeWidth={1.25}
                    markerEnd={`url(#${arrowId})`}
                    className="pointer-events-none stroke-[var(--theme-border-strong)]"
                  />
                  <path
                    d={geometry.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={EDGE_HIT_WIDTH}
                    strokeLinecap="round"
                    role="button"
                    tabIndex={0}
                    aria-label={edgeLabel}
                    className="cursor-pointer outline-none transition-[stroke] duration-150 ease-out hover:stroke-[var(--theme-primary-soft)] focus-visible:stroke-[var(--theme-primary-soft)] motion-reduce:transition-none"
                    onClick={() => onSelectEdge(edge)}
                    onKeyDown={(event) => handleEdgeKeyDown(event, edge)}
                  />
                  <text
                    x={geometry.labelX}
                    y={geometry.labelY}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    strokeWidth={3}
                    paintOrder="stroke"
                    className="pointer-events-none fill-[var(--theme-control-subtle)] stroke-[var(--theme-chrome)] text-[11px] leading-4"
                    aria-hidden="true"
                  >
                    {edge.count}
                  </text>
                </g>
              );
            })}
          </g>

          <g>
            {view.nodes.map((node) => {
              const point = positions.get(node.path);
              if (!point) return null;
              return (
                <GraphNode
                  key={node.path}
                  node={node}
                  x={point.x}
                  y={point.y}
                  label={t("graph.nodeAria", {
                    name: node.name,
                    incoming: String(node.incomingCount),
                    outgoing: String(node.outgoingCount),
                  })}
                  isTabbable={node.path === tabbablePath}
                  isFocused={node.path === tabbablePath}
                  onFocusNode={setFocusedPath}
                  onHoverNode={setHoveredPath}
                  onContextNode={handleNodeContextMenu}
                  onSelect={handleSelect}
                  onOpen={onOpenDocument}
                />
              );
            })}
          </g>
        </svg>

        {showOpenButton && openPoint ? (
          <button
            type="button"
            className="absolute grid place-items-center rounded-lg border border-[var(--theme-border)] bg-[var(--theme-chrome)] text-[var(--theme-control-subtle)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
            style={{
              left:
                openPoint.x + GRAPH_NODE_BOX.width / 2 - OPEN_BUTTON_SIZE - OPEN_BUTTON_OFFSET_X,
              top: openPoint.y - GRAPH_NODE_BOX.height / 2 - OPEN_BUTTON_OFFSET_Y,
              width: OPEN_BUTTON_SIZE,
              height: OPEN_BUTTON_SIZE,
            }}
            aria-label={t("graph.openDocumentAria", {
              name: nameOfPath.get(openPath) ?? openPath,
            })}
            title={t("graph.openDocument")}
            onClick={(event) => {
              event.stopPropagation();
              onOpenDocument(openPath);
            }}
          >
            <ArrowTopRightOnSquareIcon aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
