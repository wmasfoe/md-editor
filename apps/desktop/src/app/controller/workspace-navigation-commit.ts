export type WorkspaceNavigationCommitResult = "applied" | "busy" | "stale" | "rejected";

/**
 * Commit a prepared navigation without yielding. The integration layer supplies
 * A4's workspace guard; confirmation, saving and reading must already be complete.
 */
export function commitWorkspaceNavigation(deps: {
  readonly expectedWorkspaceSession: number;
  readonly commit?: (action: () => boolean) => boolean;
  readonly tryAcquire?: (session: number) => (() => void) | null;
  readonly isCurrent: () => boolean;
  readonly replace: () => boolean;
}): WorkspaceNavigationCommitResult {
  if (deps.commit) {
    let outcome: WorkspaceNavigationCommitResult = "busy";
    deps.commit(() => {
      if (!deps.isCurrent()) {
        outcome = "stale";
        return false;
      }
      outcome = deps.replace() ? "applied" : "rejected";
      return outcome === "applied";
    });
    return outcome;
  }
  const release = deps.tryAcquire?.(deps.expectedWorkspaceSession);
  if (!release) return "busy";
  try {
    if (!deps.isCurrent()) return "stale";
    return deps.replace() ? "applied" : "rejected";
  } finally {
    release();
  }
}
