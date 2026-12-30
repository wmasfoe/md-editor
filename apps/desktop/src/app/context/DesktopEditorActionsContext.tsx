import { createContext, use } from "react";
import type { CommandContext } from "@md-editor/core";
import type { PendingBlockInsertion } from "../stores/document-ui-store";
import type { WorkspaceTextSearch } from "../search/workspace-search-types";
import type { DocumentActionsController } from "../controller/useDocumentActionsController";
import type { useWorkspaceSearchNavigation } from "../controller/use-workspace-search-navigation";
import type { WorkspaceSearchBundle } from "../controller/use-workspace-search-window";
import type { ReferenceLocation } from "../references/reference-index";
import type { SaveForImageInsertion } from "../controller/image-first-save";

export interface DesktopEditorActions {
  readonly workspaceSearch: WorkspaceTextSearch | null;
  readonly workspaceSearchBundle?: WorkspaceSearchBundle | undefined;
  readonly retryWorkspaceSearch?: (() => void) | undefined;
  readonly workspaceNavigation: ReturnType<typeof useWorkspaceSearchNavigation>;
  readonly getOpenedSource: () => string | null;
  readonly decideDiscard: DocumentActionsController["decideDiscard"];
  readonly replaceDocument: DocumentActionsController["replaceDocument"];
  readonly dispatchCommand: (id: string) => Promise<void>;
  readonly saveForImageInsertion: SaveForImageInsertion;
  /**
   * 当前分发上下文（document + 本次渲染的 command actions）。命令面板用它读取
   * `listAvailable` 的真实 `when`/handler 可用性，而不是空 actions 快照。
   */
  readonly getCommandContext: () => CommandContext;
  readonly openDocumentFromTree: (filePath: string) => Promise<void>;
  /**
   * 打开文档并滚动到指定行（引用位置列表用）。
   *
   * 与 `openDocumentFromTree` 分开：它只负责「打开」，这里额外把视图定位到具体引用处，
   * 否则同一文档多处引用同一目标时用户无法区分。
   */
  readonly openDocumentAtSourceLine: (location: ReferenceLocation) => Promise<void>;
  readonly openRecentFile: (path: string) => Promise<void>;
  readonly openWysiwygLink: (href: string) => Promise<void>;
  readonly runEditorUpdateAction: () => Promise<void>;
  readonly insertBlock: (request: PendingBlockInsertion, markdown: string) => boolean;
  /**
   * 应用待确认的中文排版计划（对话框「应用」按钮）。
   *
   * 过期预览（文档版本 / 选区 / 原文任一不符）只提示、不改文档。
   */
  readonly applyCjkTypography: () => void;
  readonly prepareWorkspaceImageRefresh: (
    documentPath: string,
  ) => (() => Promise<void>) | undefined;
  readonly openAbout: () => Promise<void>;
  /**
   * 处理外部变更差异审阅窗口的三种选择。
   *
   * `load-disk` 载入磁盘版本；`keep-draft` 保留草稿且不写盘；`save-as` 把草稿另存到新路径。
   */
  readonly resolveExternalConflict: (
    choice: "load-disk" | "keep-draft" | "save-as",
  ) => Promise<void>;
}

export const DesktopEditorActionsContext = createContext<DesktopEditorActions | null>(null);

export function useDesktopEditorActions(): DesktopEditorActions {
  const ctx = use(DesktopEditorActionsContext);
  if (!ctx)
    throw new Error(
      "useDesktopEditorActions must be used inside DesktopEditorActionsContext.Provider",
    );
  return ctx;
}

/**
 * 可选版本：不在 Provider 内时返回 null 而不是抛错。
 *
 * 独立设置窗口没有编辑器动作（打开文档属于主窗口语义），
 * 需要动作的 UI 应据此隐藏或走跨窗口通道，而不是让整个窗口崩溃。
 */
export function useOptionalDesktopEditorActions(): DesktopEditorActions | null {
  return use(DesktopEditorActionsContext);
}
