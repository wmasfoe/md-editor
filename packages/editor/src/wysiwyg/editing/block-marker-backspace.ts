/**
 * @file block-marker-backspace.ts
 * @description 已投影块级 marker（列表 `- ` / `1. ` / 引用 `> `）的 Backspace 兜底。
 *
 * 背景：`@codemirror/lang-markdown` 的 `deleteMarkupBackward` 内部正则只认 ASCII 空格
 * （`( +)`），且对空引用行/容器组合不总能命中。投影后这些 marker 落在 `protectedRanges`
 * 内，一旦官方命令返回 false，默认 Backspace 会被 `wysiwygChangeProtection` 拒绝，
 * 表现为「按了没反应、彻底删不掉」。
 *
 * 口径（属主已拍板 A 方案）：
 * - 空格分隔的 marker 继续优先交官方命令（首项直接删空、多列表第 2 项退为续行缩进，
 *   与 Typora / CM6 习惯一致）；
 * - Tab 分隔（`-\t`、`1.\t`、`>\t`）与官方返回 false 的已投影 marker，在本模块的
 *   受控授权事务里一次性删除 marker 替换范围，保证绝对不卡死。
 */

import { EditorSelection, type EditorState, type Transaction } from "@codemirror/state";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { getBlockProtectedRanges } from "../projections/list-projection.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";

/** 命令目标（与 CM6 `StateCommand` 的 `{ state, dispatch }` 形状一致）。 */
export interface BlockMarkerBackspaceTarget {
  readonly state: EditorState;
  readonly dispatch: (transaction: Transaction) => void;
}

/** 三态结果：已消费 / 必须让路（混合选区）/ 未命中。 */
export type BlockMarkerBackspaceResult = "handled" | "abort" | "pass";

/** 参与兜底的块级 kind：任务 checkbox 由官方命令与 task-toggle 负责，不在此列。 */
const BACKSPACE_MARKER_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
]);

/**
 * 光标紧右侧存在已投影块级 marker 时按 Backspace 的兜底删除。
 *
 * @param target 命令目标
 * @param runOfficial 官方 `deleteMarkupBackward`（调用方已套授权包装）
 */
export function deleteProjectedBlockMarkerBackward(
  target: BlockMarkerBackspaceTarget,
  runOfficial: (target: BlockMarkerBackspaceTarget) => boolean,
): BlockMarkerBackspaceResult {
  const { state, dispatch } = target;
  const markerTargets = state.selection.ranges.map((range) =>
    range.empty ? projectedBlockMarkerEndingAt(state, range.from) : null,
  );
  if (markerTargets.length === 0 || markerTargets.some((item) => item === null)) {
    return markerTargets.some((item) => item !== null) ? "abort" : "pass";
  }
  const targets = markerTargets as readonly SourceRange[];
  const hasTabSeparator = targets.some((item) => state.sliceDoc(item.from, item.to).includes("\t"));
  if (!hasTabSeparator && runOfficial(target)) {
    return "handled";
  }
  // 官方未接管（返回 false）或 Tab 分隔：不能落回默认 Backspace（会被保护层拒绝），
  // 在受控授权事务下一次性删除 marker 替换范围。
  const changes = state.changes(
    targets.map((item) => ({ from: item.from, to: item.to, insert: "" })),
  );
  dispatch(
    state.update({
      changes,
      selection: EditorSelection.create(
        targets.map((item) => EditorSelection.cursor(changes.mapPos(item.from, -1))),
        state.selection.mainIndex,
      ),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "delete",
    }),
  );
  return "handled";
}

/**
 * 找到光标紧右侧已投影的块级 marker 替换范围（取最内层）。
 *
 * 以投影层实际渲染的受保护范围为准，因此视觉、原子范围与退格删除三者共用同一判定。
 */
function projectedBlockMarkerEndingAt(state: EditorState, position: number): SourceRange | null {
  let innermost: SourceRange | null = null;
  for (const record of state.field(markdownRangeIndexField).overlapping(position, position)) {
    if (!BACKSPACE_MARKER_KINDS.has(record.kind)) {
      continue;
    }
    for (const range of getBlockProtectedRanges(record, state)) {
      if (range.to === position && (!innermost || range.from > innermost.from)) {
        innermost = range;
      }
    }
  }
  return innermost;
}
