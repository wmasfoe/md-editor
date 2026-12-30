import { useLayoutEffect } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { WorkspaceTextSearch } from "../search/workspace-search-types";
import type { CommitWorkspaceNavigation } from "../stores/file-tree-store";
import type { ToastAction } from "../stores/toast-store";
import type { DocumentActionsController } from "./useDocumentActionsController";
import { useDesktopWorkspaceSearchNavigation } from "./use-desktop-workspace-search-navigation";
import {
  IDLE_WORKSPACE_NAVIGATION,
  type WorkspaceSearchNavigationHandle,
} from "./workspace-navigation-idle";

interface Props {
  readonly search: WorkspaceTextSearch | null;
  readonly actions: Pick<DocumentActionsController, "decideDiscard" | "replaceDocument">;
  readonly getOpenedSource: () => string | null;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly showToast: (message: string | null, action?: ToastAction) => void;
  readonly commitNavigation?: CommitWorkspaceNavigation | undefined;
  readonly onNavigationChange: (navigation: WorkspaceSearchNavigationHandle) => void;
}

/** Lazy-mounted host for workspace search navigation so cold boot avoids its CodeMirror/viewport graph. */
export function WorkspaceSearchNavigationHost({
  search,
  actions,
  getOpenedSource,
  getRendererPorts,
  showToast,
  commitNavigation,
  onNavigationChange,
}: Props) {
  const navigation = useDesktopWorkspaceSearchNavigation({
    search,
    actions,
    getOpenedSource,
    getRendererPorts,
    showToast,
    commitNavigation,
  });

  useLayoutEffect(() => {
    onNavigationChange(navigation);
  }, [navigation, onNavigationChange]);

  useLayoutEffect(() => () => onNavigationChange(IDLE_WORKSPACE_NAVIGATION), [onNavigationChange]);

  return null;
}
