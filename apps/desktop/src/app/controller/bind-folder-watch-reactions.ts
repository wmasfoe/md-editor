import { inspectAuthorizedWorkspaceRoot } from "../../desktop/workspace-root-presence";
import type { RuntimeFileService } from "@md-editor/file-system";
import { unwatchFolder } from "../../desktop/file-adapter";
import { listenToFolderChanged, listenToFolderMissing } from "../../desktop/folder-watcher-events";
import { getWorkspaceSession, windowOperations } from "../runtime/workspace-operations";
import { useFileTreeStore } from "../stores/file-tree-store";
import { createFolderWatchReactions, type FolderWatchPorts } from "./folder-watch-reactions";

export function bindFolderWatchReactions(
  fileService: RuntimeFileService,
  notify: FolderWatchPorts["notify"],
) {
  const reactions = createFolderWatchReactions({
    getScope: () => {
      const folder = useFileTreeStore.getState().folder;
      return folder ? { session: getWorkspaceSession(), rootPath: folder.rootPath } : null;
    },
    async refreshFolder({ rootPath }) {
      // Keep the success signal tied to a completed root scan, not a no-op.
      await useFileTreeStore.getState().refreshOpenedFolder(fileService, rootPath);
    },
    inspectRoot: ({ rootPath }) => inspectAuthorizedWorkspaceRoot(rootPath),
    clearFolder: ({ session }) => useFileTreeStore.getState().clearFolder(session),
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
