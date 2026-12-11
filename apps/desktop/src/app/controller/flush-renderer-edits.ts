/**
 * @file flush-renderer-edits.ts
 * @description 持久化 / 导出前把渲染器里尚未提交的编辑 flush 进文档。
 *
 * `flushPendingEdits` 会提交正在编辑的表格单元格，并规范化块末悬空的硬换行反斜杠
 * （见 `@md-editor/editor` 的 `hard-break.ts`）。两者都是普通、可撤销的编辑，
 * 因此落盘 / 导出的字节与源码模式看到的始终一致。
 */

import type { EditorRendererPortsAccess } from "@md-editor/app-ui";

export function flushRendererEdits(getRendererPorts: () => EditorRendererPortsAccess): void {
  const access = getRendererPorts();
  if (access.status === "available") {
    access.ports.flushPendingEdits?.();
  }
}
