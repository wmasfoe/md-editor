/**
 * @file hard-break-context.ts
 * @description 正文硬换行（Shift+Enter / 回写 / 删除 / 粘贴）的上下文可编辑判定。
 *
 * 统一收敛在编辑层一处，避免命令、剪贴板与删除范围各维护一份 kind 清单：
 * - 块级保护：表格、围栏/缩进代码、frontmatter、HTML 块、MDX 与所有非容器
 *   `structured-block`（数学块、Mermaid、directive 等）；
 * - 行内保护：行内代码、行内公式、行内 HTML 标签，以及链接的 URL / 标题 / 引用标签段；
 *   折叠光标用**严格内部**判定，停在标记外侧（`` `code`| ``、`` a|`code` ``）时放行；
 * - 非折叠选区只要与受保护范围相交就拒绝。
 */

import type { EditorState } from "@codemirror/state";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";

/** 容器块自身允许硬换行（续行前缀由容器逻辑处理）。 */
const CONTAINER_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
]);

/** 始终禁止普通正文硬换行的块级 kind。 */
const BLOCK_PROTECTED_KINDS: ReadonlySet<string> = new Set([
  "table",
  "deferred-code",
  "frontmatter",
  "html",
  "mdx-jsx",
]);

/** 链接类记录：可见文字允许硬换行，但 URL / 标题 / 引用标签段不可插入。 */
const LINK_LIKE_KINDS: ReadonlySet<string> = new Set([
  "link",
  "image",
  "reference-link",
  "reference-image",
]);

/** 链接中非显示文本的段角色。 */
const LINK_SYNTAX_SEGMENT_ROLES: ReadonlySet<string> = new Set(["destination", "title", "label"]);

function isBlockProtected(record: MarkdownRangeRecord): boolean {
  if (BLOCK_PROTECTED_KINDS.has(record.kind)) {
    return true;
  }
  return record.interactionPolicy === "structured-block" && !CONTAINER_KINDS.has(record.kind);
}

function isStrictlyInlineProtected(record: MarkdownRangeRecord): boolean {
  if (record.kind === "inline-code") {
    return true;
  }
  if (record.kind === "inline-math" || record.nodeName === "InlineMath") {
    return true;
  }
  // 行内 HTML 标签（`<span class="a|b">`）：只保护标签本身，不保护块级 HTML。
  return record.nodeName === "HTMLTag";
}

/** 折叠光标：受保护范围必须严格包含光标；边界外侧（闭合标记之后/之前）放行。 */
function hitsInlineRange(
  range: { readonly from: number; readonly to: number },
  from: number,
  to: number,
): boolean {
  if (from === to) {
    return from > range.from && from < range.to;
  }
  return from < range.to && to > range.from;
}

/** 块级保护沿用闭区间包裹语义（含边界），保持既有保护行为。 */
function containsClosedPoint(
  range: { readonly from: number; readonly to: number },
  from: number,
  to: number,
): boolean {
  if (from === to) {
    return from >= range.from && from <= range.to;
  }
  return from < range.to && to > range.from;
}

function recordProtectedAt(record: MarkdownRangeRecord, from: number, to: number): boolean {
  if (isBlockProtected(record)) {
    return containsClosedPoint(record.fullRange, from, to);
  }
  if (isStrictlyInlineProtected(record)) {
    return hitsInlineRange(record.fullRange, from, to);
  }
  if (LINK_LIKE_KINDS.has(record.kind)) {
    return record.segments.some(
      (segment) =>
        LINK_SYNTAX_SEGMENT_ROLES.has(segment.role) && hitsInlineRange(segment, from, to),
    );
  }
  return false;
}

/**
 * `[from, to]` 是否允许执行普通正文硬换行操作。
 *
 * 索引缺失时保持原有宽松行为（交回上层保护层处理）。
 */
export function isEditableHardBreakContext(state: EditorState, from: number, to: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return true;
  }
  return !index.overlapping(from, to).some((record) => recordProtectedAt(record, from, to));
}

/**
 * 合并删除范围是否只落在可自由改写的正文：不含块级受保护结构、行内代码与
 * 非容器 structured-block。链接语法（闭合标记/目的地）在校验范围时可被删改，
 * 不按链接 URL 保护处理（该保护只约束光标插入上下文）。
 */
export function isEditableHardBreakDeletionRange(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return true;
  }
  return !index.overlapping(from, to).some((record) => {
    if (isBlockProtected(record)) {
      return true;
    }
    return record.kind === "inline-code" && hitsInlineRange(record.fullRange, from, to);
  });
}
