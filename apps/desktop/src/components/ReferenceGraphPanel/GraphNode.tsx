/**
 * @file GraphNode.tsx
 * @description 图谱上的单个文档节点：与设计草图一致的「文件名胶囊」。
 *
 * 视觉契约：
 * - 普通节点是 26 px 高的圆角胶囊，1 px 边框、表面底色、12 px 文件名；
 * - 中心节点用 `--theme-primary-soft` 底色与 `--theme-primary` 边框强调；
 * - 键盘焦点用中性边框 + 悬停底色标记，不改字号或字重；
 * - 孤立文档（没有文档级引用）文字用 `--theme-control-subtle`，形状不变。
 *
 * 宽度按文件名长度估算（中文字符按双宽计），布局与边的内缩都读同一个函数，
 * 因此胶囊永远不会被连线压住，也不需要测量真实文本宽度。
 */

import type { MouseEvent } from "react";
import type { ReferenceGraphViewNode } from "../../lib/reference-graph-view";
import { cx } from "../../lib/cx";

/** 胶囊高度（px）。 */
const NODE_HEIGHT = 26;
/** 单行文字可用宽度的上下限（px）。 */
const NODE_MIN_WIDTH = 48;
const NODE_MAX_WIDTH = 220;
/** 左右内边距合计 + 边框（px）。 */
const NODE_HORIZONTAL_PADDING = 22;
/** 单行最多显示的字符数：超出用省略号，完整名字放在 `title` 里。 */
const MAX_LABEL_CHARACTERS = 22;

export const GRAPH_NODE_BOX = { height: NODE_HEIGHT } as const;

function truncateLabel(name: string): string {
  if (name.length <= MAX_LABEL_CHARACTERS) return name;
  return `${name.slice(0, MAX_LABEL_CHARACTERS - 1)}…`;
}

/** 估算一个文件名的像素宽度：CJK / 全角按 12 px，其余按 6.6 px（12 px 字号）。 */
function measureLabel(label: string): number {
  let width = 0;
  for (const character of label) {
    const code = character.codePointAt(0) ?? 0;
    width += code >= 0x2e80 ? 12 : 6.6;
  }
  return width;
}

/** 胶囊宽度（px）：布局、连线内缩与「打开正文」按钮共用。 */
export function graphNodeWidth(name: string): number {
  return Math.min(
    NODE_MAX_WIDTH,
    Math.max(
      NODE_MIN_WIDTH,
      Math.ceil(measureLabel(truncateLabel(name)) + NODE_HORIZONTAL_PADDING),
    ),
  );
}

export interface GraphNodeProps {
  readonly node: ReferenceGraphViewNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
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

export function GraphNode({
  node,
  x,
  y,
  width,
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
        x={-width / 2}
        y={-NODE_HEIGHT / 2}
        width={width}
        height={NODE_HEIGHT}
        rx={6}
        strokeWidth={1}
        fill={
          node.isCenter
            ? "var(--theme-primary-soft)"
            : isFocused
              ? "var(--theme-control-hover)"
              : "var(--theme-surface)"
        }
        stroke={
          node.isCenter
            ? "var(--theme-primary)"
            : isFocused
              ? "var(--theme-border-strong)"
              : "var(--theme-border)"
        }
        className="transition-colors duration-150 ease-out motion-reduce:transition-none"
      />
      <text
        textAnchor="middle"
        dominantBaseline="middle"
        y={0.5}
        className={cx(
          "text-[12px] leading-4 transition-colors duration-150 ease-out motion-reduce:transition-none",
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
