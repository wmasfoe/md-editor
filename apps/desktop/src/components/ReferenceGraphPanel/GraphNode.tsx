/**
 * @file GraphNode.tsx
 * @description 图谱上的单个节点（SVG 组）：16 px 线性文件图标 + 13 px 文件名。
 *
 * 视觉契约：只有中心节点用边框与底色强调（`--theme-primary` / `--theme-primary-selected`），
 * 键盘焦点用中性边框 + 悬停底色区分，都不改字号或字重。节点把自己定位到布局坐标上，
 * 位移走 150 ms 缓出；`prefers-reduced-motion` 下取消位移（保留状态切换）。
 */

import { DocumentIcon } from "@heroicons/react/24/outline";
import type { MouseEvent } from "react";
import type { ReferenceGraphViewNode } from "../../lib/reference-graph-view";
import { cx } from "../../lib/cx";

/** 节点方框（同时是点击热区）：宽 120、高 52，原点在节点中心。 */
const NODE_BOX_WIDTH = 120;
const NODE_BOX_HEIGHT = 52;
/** 画布需要节点尺寸时读这里（例如把「打开正文」按钮贴到方框右上角）。 */
export const GRAPH_NODE_BOX = { width: NODE_BOX_WIDTH, height: NODE_BOX_HEIGHT } as const;
/** 文件名最多显示的字符数：超出用省略号，完整名字放在 `title` 里。 */
const MAX_LABEL_CHARACTERS = 18;

export interface GraphNodeProps {
  readonly node: ReferenceGraphViewNode;
  readonly x: number;
  readonly y: number;
  /** 可访问名称（含引用/被引用篇数，见面板的 i18n 模板）。 */
  readonly label: string;
  /** roving tabindex：同一时刻只有一个节点在 Tab 序列里。 */
  readonly isTabbable: boolean;
  readonly isFocused: boolean;
  readonly onFocusNode: (path: string) => void;
  /**
   * 悬停：面板据此把「打开正文」按钮贴到该节点上。
   *
   * 这里刻意只在进入节点时上报、不在离开时清除：光标从节点移到按钮上会先触发节点离开，
   * 若此时就收起按钮，鼠标永远点不到它。清除交给整张画布的 `mouseleave`。
   */
  readonly onHoverNode: (path: string) => void;
  /** 右键与悬停一样唤出「打开正文」按钮，避免只有悬停这一条隐蔽路径。 */
  readonly onContextNode: (event: MouseEvent<Element>, path: string) => void;
  readonly onSelect: (path: string) => void;
  readonly onOpen: (path: string) => void;
}

function truncateLabel(name: string): string {
  if (name.length <= MAX_LABEL_CHARACTERS) return name;
  return `${name.slice(0, MAX_LABEL_CHARACTERS - 1)}…`;
}

export function GraphNode({
  node,
  x,
  y,
  label,
  isTabbable,
  isFocused,
  onFocusNode,
  onHoverNode,
  onContextNode,
  onSelect,
  onOpen,
}: GraphNodeProps) {
  const isEmphasized = node.isCenter || isFocused;
  return (
    <g
      role="listitem"
      aria-label={label}
      tabIndex={isTabbable ? 0 : -1}
      data-graph-node={node.path}
      className="cursor-pointer outline-none transition-transform duration-150 ease-out motion-reduce:transition-none"
      style={{ transform: `translate(${x}px, ${y}px)` }}
      onFocus={() => onFocusNode(node.path)}
      onMouseEnter={() => onHoverNode(node.path)}
      onContextMenu={(event) => onContextNode(event, node.path)}
      onClick={() => onSelect(node.path)}
      onDoubleClick={() => onOpen(node.path)}
    >
      <title>{node.path}</title>
      <rect
        x={-NODE_BOX_WIDTH / 2}
        y={-NODE_BOX_HEIGHT / 2 - 4}
        width={NODE_BOX_WIDTH}
        height={NODE_BOX_HEIGHT}
        rx={4}
        strokeWidth={1}
        fill={
          node.isCenter
            ? "var(--theme-primary-selected)"
            : isFocused
              ? "var(--theme-control-hover)"
              : "transparent"
        }
        stroke={
          node.isCenter ? "var(--theme-primary)" : isFocused ? "var(--theme-border-strong)" : "none"
        }
        className="transition-colors duration-150 ease-out motion-reduce:transition-none"
      />
      <DocumentIcon
        aria-hidden="true"
        x={-8}
        y={-24}
        width={16}
        height={16}
        className="fill-none stroke-current stroke-[1.35]"
        style={{
          color: isEmphasized ? "var(--theme-title)" : "var(--theme-control-text)",
        }}
      />
      <text
        textAnchor="middle"
        y={14}
        className={cx(
          "text-[13px] leading-5 transition-colors duration-150 ease-out motion-reduce:transition-none",
          node.isIsolated && !isEmphasized
            ? "fill-[var(--theme-control-subtle)]"
            : "fill-[var(--theme-control-text)]",
          isEmphasized && "fill-[var(--theme-title)]",
        )}
      >
        {truncateLabel(node.name)}
      </text>
    </g>
  );
}
