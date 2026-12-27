import { useCallback, useEffect } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import { listenToFolderChanged, listenToFolderMissing } from "../../desktop/folder-watcher-events";
import { inspectAuthorizedWorkspaceRoot } from "../../desktop/workspace-root-presence";
import { folderWatchLifecycle } from "../stores/folder-watch-lifecycle";
import {
  deferWorkspaceMissing,
  getWorkspaceRefreshRevision,
  useFileTreeStore,
  type CommitWorkspaceNavigation,
} from "../stores/file-tree-store";
import { desktopPathStyle, workspacePathContains } from "../files/workspace-path";
import { createFolderWatchReactions } from "./folder-watch-reactions";

export interface WorkspaceFolderOperations {
  readonly whenIdle: () => Promise<void>;
  readonly commitNavigation: CommitWorkspaceNavigation;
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
  const guard = operations?.commitNavigation;
  useEffect(() => {
    const reactions = createFolderWatchReactions({
      owns: folderWatchLifecycle.owns,
      refreshRevision: getWorkspaceRefreshRevision,
      refreshFolder: () => useFileTreeStore.getState().refreshOpenedFolder(fileService),
      deferMissing: deferWorkspaceMissing,
      inspectRoot: (owner) => inspectAuthorizedWorkspaceRoot(owner.rootPath),
      clearFolder: (workspaceSession, canClear) => {
        const clear = () =>
          canClear() ? useFileTreeStore.getState().clearFolder(workspaceSession) : "stale";
        if (!guard) return clear();
        let outcome: ReturnType<typeof clear> | undefined;
        guard(() => {
          outcome = clear();
          return outcome === "cleared";
        });
        return outcome ?? (canClear() ? "busy" : "stale");
      },
      whenIdle,
      rearm: folderWatchLifecycle.rearm,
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
  }, [fileService, showToast, t, guard, whenIdle]);

  return useCallback(
    (documentPath: string) => prepareWorkspaceImageRefresh(fileService, documentPath),
    [fileService],
  );
}
