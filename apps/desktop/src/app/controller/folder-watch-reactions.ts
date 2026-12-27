import type { FolderWatchOwner } from "../../desktop/folder-watcher-events";

export type FolderWatchNotice = "folder-missing" | "folder-refresh-failed";

export interface FolderWatchPorts {
  owns(owner: FolderWatchOwner): boolean;
  refreshRevision(): number;
  refreshFolder(): Promise<void>;
  deferMissing(workspaceSession: number, recheck: () => void): boolean;
  isMissing(owner: FolderWatchOwner): Promise<boolean>;
  clearFolder(workspaceSession: number): "cleared" | "busy" | "stale";
  readonly whenIdle?: (() => Promise<void>) | undefined;
  stopWatching(owner: FolderWatchOwner): void;
  notify(notice: FolderWatchNotice): void;
}

interface MissingCheck {
  readonly owner: FolderWatchOwner;
  readonly refreshRevision: number;
}

export function createFolderWatchReactions(ports: FolderWatchPorts) {
  let disposed = false;
  let pendingMissing: MissingCheck | null = null;
  const owns = (owner: FolderWatchOwner) => !disposed && ports.owns(owner);
  const pending = (owner: FolderWatchOwner) =>
    pendingMissing?.owner.watchId === owner.watchId &&
    pendingMissing.refreshRevision === ports.refreshRevision();

  function reportRefreshFailure(owner: FolderWatchOwner): void {
    if (!owns(owner) || pending(owner)) return;
    ports.stopWatching(owner);
    ports.notify("folder-refresh-failed");
  }

  function settleMissing(check: MissingCheck, refreshFailed = false): void {
    const { owner, refreshRevision } = check;
    const valid = () =>
      pendingMissing === check && owns(owner) && refreshRevision === ports.refreshRevision();
    if (!valid()) return;
    if (ports.deferMissing(owner.workspaceSession, () => settleMissing(check, refreshFailed)))
      return;
    void (async () => {
      let deferred = false;
      try {
        while (valid()) {
          const missing = await ports.isMissing(owner);
          if (!valid()) return;
          if (!missing) {
            if (refreshFailed) {
              pendingMissing = null;
              reportRefreshFailure(owner);
            }
            return;
          }
          refreshFailed = false;
          deferred = ports.deferMissing(owner.workspaceSession, () => settleMissing(check));
          if (deferred) return;
          const result = ports.clearFolder(owner.workspaceSession);
          if (result === "cleared") {
            ports.stopWatching(owner);
            if (!disposed) ports.notify("folder-missing");
          }
          if (result !== "busy" || !ports.whenIdle) return;
          await ports.whenIdle();
        }
      } catch {
        if (valid()) ports.notify("folder-refresh-failed");
      } finally {
        if (!deferred && pendingMissing === check) pendingMissing = null;
      }
    })();
  }

  return {
    onFolderChanged(owner: FolderWatchOwner) {
      if (!owns(owner)) return;
      const refreshRevision = ports.refreshRevision();
      void ports.refreshFolder().catch(() => {
        if (!owns(owner) || pending(owner) || refreshRevision !== ports.refreshRevision()) return;
        if (
          ports.deferMissing(owner.workspaceSession, () => {
            if (!owns(owner) || pending(owner) || refreshRevision !== ports.refreshRevision())
              return;
            const check = { owner, refreshRevision };
            pendingMissing = check;
            settleMissing(check, true);
          })
        )
          return;
        reportRefreshFailure(owner);
      });
    },
    onFolderMissing(owner: FolderWatchOwner) {
      if (!owns(owner) || pending(owner)) return;
      const check = { owner, refreshRevision: ports.refreshRevision() };
      pendingMissing = check;
      settleMissing(check);
    },
    dispose() {
      disposed = true;
      pendingMissing = null;
    },
  };
}
