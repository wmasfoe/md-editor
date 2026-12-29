import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import { listenToFolderChanged, listenToFolderMissing } from "../../desktop/folder-watcher-events";
import { inspectAuthorizedWorkspaceRoot } from "../../desktop/workspace-root-presence";
import { folderWatchLifecycle } from "../stores/folder-watch-lifecycle";
import {
  deferWorkspaceMissing,
  getWorkspaceRefreshRevision,
  noteWorkspaceExternalChange,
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
  const latest = useRef({ operations, showToast, t });
  latest.current = { operations, showToast, t };
  useEffect(() => {
    const reactions = createFolderWatchReactions({
      owns: folderWatchLifecycle.owns,
      refreshRevision: getWorkspaceRefreshRevision,
      refreshFolder: (owner, stillOwned) =>
        useFileTreeStore
          .getState()
          .refreshOpenedFolder(fileService, stillOwned, () =>
            folderWatchLifecycle.completeRecovery(owner),
          ),
      deferMissing: deferWorkspaceMissing,
      inspectRoot: (owner) => inspectAuthorizedWorkspaceRoot(owner.rootPath),
      clearFolder: (workspaceSession, canClear) => {
        const guard = latest.current.operations?.commitNavigation;
        if (!guard) {
          return canClear() ? useFileTreeStore.getState().clearFolder(workspaceSession) : "stale";
        }
        let outcome:
          ReturnType<ReturnType<typeof useFileTreeStore.getState>["clearFolder"]> | undefined;
        guard(() => {
          // The navigation guard is already held by `guard`, so clear without re-entering it.
          outcome = canClear()
            ? useFileTreeStore.getState().clearFolder(workspaceSession, (commit) => commit())
            : "stale";
          return outcome === "cleared";
        });
        return outcome ?? (canClear() ? "busy" : "stale");
      },
      get whenIdle() {
        return latest.current.operations?.whenIdle;
      },
      rearm: folderWatchLifecycle.rearm,
      stopWatching: folderWatchLifecycle.stop,
      notify: (notice) => {
        latest.current.showToast(
          latest.current.t(
            notice === "folder-missing" ? "toasts.folderMissing" : "toasts.folderRefreshFailed",
          ),
        );
      },
    });
    const disposeChanged = listenToFolderChanged((owner) => {
      if (folderWatchLifecycle.owns(owner)) noteWorkspaceExternalChange();
      reactions.refresh(owner);
    });
    const disposeMissing = listenToFolderMissing((owner) => {
      if (folderWatchLifecycle.owns(owner)) noteWorkspaceExternalChange();
      reactions.onFolderMissing(owner);
    });
    const disposeRecovery = folderWatchLifecycle.subscribeToRecovery(reactions.refresh);
    const pending = folderWatchLifecycle.pendingRecovery();
    if (pending) reactions.refresh(pending);
    return () => {
      reactions.dispose();
      disposeRecovery();
      disposeChanged?.();
      disposeMissing?.();
    };
  }, [fileService]);

  return useCallback(
    (documentPath: string) => prepareWorkspaceImageRefresh(fileService, documentPath),
    [fileService],
  );
}
