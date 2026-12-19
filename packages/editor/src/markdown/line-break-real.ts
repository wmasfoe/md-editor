/**
 * @file line-break-real.ts
 * @description 编辑器状态层的真实硬换行共同判定入口。
 *
 * 投影、复制、删除与保护过滤器统一调用，保证“容器已结束 + 行外独立换行标签”处
 * 的标记被视为字面内容，而不是硬换行标记。
 */

import type { EditorState } from "@codemirror/state";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { continuationPrefixComponentsAt } from "./line-break-container-prefix.ts";
import { isContainerEndedStandaloneBreakTag } from "./line-break-real-pure.ts";

/** HardBreak 记录在当前文档中是否仍构成真实硬换行（而非容器结束后的字面标记）。 */
export function isEffectiveHardBreakRecord(
  state: EditorState,
  record: MarkdownRangeRecord,
): boolean {
  if (record.nodeName !== "HardBreak" || record.parserCoverage !== "complete") {
    return false;
  }
  const raw = state.sliceDoc(record.fullRange.from, record.fullRange.to);
  if (raw.length === 0) {
    return false;
  }
  const components = continuationPrefixComponentsAt(state, record.fullRange.from);
  if (components.length === 0) {
    return true;
  }
  const nextLineStart = Math.min(record.fullRange.to, state.doc.length);
  const nextLine = state.doc.lineAt(nextLineStart);
  if (nextLine.from !== record.fullRange.to) {
    return true;
  }
  return !isContainerEndedStandaloneBreakTag(nextLine.text, components);
}
