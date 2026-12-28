import { inspectAuthorizedWorkspaceRoot } from "../../desktop/workspace-root-presence";
import type { RuntimeFileService } from "@md-editor/file-system";
import { unwatchFolder } from "../../desktop/file-adapter";
import { listenToFolderChanged, listenToFolderMissing } from "../../desktop/folder-watcher-events";
import { windowOperations } from "../runtime/workspace-operations";
import { deferWorkspaceMissing, useFileTreeStore } from "../stores/file-tree-store";
import { createFolderWatchReactions, type FolderWatchPorts } from "./folder-watch-reactions";

export function bindFolderWatchReactions(
  fileService: RuntimeFileService,
  notify: FolderWatchPorts["notify"],
) {
  const reactions = createFolderWatchReactions({
    getScope: () => {
      const { folder, workspaceSession } = useFileTreeStore.getState();
      return folder ? { session: workspaceSession, rootPath: folder.rootPath } : null;
    },
    async refreshFolder({ session }) {
      await useFileTreeStore
        .getState()
        .refreshOpenedFolder(
          fileService,
          () => useFileTreeStore.getState().workspaceSession === session,
        );
    },
    inspectRoot: ({ rootPath }) => inspectAuthorizedWorkspaceRoot(rootPath),
    clearFolder: ({ session }) => {
      if (deferWorkspaceMissing(session, () => reactions.onFolderMissing())) return "stale";
      return useFileTreeStore.getState().clearFolder(session);
    },
    whenWritesSettle: windowOperations.whenIdle,
    stopWatching: () => {
      void unwatchFolder();
    },
    notify,
  });
  const disposeChanged = listenToFolderChanged(() => reactions.onFolderChanged());
  const disposeMissing = listenToFolderMissing(() => reactions.onFolderMissing());
  return () => {
    reactions.dispose();
    disposeChanged?.();
    disposeMissing?.();
  };
}
