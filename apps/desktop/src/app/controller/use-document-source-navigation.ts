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
}

/** 返回 `openDocumentAtSourceLine(filePath, line)`。 */
export function useDocumentSourceNavigation(
  deps: DocumentSourceNavigationDeps,
): (filePath: string, line: number) => Promise<void> {
  const {
    ensureDiscardAllowed,
    fileService,
    replaceDocument,
    refreshFolderForDocumentPath,
    getRendererPorts,
    currentFilePath,
  } = deps;

  return useCallback(
    async (filePath: string, line: number) => {
      if (currentFilePath() !== filePath) {
        if (!(await ensureDiscardAllowed())) return;
        const document = await fileService.openDocumentAtPath(filePath);
        replaceDocument(document);
        await refreshFolderForDocumentPath(document.filePath);
      }
      // 等待打开/刷新期间用户可能已经切到别的文档：只在目标文档确实在前台时滚动，
      // 否则会把另一篇文档滚到同一行。
      if (currentFilePath() !== filePath) return;
      const access = getRendererPorts();
      if (access.status !== "available") return;
      access.ports.scrollToLine(Math.max(1, line));
    },
    [
      currentFilePath,
      ensureDiscardAllowed,
      fileService,
      getRendererPorts,
      refreshFolderForDocumentPath,
      replaceDocument,
    ],
  );
}
