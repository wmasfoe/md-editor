/**
 * @file GraphCanvas.tsx
 * @description 图谱画布：确定性径向布局 + SVG 连线/胶囊节点 + 键盘导航。
 *
 * 职责边界：本文件只画「已经算好的视图模型」。坐标由 `layoutReferenceGraph` 按容器实测尺寸
 * 给出，容器尺寸变化（窗口缩放、侧栏拖动）只重新布局，不保存任何坐标状态。
 *
 * 视觉契约与设计草图一致：
 * - 连线是一条 1 px 细线 + 小箭头，悬停/聚焦才提亮，不常驻引用次数；
 * - 节点是文件名胶囊，只有中心节点用主色底与主色边框；
 * - 缩放控件固定在视口右上角，不随画布滚动离开视野。
 *
 * 交互契约：
 * - 单击节点 = `onSelectDocument`（切换/展开关系），双击 = `onOpenDocument`；
 * - 节点悬停或聚焦时出现独立的「打开正文」按钮，右键同样唤出它；
 * - 连线可点击/可聚焦，触发 `onSelectEdge` 打开引用位置列表；
 * - 容器 `role="list"`，节点 `role="listitem"` 走 roving tabindex：Tab 进一次，方向键在
 *   相邻节点间移动，Enter 展开，Mod+Enter 打开正文，Escape 回到中心。
 */

import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { cx } from "../../lib/cx";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { layoutReferenceGraph } from "../../lib/reference-graph-layout";
import type { ReferenceGraphView, ReferenceGraphViewEdge } from "../../lib/reference-graph-view";
import { GRAPH_NODE_HEIGHT, graphNodeWidth } from "../../lib/reference-graph-node-size";
import { GraphNode } from "./GraphNode";

/** 连线与胶囊之间保留的空隙（px）。 */
const EDGE_NODE_GAP = 3;
/** 边的点击热区宽度（视觉线宽仍是一条细线）。 */
const EDGE_HIT_WIDTH = 12;
/** 方向键选中相邻节点的最小方向余弦：约 70° 锥角内的邻居才算「那个方向」。 */
const MIN_DIRECTION_SCORE = 0.35;
/** 「打开正文」浮层按钮尺寸与相对胶囊右上角的偏移。 */
const OPEN_BUTTON_SIZE = 24;
const OPEN_BUTTON_OFFSET = 7;

/** 缩放档位：大图必须能缩到「看得见全貌」，又能回到 1:1 操作。 */
const ZOOM_STEPS = [1, 0.6, 0.35] as const;
/** 手势缩放的范围：既能俯瞰 300 篇文档，也不至于把胶囊缩到看不见。 */
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
/** 滚轮/捏合缩放的速度：deltaY 每 120 约缩放 26%。 */
const WHEEL_ZOOM_SENSITIVITY = 0.0025;

/** 拖拽平移的起点：记录按下时的指针位置与当时的滚动位置。 */
interface PanState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
}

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
}

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 从矩形中心沿单位向量到矩形边界的距离（胶囊宽度按每个节点自己的标签估算）。 */
function boundaryInset(width: number, height: number, ux: number, uy: number): number {
  const horizontal = Math.abs(ux) > 1e-6 ? width / 2 / Math.abs(ux) : Number.POSITIVE_INFINITY;
  const vertical = Math.abs(uy) > 1e-6 ? height / 2 / Math.abs(uy) : Number.POSITIVE_INFINITY;
  return Math.min(horizontal, vertical) + EDGE_NODE_GAP;
}

/**
 * 两个胶囊之间的可见线段。
 *
 * 两端按**各自的**胶囊尺寸内缩：固定内缩会让长文件名胶囊被连线压住，而短胶囊又留出过多空隙。
 */
