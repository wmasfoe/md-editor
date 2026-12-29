import { useTranslation } from "@md-editor/i18n";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { WorkspaceTextSearch } from "../search/workspace-search-types";
import type { CommitWorkspaceNavigation } from "../stores/file-tree-store";
import { useFileActionStore } from "../stores/file-action-store";
import { runtime } from "../runtime/editor-runtime";
import { applicationWorkspaceOperations } from "../runtime/workspace-operations";
import type { DocumentActionsController } from "./useDocumentActionsController";
import { useWorkspaceSearchNavigation } from "./use-workspace-search-navigation";
import type { ToastAction } from "../stores/toast-store";

/** Adapt the window's shared synchronous guard and localized feedback to search. */
export function useDesktopWorkspaceSearchNavigation(options: {
  readonly search: WorkspaceTextSearch | null;
  readonly actions: Pick<DocumentActionsController, "decideDiscard" | "replaceDocument">;
  readonly getOpenedSource: () => string | null;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly showToast: (message: string | null, action?: ToastAction) => void;
  readonly commitNavigation?: CommitWorkspaceNavigation | undefined;
}) {
  const { t } = useTranslation();
  const commit = options.commitNavigation ?? applicationWorkspaceOperations.commitNavigation;
  return useWorkspaceSearchNavigation({
    search: options.search,
    getRendererPorts: options.getRendererPorts,
    decideDiscard: options.actions.decideDiscard,
    replaceDocument: options.actions.replaceDocument,
    getOpenedSource: options.getOpenedSource,
    showToast: options.showToast,
    unavailableMessage: t("sidebar.workspaceOriginUnavailable"),
    staleMessage: t("sidebar.workspaceTargetStale"),
    tooLargeMessage: t("sidebar.workspaceTargetTooLarge"),
    commitNavigation: (action) => {
      if (useFileActionStore.getState().pendingAction || runtime.document.isMutationBusy?.())
        return false;
      return commit(action);
    },
  });
}
