import type { FolderWatchOwner } from "../../desktop/folder-watcher-events";
import type { WorkspaceRootPresence } from "../../desktop/workspace-root-presence";

export type FolderWatchNotice = "folder-missing" | "folder-refresh-failed";

export interface FolderWatchPorts {
  owns(owner: FolderWatchOwner): boolean;
  refreshRevision(): number;
  refreshFolder(owner: FolderWatchOwner, stillOwned: () => boolean): Promise<void>;
  deferMissing(workspaceSession: number, recheck: () => void): boolean;
  inspectRoot(owner: FolderWatchOwner): Promise<WorkspaceRootPresence>;
  clearFolder(workspaceSession: number, canClear: () => boolean): "cleared" | "busy" | "stale";
  readonly whenIdle?: (() => Promise<void>) | undefined;
  rearm(owner: FolderWatchOwner): void;
  stopWatching(owner: FolderWatchOwner): void;
  notify(notice: FolderWatchNotice): void;
}

interface RootCheck {
  readonly owner: FolderWatchOwner;
  readonly revision: number;
  failedRefresh: boolean;
  sawMissing: boolean;
}

function matches(
  previous: RootCheck | undefined,
  owner: FolderWatchOwner,
  revision: number,
): boolean {
  return previous?.owner.watchId === owner.watchId && previous.revision === revision;
}

export function createFolderWatchReactions(ports: FolderWatchPorts) {
  let disposed = false;
  let pending: RootCheck | undefined;
  let lastFailure: RootCheck | undefined;
  const owns = (owner: FolderWatchOwner) => !disposed && ports.owns(owner);

  function probe(check: RootCheck): void {
    const { owner, revision } = check;
    const valid = () => {
      if (pending !== check || !owns(owner)) return false;
      if (revision === ports.refreshRevision()) return true;
      // A rebuilt directory may have a new filesystem identity after a successful refresh.
      if (check.sawMissing) ports.rearm(owner);
      return false;
    };
    let deferred = false;
    const canClear = () => {
      if (!valid()) return false;
      deferred = ports.deferMissing(owner.workspaceSession, () => probe(check));
      return !deferred;
    };
    if (!canClear()) return;
    void (async () => {
      try {
        while (valid()) {
          const status = await ports.inspectRoot(owner).catch(() => "unknown");
          if (!valid()) return;
          if (status !== "missing") {
            if (status === "present" && check.sawMissing) ports.rearm(owner);
            if (check.failedRefresh && owns(owner) && !matches(lastFailure, owner, revision)) {
              lastFailure = check;
              ports.notify("folder-refresh-failed");
            }
            return;
          }
          check.sawMissing = true;
          check.failedRefresh = false;
          if (!canClear()) return;
          const result = ports.clearFolder(owner.workspaceSession, canClear);
          if (result === "cleared") {
            if (!disposed) ports.notify("folder-missing");
            ports.stopWatching(owner);
          }
          if (result !== "busy" || !ports.whenIdle) return;
          await ports.whenIdle();
        }
      } catch {
        if (valid()) ports.notify("folder-refresh-failed");
      } finally {
        if (!deferred && pending === check) pending = undefined;
      }
    })();
  }

  function checkRoot(owner: FolderWatchOwner, revision: number, failedRefresh: boolean) {
    if (!owns(owner) || revision !== ports.refreshRevision()) return;
    if (pending && matches(pending, owner, revision)) {
      pending.failedRefresh ||= failedRefresh;
      pending.sawMissing ||= !failedRefresh;
      return;
    }
    const check = { owner, revision, failedRefresh, sawMissing: !failedRefresh };
    pending = check;
    probe(check);
  }

  return {
    refresh(owner: FolderWatchOwner) {
      if (!owns(owner)) return;
      const revision = ports.refreshRevision();
      void ports
        .refreshFolder(owner, () => owns(owner))
        .catch(() => checkRoot(owner, revision, true));
    },
    onFolderMissing(owner: FolderWatchOwner) {
      checkRoot(owner, ports.refreshRevision(), false);
    },
    dispose() {
      disposed = true;
      pending = undefined;
    },
  };
}
