import { readWorkspaceSearchFile } from "../../desktop/file-adapter";
import { runtime } from "../runtime/editor-runtime";
import { useFileTreeStore } from "../stores/file-tree-store";
import { createWorkspaceTextSearch } from "./workspace-search";
import { createWorkspaceSearchPorts } from "./workspace-search-scope";
import type { WorkspaceTextSearch } from "./workspace-search-types";

/** Create one service per consumer lifetime and dispose it when the consumer unmounts. */
export function createDesktopWorkspaceSearch(): WorkspaceTextSearch {
  return createWorkspaceTextSearch(
    createWorkspaceSearchPorts({
      getFolder: () => useFileTreeStore.getState().folder,
      subscribeToFolder: useFileTreeStore.subscribe,
      getDocument: runtime.document.getSnapshot,
      read: readWorkspaceSearchFile,
    }),
  );
}