function createEdgeGeometry(
  from: CanvasPoint,
  fromWidth: number,
  to: CanvasPoint,
  toWidth: number,
): EdgeGeometry | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) return null;

  const ux = dx / length;
  const uy = dy / length;
  const startInset = boundaryInset(fromWidth, GRAPH_NODE_HEIGHT, ux, uy);
  const endInset = boundaryInset(toWidth, GRAPH_NODE_HEIGHT, ux, uy);
  if (startInset + endInset >= length) return null;

  const startX = from.x + ux * startInset;
  const startY = from.y + uy * startInset;
  const endX = to.x - ux * endInset;
  const endY = to.y - uy * endInset;
  return {
    d: `M ${roundCoordinate(startX)} ${roundCoordinate(startY)} L ${roundCoordinate(endX)} ${roundCoordinate(endY)}`,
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
  const panRef = useRef<PanState | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const arrowId = `reference-graph-arrow-${useId().replace(/[:]/g, "")}`;

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  /**
   * 缩放的锚点：记录「锚点下面的内容坐标」，缩放后把同一内容点放回锚点。
   * 光标缩放与触控板捏合因此不会把用户正在看的地方甩出视口。
   */
  const zoomAnchorRef = useRef<{
    contentX: number;
    contentY: number;
    anchorX: number;
    anchorY: number;
  } | null>(null);

  const zoomTo = useCallback((next: number, anchor?: { x: number; y: number }) => {
    const element = containerRef.current;
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
    if (!element || Math.abs(clamped - zoomRef.current) < 0.001) return;
    const anchorX = anchor?.x ?? element.clientWidth / 2;
    const anchorY = anchor?.y ?? element.clientHeight / 2;
    zoomAnchorRef.current = {
      contentX: (element.scrollLeft + anchorX) / zoomRef.current,
      contentY: (element.scrollTop + anchorY) / zoomRef.current,
      anchorX,
      anchorY,
    };
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  // 缩放后把内容锚点放回去。用 layout effect：等新尺寸生效再写滚动位置，避免被旧宽度夹住。
  useLayoutEffect(() => {
    const element = containerRef.current;
    const anchor = zoomAnchorRef.current;
    if (!element || !anchor) return;
    zoomAnchorRef.current = null;
    element.scrollLeft = anchor.contentX * zoom - anchor.anchorX;
    element.scrollTop = anchor.contentY * zoom - anchor.anchorY;
  }, [zoom]);

  const layout = useMemo(() => layoutReferenceGraph(view, viewport), [view, viewport]);
  // 缩放用统一的 CSS transform 作用在**整个内容层**上：SVG 坐标与叠在上面的 HTML
  // 「打开正文」按钮因此始终一致（用 viewBox 缩放只会缩 SVG，按钮会跑到画布外）。
  const fitted = useMemo(
    () => ({
      width: Math.max(1, Math.round(layout.width * zoom)),
      height: Math.max(1, Math.round(layout.height * zoom)),
    }),
    [layout.height, layout.width, zoom],
  );

  const nodeWidths = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of view.nodes) map.set(node.path, graphNodeWidth(node.name));
    return map;
  }, [view]);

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

  const entryPath = view.centerPath ?? view.nodes[0]?.path;
  const entry = entryPath ? positions.get(entryPath) : undefined;
  const entryX = entry?.x;
  const entryY = entry?.y;
  // 首次渲染或视图切换时，把入口节点放到视口中心；手动缩放不重新居中（见 zoomTo 的锚点）。
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element || entryX === undefined || entryY === undefined) return;
    element.scrollLeft = entryX * zoomRef.current - element.clientWidth / 2;
    element.scrollTop = entryY * zoomRef.current - element.clientHeight / 2;
  }, [entryPath, entryX, entryY, viewport.width, viewport.height]);

  /**
   * Cmd/Ctrl + 滚轮缩放；触控板双指捏合在 Chromium / WKWebView 里同样派发 ctrl+wheel，
   * 因此这一条监听同时覆盖鼠标手势与捏合。普通滚轮保持滚动，不拦截。
   */
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomTo(zoomRef.current * Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [zoomTo]);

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
      let best: {
        readonly path: string;
        readonly score: number;
        readonly distance: number;
      } | null = null;
      for (const path of [...candidatePaths].toSorted(comparePaths)) {
        if (path === fromPath) continue;
        const target = positions.get(path);
        if (!target) continue;
        const dx = target.x - from.x;
        const dy = target.y - from.y;
        const distance = Math.hypot(dx, dy);
        if (distance === 0) continue;
        const score = (dx / distance) * direction[0] + (dy / distance) * direction[1];
        if (score <= MIN_DIRECTION_SCORE) continue;
        // 方向优先、距离次之：从网格底部按 ↑ 应该到正上方最近的一篇，
        // 而不是同方向最远的那篇（只按方向打分会让远处节点先赢）。
        const better =
          !best ||
          score > best.score + 1e-9 ||
          (Math.abs(score - best.score) <= 1e-9 && distance < best.distance);
        if (better) best = { path, score, distance };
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

    // 事件来自节点组本身或它内部的文本：向上找到最近的节点祖先。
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

  /**
   * 空白处按下开始拖拽平移。
   *
   * 节点、连线与按钮自己消费指针事件：从它们身上起手必须保持「单击 / 双击」的原意，
   * 不能变成平移。滚动条隐藏后，拖拽是除了滚轮与键盘之外唯一的视口移动方式。
   */
  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-graph-node], [role="button"], button, a, input')) return;
    const element = containerRef.current;
    if (!element) return;
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
    };
    // 捕获指针：光标移出画布后仍能继续拖拽，松手时也一定能收到 pointerup。
    element.setPointerCapture?.(event.pointerId);
    setIsPanning(true);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    const pan = panRef.current;
    const element = containerRef.current;
    if (!pan || !element) return;
    element.scrollLeft = pan.scrollLeft - (event.clientX - pan.startX);
    element.scrollTop = pan.scrollTop - (event.clientY - pan.startY);
  }

  function handlePointerEnd(): void {
    const pan = panRef.current;
    if (!pan) return;
    containerRef.current?.releasePointerCapture?.(pan.pointerId);
    panRef.current = null;
    setIsPanning(false);
  }

  // 「打开正文」按钮只在鼠标悬停/右键，或键盘真的把焦点交给某个节点时出现：
  // 常驻按钮会让安静的画布塞满图标，但只有悬停才可用又会把键盘用户挡在外面。
  const openPath = hoveredPath ?? focusedPath;
  const openPoint = openPath ? positions.get(openPath) : undefined;
  const openWidth = openPath ? nodeWidths.get(openPath) : undefined;
  // 中心文档的「打开」动作固定在左下角；节点上的悬浮按钮只服务非中心节点，
  // 否则强调胶囊旁边会永久多一个方块按键，破坏草图的安静构图。
  const showOpenButton =
    openPoint !== undefined &&
    openPath !== null &&
    openWidth !== undefined &&
    openPath !== view.centerPath;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        className="z-10 m-2 flex shrink-0 items-center gap-0.5 self-end rounded-lg border border-[var(--theme-border)] bg-[var(--theme-surface)] p-0.5"
        role="group"
        aria-label={t("graph.zoomAria")}
      >
        {ZOOM_STEPS.map((step) => {
          // 读屏的按下态与视觉高亮必须共用同一个判断，否则 1.004× 会出现「按下却不亮」。
          const isActive = Math.abs(zoom - step) < 0.01;
          return (
            <button
              key={step}
              type="button"
              aria-pressed={isActive}
              className={cx(
                "grid h-6 min-w-7 place-items-center rounded-md border-0 bg-transparent px-1 text-[11px] leading-4 transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none",
                isActive
                  ? "bg-[var(--theme-primary-soft)] text-[var(--theme-title)]"
                  : "text-[var(--theme-control-subtle)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]",
              )}
              onClick={() => zoomTo(step)}
            >
              {step === 1 ? "1×" : `${Math.round(step * 100)}%`}
            </button>
          );
        })}
      </div>

      <div
        ref={containerRef}
        role="list"
        aria-label={t("graph.listAria")}
        data-graph-zoom={zoom.toFixed(3)}
        className={cx(
          "relative min-h-0 flex-1 touch-none select-none overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          isPanning ? "cursor-grabbing" : "cursor-grab",
        )}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onMouseLeave={() => setHoveredPath(null)}
        onBlur={(event) => {
          // 焦点离开整张图时清掉游标，roving tabindex 回到中心节点。
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          setFocusedPath(null);
        }}
      >
        <div
          className="relative mx-auto overflow-hidden"
          style={{ width: fitted.width, height: fitted.height }}
        >
          <div
            className="relative origin-top-left"
            style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}
          >
            <svg
              role="presentation"
              width={layout.width}
              height={layout.height}
              className="block overflow-visible"
            >
              <defs>
                <marker
                  id={arrowId}
                  viewBox="0 0 8 8"
                  refX={6.5}
                  refY={4}
                  markerWidth={7}
                  markerHeight={7}
                  orient="auto"
                >
                  <path
                    d="M0 0.5 L6.5 4 L0 7.5 z"
                    className="fill-[var(--theme-control-subtle)]"
                    aria-hidden="true"
                  />
                </marker>
              </defs>

              {/* 总览的文件夹圆圈：只做空间标注，不参与 Tab 序列。 */}
              {layout.clusters?.map((cluster) => (
                <g key={cluster.key} aria-hidden="true">
                  {/* 淡色填充让嵌套圆从背景里浮出来；描边单独一层，避免被填充透明度拖淡。 */}
                  <circle
                    cx={cluster.x}
                    cy={cluster.y}
                    r={cluster.radius}
                    fill="var(--theme-chrome)"
                    stroke="none"
                    className={cluster.depth === 0 ? "opacity-60" : "opacity-40"}
                  />
                  <circle
                    cx={cluster.x}
                    cy={cluster.y}
                    r={cluster.radius}
                    fill="none"
                    strokeWidth={cluster.depth === 0 ? 1.25 : 1}
                    strokeDasharray={cluster.depth > 0 ? "4 4" : undefined}
                    className={
                      cluster.depth === 0
                        ? "stroke-[var(--theme-border-strong)]"
                        : "stroke-[var(--theme-control-subtle)]"
                    }
                  />
                  {cluster.label ? (
                    <text
                      x={cluster.x - cluster.radius + 8}
                      y={cluster.y - cluster.radius + 17}
                      className="fill-[var(--theme-control-text)] text-[12px] font-medium leading-4"
                    >
                      {cluster.label}
                    </text>
                  ) : null}
                </g>
              ))}

              <g>
                {view.edges.map((edge) => {
                  const from = positions.get(edge.from);
                  const to = positions.get(edge.to);
                  const fromWidth = nodeWidths.get(edge.from);
                  const toWidth = nodeWidths.get(edge.to);
                  if (!from || !to || fromWidth === undefined || toWidth === undefined) return null;
                  const geometry = createEdgeGeometry(from, fromWidth, to, toWidth);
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
                        strokeWidth={1}
                        markerEnd={`url(#${arrowId})`}
                        className="pointer-events-none stroke-[var(--theme-control-subtle)] opacity-[0.62]"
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
                        className="cursor-pointer outline-none transition-[stroke] duration-150 ease-out hover:stroke-[var(--theme-primary)] focus-visible:stroke-[var(--theme-primary)] motion-reduce:transition-none"
                        onClick={() => onSelectEdge(edge)}
                        onKeyDown={(event) => handleEdgeKeyDown(event, edge)}
                      />
                    </g>
                  );
                })}
              </g>

              <g>
                {view.nodes.map((node) => {
                  const point = positions.get(node.path);
                  const width = nodeWidths.get(node.path);
                  if (!point || width === undefined) return null;
                  return (
                    <GraphNode
                      key={node.path}
                      node={node}
                      x={point.x}
                      y={point.y}
                      width={width}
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
                className="absolute grid place-items-center rounded-md border border-[var(--theme-border)] bg-[var(--theme-surface)] text-[var(--theme-control-subtle)] transition-colors duration-150 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-3.5 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
                style={{
                  left: openPoint.x + openWidth / 2 - OPEN_BUTTON_OFFSET,
                  top: openPoint.y - GRAPH_NODE_HEIGHT / 2 - OPEN_BUTTON_OFFSET,
                  width: OPEN_BUTTON_SIZE,
                  height: OPEN_BUTTON_SIZE,
                  // 锚点落在胶囊右上角，按钮本身以该角为中心向右上露出。
                  transform: "translate(-50%, -50%)",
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
      </div>
    </div>
  );
}
