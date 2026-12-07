/**
 * @file use-document-source-navigation.ts
 * @description 「打开文档并滚动到某一行」的宿主能力（引用位置列表跳转用）。
 *
 * 单独成文件而不是塞进 `useDesktopEditorController`：控制器已经到了结构阈值的边缘，
 * 这类「打开 + 定位」的组合动作属于宿主导航职责，抽出来后两边都能单独测试。
 */

import { useCallback } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { MarkdownDocumentFile, RuntimeFileService } from "@md-editor/file-system";

export interface DocumentSourceNavigationDeps {
  readonly ensureDiscardAllowed: () => Promise<boolean>;
  readonly fileService: RuntimeFileService;
  readonly replaceDocument: (document: MarkdownDocumentFile) => void;
  readonly refreshFolderForDocumentPath: (documentPath: string) => Promise<void>;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly currentFilePath: () => string | null;
  /** 当前前台文档的正文；用来确认「等待期间用户没有换文档或继续编辑」。 */
  readonly currentMarkdown: () => string;
}

/** 源码偏移所在行（1 起），与扫描器同一口径（CR / CRLF / LF）。 */
function lineAtOffset(markdown: string, offset: number): number {
  const limit = Math.max(0, Math.min(offset, markdown.length));
  let line = 1;
  for (let index = 0; index < limit; index += 1) {
    const code = markdown.charCodeAt(index);
    if (code !== 10 && code !== 13) continue;
    if (code === 13 && markdown.charCodeAt(index + 1) === 10 && index + 1 < limit) index += 1;
    line += 1;
  }
  return line;
}

/** 返回 `openDocumentAtSourceLine(filePath, line, offset?)`。 */
export function useDocumentSourceNavigation(
  deps: DocumentSourceNavigationDeps,
): (filePath: string, line: number, offset?: number) => Promise<void> {
  const {
    ensureDiscardAllowed,
    fileService,
    replaceDocument,
    refreshFolderForDocumentPath,
    getRendererPorts,
    currentFilePath,
    currentMarkdown,
  } = deps;

  return useCallback(
    async (filePath: string, line: number, offset?: number) => {
      if (currentFilePath() !== filePath) {
        // 记录「确认丢弃」时的前台文档与正文：等待读取期间用户可能切到别的文档并继续写，
        // 晚到的结果不能把那份新草稿覆盖掉。
        const originPath = currentFilePath();
        const originMarkdown = currentMarkdown();
        if (!(await ensureDiscardAllowed())) return;
        const document = await fileService.openDocumentAtPath(filePath);
        if (currentFilePath() !== originPath || currentMarkdown() !== originMarkdown) return;
        replaceDocument(document);
        await refreshFolderForDocumentPath(document.filePath);
      }
      // 等待打开/刷新期间用户可能已经切到别的文档：只在目标文档确实在前台时滚动，
      // 否则会把另一篇文档滚到同一行。
      if (currentFilePath() !== filePath) return;
      const access = getRendererPorts();
      if (access.status !== "available") return;
      // 索引可能落后于正文（大文档覆盖层是空闲重建的）：有偏移就按**当前**正文重算行号。
      const liveLine = offset === undefined ? line : lineAtOffset(currentMarkdown(), offset);
      access.ports.scrollToLine(Math.max(1, liveLine));
    },
    [
      currentFilePath,
      currentMarkdown,
      ensureDiscardAllowed,
      fileService,
      getRendererPorts,
      refreshFolderForDocumentPath,
      replaceDocument,
    ],
  );
}
