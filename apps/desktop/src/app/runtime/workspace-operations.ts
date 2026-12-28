import { createWindowOperationCoordinator } from "./window-operation-coordinator";

let readWorkspaceSession: (() => number) | undefined;

/** The main window installs its live reader before mounting React. */
export function bindWorkspaceSessionReader(read: () => number): void {
  if (readWorkspaceSession && readWorkspaceSession !== read)
    throw new Error("The main window workspace session reader is already bound.");
  readWorkspaceSession = read;
}

export function requireWorkspaceSessionReader(): void {
  if (!readWorkspaceSession)
    throw new Error("The main window workspace session reader is missing.");
}

export const getWorkspaceSession = () => readWorkspaceSession?.();
export const windowOperations = createWindowOperationCoordinator(getWorkspaceSession);
export const tryAcquireNavigationCommit = windowOperations.tryAcquireNavigationCommit;

export const applicationWorkspaceOperations = {
  whenIdle: windowOperations.whenIdle,
  commitNavigation(commit: () => boolean, workspaceSession = getWorkspaceSession()) {
    if (workspaceSession === undefined) return false;
    const release = windowOperations.tryAcquireNavigationCommit(workspaceSession);
    if (!release) return false;
    try {
      return commit();
    } finally {
      release();
    }
  },
};

export interface WorkspaceFolderPublication {
  readonly previousSession: number;
  readonly session: number;
  readonly rootPath: string;
}

export interface WorkspaceFolderRefreshProof {
  readonly expectedSession: number;
  readonly stillOwned: () => boolean;
  readonly onPublished: (publication: WorkspaceFolderPublication) => void;
}
