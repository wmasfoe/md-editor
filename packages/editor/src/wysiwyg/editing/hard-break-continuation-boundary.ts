/**
 * @file hard-break-continuation-boundary.ts
 * @description 容器内既有硬换行后的续行行首判定。
 *
 * 为什么独立成模块：`hard-break-commands.ts` 已经承担手打标记识别、受控 `<br>` 写入、
 * Backspace/Delete 保护等多件事，接近单文件体量上限；而这里只回答一个问题——
 * 「光标是否正好落在某个容器硬换行之后的续行内容起点」。
 *
 * 判据全部来自真实 Markdown 范围索引，不猜行首文本：
 * - 无选区、光标前无可见正文、光标后仍有正文（只在行首边界成立）；
 * - 上一物理行以**同一容器链**的完整、有效 `HardBreak` 结束；
 * - 该行确实属于某个容器（续行前缀组件非空），否则是普通段落起始，不在此处理。
 */

import type { EditorState } from "@codemirror/state";
import {
  continuationPrefixComponentsAt,
  hasVisibleDocumentContent,
} from "../../markdown/line-break-container-prefix.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";

/**
 * 光标是否位于容器内既有硬换行后的续行内容起点。
 *
 * 命中时调用方按 Shift+Enter 语义补出可见空行：保留原硬换行与续行缩进，
 * 不吃缩进、不改变当前列表项、不露出标记。
 */
export function isContainerHardBreakBoundary(state: EditorState, head: number): boolean {
  const doc = state.doc;
  const line = doc.lineAt(head);
  if (hasVisibleDocumentContent(state, line.from, head)) {
    return false;
  }
  if (!hasVisibleDocumentContent(state, head, line.to)) {
    return false;
  }
  const components = continuationPrefixComponentsAt(state, head);
  if (components.length === 0) {
    return false;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const targetKey = components.join("");
  return index.touching(line.from, line.from).some((record) => {
    if (
      record.nodeName !== "HardBreak" ||
      record.parserCoverage !== "complete" ||
      record.fullRange.to !== line.from ||
      !isEffectiveHardBreakRecord(state, record)
    ) {
      return false;
    }
    const previousLine = doc.lineAt(record.fullRange.from);
    if (!hasVisibleDocumentContent(state, previousLine.from, record.fullRange.from)) {
      return false;
    }
    return continuationPrefixComponentsAt(state, record.fullRange.from).join("") === targetKey;
  });
}
