/**
 * @file reference-graph-node-size.ts
 * @description 图谱节点（文件名胶囊）的尺寸估算：布局、连线内缩与「打开正文」按钮共用。
 *
 * 单独成文件而不是放在组件里：布局是纯函数，不能反向依赖 React 组件；三处必须用同一条
 * 规则，否则连线会压住长文件名、悬浮按钮会贴错位置。
 */

/** 胶囊高度（px）。 */
export const GRAPH_NODE_HEIGHT = 26;
/** 单行文字可用宽度的上下限（px）。 */
const NODE_MIN_WIDTH = 48;
const NODE_MAX_WIDTH = 220;
/** 左右内边距合计 + 边框（px）。 */
const NODE_HORIZONTAL_PADDING = 22;
/** 单行最多显示的字符数：超出用省略号，完整名字放在 `title` 里。 */
const MAX_LABEL_CHARACTERS = 22;

/** 图上显示的文件名（超长截断）。 */
export function graphNodeLabel(name: string): string {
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

/** 胶囊宽度（px）。 */
export function graphNodeWidth(name: string): number {
  return Math.min(
    NODE_MAX_WIDTH,
    Math.max(
      NODE_MIN_WIDTH,
      Math.ceil(measureLabel(graphNodeLabel(name)) + NODE_HORIZONTAL_PADDING),
    ),
  );
}
