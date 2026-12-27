import { createWindowOperationCoordinator } from "./window-operation-coordinator";

let workspaceSession = 0;

export const getWorkspaceSession = () => workspaceSession;
export const windowOperations = createWindowOperationCoordinator(getWorkspaceSession);
export const tryAcquireNavigationCommit = windowOperations.tryAcquireNavigationCommit;

export function advanceWorkspaceSession(): number {
  return ++workspaceSession;
}

export interface WorkspaceFolderPublication {
  readonly previousSession: number;
  readonly session: number;
  readonly rootPath: string;
}

export interface WorkspaceFolderRefreshProof {
  readonly expectedSession: number;
  readonly onPublished: (publication: WorkspaceFolderPublication) => void;
}
