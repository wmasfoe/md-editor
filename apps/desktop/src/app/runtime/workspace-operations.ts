import { createWindowOperationCoordinator } from "./window-operation-coordinator";

let workspaceSession = 0;

export const getWorkspaceSession = () => workspaceSession;
export const windowOperations = createWindowOperationCoordinator(getWorkspaceSession);
export const tryAcquireNavigationCommit = windowOperations.tryAcquireNavigationCommit;

export function advanceWorkspaceSession(): void {
  workspaceSession++;
}
