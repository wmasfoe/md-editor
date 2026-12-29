import {
  setWorkspaceStyleScope,
  unwatchFolder,
  watchFolder,
  type FolderWatchOwner,
} from "../../desktop/folder-watcher-events";
import { useFileActionStore } from "./file-action-store";

export type AuthorizedWorkspaceScope = Readonly<{
  rootPath: string;
  workspaceSession: number;
}>;

interface WatchPorts {
  readonly install: typeof watchFolder;
  readonly stop: typeof unwatchFolder;
  readonly setScope: typeof setWorkspaceStyleScope;
  readonly reportError: (error: unknown) => void;
}

function matches(left: FolderWatchOwner | null, right: FolderWatchOwner): boolean {
  return (
    left?.watchId === right.watchId &&
    left.rootPath === right.rootPath &&
    left.workspaceSession === right.workspaceSession
  );
}

function matchesScope(
  left: AuthorizedWorkspaceScope | null,
  right: AuthorizedWorkspaceScope,
): boolean {
  return left?.rootPath === right.rootPath && left.workspaceSession === right.workspaceSession;
}

export function createFolderWatchLifecycle(ports: WatchPorts) {
  let requested: FolderWatchOwner | null = null;
  let installed: FolderWatchOwner | null = null;
  let pending: FolderWatchOwner | null = null;
  let authorized: AuthorizedWorkspaceScope | null = null;
  let workspaceSession = 0;
  let workspaceRoot: string | null = null;
  let commands = Promise.resolve();
  let coalescedRetry = false;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshAfterInstall = false;
  const recovered = new Set<(owner: FolderWatchOwner) => void>();
  const scopeAuthorized = new Set<(scope: AuthorizedWorkspaceScope) => void>();

  function enqueue(command: () => Promise<void>): void {
    commands = commands.then(command);
  }

  function owns(owner: FolderWatchOwner): boolean {
    return installed === requested && matches(requested, owner);
  }

  function scheduleRetry(retry: () => void): void {
    if (retryTimer !== undefined || retries >= 2) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      retry();
    }, ++retries * 350);
  }

  function install(rootPath: string, session: number): void {
    const token = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const owner = { rootPath, workspaceSession: session, watchId: token };
    requested = owner;
    pending = owner;
    coalescedRetry = false;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    enqueue(async () => {
      if (requested !== owner) return;
      let scopeReady = false;
      try {
        await ports.setScope(rootPath, session);
        if (requested !== owner) return;
        scopeReady = true;
        const nextScope: AuthorizedWorkspaceScope = { rootPath, workspaceSession: session };
        const shouldNotifyScope = !matchesScope(authorized, nextScope) || refreshAfterInstall;
        authorized = nextScope;
        if (shouldNotifyScope) {
          for (const listener of scopeAuthorized) listener(nextScope);
        }
        await ports.install(owner);
        // Even if the request became obsolete while in flight, native state was replaced.
        installed = owner;
        if (requested === owner) retries = 0;
      } catch (error) {
        if (requested === owner) {
          if (!scopeReady) authorized = null;
          refreshAfterInstall = true;
          ports.reportError(error);
          if (requested !== owner) return;
          if (coalescedRetry) install(rootPath, session);
          else scheduleRetry(() => install(rootPath, session));
        }
      } finally {
        if (pending === owner) pending = null;
      }
    });
    // Recovery observers read the tree independently of the serialized install queue.
    void commands.then(() => {
      if (installed === owner && requested === owner && refreshAfterInstall) {
        for (const listener of recovered) listener(owner);
      }
    });
  }

  function stopCurrent(owner: FolderWatchOwner): void {
    if (owns(owner)) requested = null;
    enqueue(async () => {
      if (!matches(installed, owner)) return;
      try {
        await ports.stop(owner);
        installed = null;
      } catch (error) {
        if (workspaceSession === owner.workspaceSession && !requested) ports.reportError(error);
      }
    });
  }

  function revokeScope(session: number): void {
    enqueue(async () => {
      if (workspaceSession !== session) return;
      try {
        await ports.setScope(null, session);
      } catch (error) {
        if (workspaceSession === session) {
          ports.reportError(error);
          if (workspaceSession === session) scheduleRetry(() => revokeScope(session));
        }
      }
      if (workspaceSession === session && installed) stopCurrent(installed);
    });
  }

  return {
    owns,
    setWorkspace(rootPath: string | null, session: number) {
      workspaceSession = session;
      workspaceRoot = rootPath;
      requested = null;
      pending = null;
      authorized = null;
      refreshAfterInstall = false;
      retries = 0;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      if (rootPath) install(rootPath, session);
      else revokeScope(session);
    },
    retry(rootPath: string, session: number) {
      if (
        session !== workspaceSession ||
        rootPath !== workspaceRoot ||
        (requested && owns(requested))
      )
        return;
      if (pending) coalescedRetry = true;
      else install(rootPath, session);
    },
    rearm(owner: FolderWatchOwner) {
      if (owns(owner)) {
        refreshAfterInstall = true;
        install(owner.rootPath, owner.workspaceSession);
      }
    },
    subscribeToRecovery(listener: (owner: FolderWatchOwner) => void) {
      recovered.add(listener);
      return () => {
        recovered.delete(listener);
      };
    },
    subscribeToScopeAuthorized(listener: (scope: AuthorizedWorkspaceScope) => void) {
      scopeAuthorized.add(listener);
      return () => {
        scopeAuthorized.delete(listener);
      };
    },
    authorizedScope() {
      return authorized &&
        authorized.rootPath === workspaceRoot &&
        authorized.workspaceSession === workspaceSession
        ? authorized
        : null;
    },
    pendingRecovery() {
      return refreshAfterInstall && requested === installed ? requested : null;
    },
    completeRecovery(owner: FolderWatchOwner) {
      if (owns(owner)) refreshAfterInstall = false;
    },
    stop: stopCurrent,
  };
}

export const folderWatchLifecycle = createFolderWatchLifecycle({
  install: watchFolder,
  stop: unwatchFolder,
  setScope: setWorkspaceStyleScope,
  reportError: (error) => useFileActionStore.getState().showFileActionError(error),
});
