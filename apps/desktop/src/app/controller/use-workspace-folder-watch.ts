import { useCallback, useEffect } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import {
  listenToFolderChanged,
  listenToFolderMissing,
  type FolderWatchOwner,
} from "../../desktop/folder-watcher-events";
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
  /** True only when the authorized root is confirmed missing by the window's root-state probe. */
  readonly isRootMissing: (owner: FolderWatchOwner) => Promise<boolean>;
}

const unverifiedRoot = async () => false;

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
  const { isRootMissing = unverifiedRoot, whenIdle } = operations ?? {};
  useEffect(() => {
    const reactions = createFolderWatchReactions({
      owns: folderWatchLifecycle.owns,
      refreshRevision: getWorkspaceRefreshRevision,
      refreshFolder: () => useFileTreeStore.getState().refreshOpenedFolder(fileService),
      deferMissing: deferWorkspaceMissing,
      isMissing: isRootMissing,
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
  }, [fileService, showToast, t, isRootMissing, whenIdle]);

  return useCallback(
    (documentPath: string) => prepareWorkspaceImageRefresh(fileService, documentPath),
    [fileService],
  );
}
