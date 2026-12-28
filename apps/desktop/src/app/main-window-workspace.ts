import { bindWorkspaceSessionReader } from "./runtime/workspace-operations";
import { useFileTreeStore } from "./stores/file-tree-store";

const readWorkspaceSession = () => useFileTreeStore.getState().workspaceSession;

export function attachMainWindowWorkspaceSession(): void {
  bindWorkspaceSessionReader(readWorkspaceSession);
}
