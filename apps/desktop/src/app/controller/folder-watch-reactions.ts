export type FolderWatchNotice = "folder-missing" | "folder-refresh-failed";
export type WorkspaceRootPresence = "present" | "missing" | "unknown";

export interface FolderWatchScope {
  readonly session: number;
  readonly rootPath: string;
  /** Native watcher identity supplied by the desktop integration when available. */
  readonly watchId?: number | string;
}

export interface FolderWatchPorts {
  getScope(): FolderWatchScope | null;
  refreshFolder(scope: FolderWatchScope): Promise<void>;
  inspectRoot(scope: FolderWatchScope): Promise<WorkspaceRootPresence>;
  clearFolder(scope: FolderWatchScope): "cleared" | "busy" | "stale";
  whenWritesSettle(): Promise<void>;
  stopWatching(scope: FolderWatchScope): void;
  notify(notice: FolderWatchNotice): void;
}

function sameScope(left: FolderWatchScope | null, right: FolderWatchScope): boolean {
  return (
    !!left &&
    left.session === right.session &&
    left.rootPath === right.rootPath &&
    left.watchId === right.watchId
  );
}

export function createFolderWatchReactions(ports: FolderWatchPorts) {
  let pending: { scope: FolderWatchScope } | null = null;
  let lastRefresh = 0;
  let disposed = false;
  const isCurrent = (scope: FolderWatchScope) => !disposed && sameScope(ports.getScope(), scope);

  async function recheck(ticket: { scope: FolderWatchScope }) {
    const { scope } = ticket;
    const stillPending = () => pending === ticket && isCurrent(scope);
    while (stillPending()) {
      const refresh = lastRefresh;
      await ports.whenWritesSettle();
      if (!stillPending()) return;
      let presence: WorkspaceRootPresence;
      try {
        presence = await ports.inspectRoot(scope);
      } catch {
        presence = "unknown";
      }
      if (!stillPending()) return;
      if (refresh !== lastRefresh) break;
      if (presence !== "missing") break;
      const result = ports.clearFolder(scope);
      if (result === "busy") continue;
      if (result === "cleared") {
        ports.stopWatching(scope);
        ports.notify("folder-missing");
      }
      break;
    }
    if (pending === ticket) pending = null;
  }

  return {
    onFolderChanged(scope = ports.getScope()) {
      if (!scope || !isCurrent(scope)) return;
      const receipt = pending;
      void ports.refreshFolder(scope).then(
        () => {
          if (!isCurrent(scope)) return;
          lastRefresh++;
          if (receipt && pending === receipt && sameScope(receipt.scope, scope)) pending = null;
        },
        () => {
          if (!isCurrent(scope) || (pending && sameScope(pending.scope, scope))) return;
          ports.stopWatching(scope);
          ports.notify("folder-refresh-failed");
        },
      );
    },
    onFolderMissing(scope = ports.getScope()) {
      if (!scope || !isCurrent(scope) || (pending && sameScope(pending.scope, scope))) return;
      const ticket = { scope };
      pending = ticket;
      void recheck(ticket);
    },
    dispose() {
      disposed = true;
      pending = null;
    },
  };
}
