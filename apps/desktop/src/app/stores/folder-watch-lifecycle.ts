import {
  setWorkspaceStyleScope,
  unwatchFolder,
  watchFolder,
  type FolderWatchOwner,
} from "../../desktop/folder-watcher-events";
import { useFileActionStore } from "./file-action-store";

interface WatchPorts {
  readonly install: typeof watchFolder;
  readonly stop: typeof unwatchFolder;
  readonly setScope: typeof setWorkspaceStyleScope;
  readonly reportError: (error: unknown) => void;
}

export function createFolderWatchLifecycle(ports: WatchPorts) {
  let requested: FolderWatchOwner | null = null;
  let installed: FolderWatchOwner | null = null;
  let pending: FolderWatchOwner | null = null;
  let workspaceSession = 0;
  let commands = Promise.resolve();

  function enqueue(command: () => Promise<void>): void {
    commands = commands.then(command);
  }

  function owns(owner: FolderWatchOwner): boolean {
    return (
      requested !== null &&
      installed === requested &&
      owner.watchId === requested.watchId &&
      owner.rootPath === requested.rootPath &&
      owner.workspaceSession === requested.workspaceSession
    );
  }

  function install(rootPath: string, session: number): void {
    const token = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const owner = { rootPath, workspaceSession: session, watchId: token };
    requested = owner;
    pending = owner;
    enqueue(async () => {
      if (requested !== owner) return;
      try {
        await ports.install(owner);
        // Even if the request became obsolete while in flight, native state was replaced.
        installed = owner;
      } catch (error) {
        if (requested === owner) ports.reportError(error);
      } finally {
        if (pending === owner) pending = null;
      }
    });
  }

  return {
    owns,
    setWorkspace(rootPath: string | null, session: number) {
      workspaceSession = session;
      requested = null;
      pending = null;
      enqueue(async () => {
        if (workspaceSession !== session) return;
        try {
          await ports.setScope(rootPath, session);
        } catch (error) {
          if (workspaceSession === session) ports.reportError(error);
        }
        if (workspaceSession !== session || rootPath !== null || installed === null) return;
        try {
          await ports.stop(installed);
          installed = null;
        } catch (error) {
          if (workspaceSession === session) ports.reportError(error);
        }
      });
      if (rootPath) install(rootPath, session);
    },
    retry(rootPath: string, session: number) {
      if (session !== workspaceSession || pending || (requested && owns(requested))) return;
      install(rootPath, session);
    },
    stop(owner: FolderWatchOwner) {
      if (owns(owner)) requested = null;
      enqueue(async () => {
        if (
          installed?.watchId !== owner.watchId ||
          installed.rootPath !== owner.rootPath ||
          installed.workspaceSession !== owner.workspaceSession
        )
          return;
        try {
          await ports.stop(owner);
          installed = null;
        } catch (error) {
          if (workspaceSession === owner.workspaceSession && !requested) ports.reportError(error);
        }
      });
    },
  };
}

export const folderWatchLifecycle = createFolderWatchLifecycle({
  install: watchFolder,
  stop: unwatchFolder,
  setScope: setWorkspaceStyleScope,
  reportError: (error) => useFileActionStore.getState().showFileActionError(error),
});
