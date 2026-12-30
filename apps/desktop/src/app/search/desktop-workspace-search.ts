import { readWorkspaceSearchFile } from "../../desktop/file-adapter";
import { expectedVersionFor } from "../controller/document-disk-sync";
import { desktopPathStyle } from "../files/workspace-path";
import { runtime } from "../runtime/editor-runtime";
import {
  getWorkspaceExternalChangeRevision,
  getWorkspaceRefreshRequest,
  getWorkspaceSearchSavePublication,
  useFileTreeStore,
} from "../stores/file-tree-store";
import { createWorkspaceTextSearch } from "./workspace-search";
import { createWorkspaceSearchPorts } from "./workspace-search-scope";
import type { WorkspaceTextSearch } from "./workspace-search-types";

/** Create one service per consumer lifetime and dispose it when the consumer unmounts. */
export function createDesktopWorkspaceSearch(): WorkspaceTextSearch {
  return createWorkspaceTextSearch(
    createWorkspaceSearchPorts({
      getFolder: () => useFileTreeStore.getState().folder,
      getSavePublication: getWorkspaceSearchSavePublication,
      getRefreshRequest: getWorkspaceRefreshRequest,
      getExternalChangeRevision: getWorkspaceExternalChangeRevision,
      getWorkspaceSession: () => useFileTreeStore.getState().workspaceSession,
      subscribeToFolder: useFileTreeStore.subscribe,
      getDocument: runtime.document.getSnapshot,
      subscribeToDocument: runtime.document.subscribeSnapshot,
      expectedVersionFor,
      pathStyle: desktopPathStyle(),
      read: readWorkspaceSearchFile,
    }),
  );
}
