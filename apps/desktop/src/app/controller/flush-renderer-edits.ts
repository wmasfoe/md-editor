/**
 * @file flush-renderer-edits.ts
 * @description 持久化 / 导出前把渲染器里尚未提交的编辑 flush 进文档。
 *
 * `flushPendingEdits` 会提交正在编辑的表格单元格；`normalizeHardBreaks` 选项还会回收
 * 本编辑器写入的段末悬空硬换行标记（见 `@md-editor/editor` 的 `hard-break.ts`）。
 * 该规范化是普通、可撤销的编辑，因此**只允许在真正的落盘 / 导出路径上传 true** ——
 * 切模式、普通命令、放弃改动检查都不许改写文档。
 */

import type { EditorRendererPortsAccess } from "@md-editor/app-ui";

export interface FlushRendererEditsOptions {
  readonly normalizeHardBreaks?: boolean;
}

export function flushRendererEdits(
  getRendererPorts: () => EditorRendererPortsAccess,
  options: FlushRendererEditsOptions = {},
): void {
  const access = getRendererPorts();
  if (access.status === "available") {
    access.ports.flushPendingEdits?.(options);
  }
}
