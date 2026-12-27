import { useCallback, useEffect } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import { listenToFolderChanged, listenToFolderMissing } from "../../desktop/folder-watcher-events";
import { isAuthorizedWorkspaceRootMissing } from "../../desktop/workspace-root-presence";
import { folderWatchLifecycle } from "../stores/folder-watch-lifecycle";
import {
  deferWorkspaceMissing,
  getWorkspaceRefreshRevision,
  useFileTreeStore,
} from "../stores/file-tree-store";
import { desktopPathStyle, workspacePathContains } from "../files/workspace-path";
import { createFolderWatchReactions } from "./folder-watch-reactions";

export interface WorkspaceFolderOperations {
  readonly whenIdle: () => Promise<void>;
}

export function prepareWorkspaceImageRefresh(
  fileService: RuntimeFileService,
  documentPath: string,
) {
  const { folder, workspaceSession } = useFileTreeStore.getState();
  if (!folder || !workspacePathContains(documentPath, folder.rootPath, desktopPathStyle())) return;
  return async () => {
    const latest = useFileTreeStore.getState();
    if (
      latest.workspaceSession === workspaceSession &&
      latest.folder?.rootPath === folder.rootPath
    ) {
      await latest.refreshOpenedFolder(fileService);
    }
  };
}

export function useWorkspaceFolderWatch(
  fileService: RuntimeFileService,
  showToast: (message: string) => void,
  operations?: WorkspaceFolderOperations,
) {
  const { t } = useTranslation();
  const whenIdle = operations?.whenIdle;
  useEffect(() => {
    const reactions = createFolderWatchReactions({
      owns: folderWatchLifecycle.owns,
      refreshRevision: getWorkspaceRefreshRevision,
      refreshFolder: () => useFileTreeStore.getState().refreshOpenedFolder(fileService),
      deferMissing: deferWorkspaceMissing,
      isMissing: (owner) => isAuthorizedWorkspaceRootMissing(owner.rootPath),
      clearFolder: (workspaceSession) => useFileTreeStore.getState().clearFolder(workspaceSession),
      whenIdle,
      stopWatching: folderWatchLifecycle.stop,
      notify: (notice) => {
        showToast(
          t(notice === "folder-missing" ? "toasts.folderMissing" : "toasts.folderRefreshFailed"),
        );
      },
    });
    const disposeChanged = listenToFolderChanged(reactions.onFolderChanged);
    const disposeMissing = listenToFolderMissing(reactions.onFolderMissing);
    return () => {
      reactions.dispose();
      disposeChanged?.();
      disposeMissing?.();
    };
  }, [fileService, showToast, t, whenIdle]);

  return useCallback(
    (documentPath: string) => prepareWorkspaceImageRefresh(fileService, documentPath),
    [fileService],
  );
}
