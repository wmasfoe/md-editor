import { normalizePath } from "@md-editor/file-system";

type Release = () => void;

function windowsPath(path: string): boolean {
  return /^(?:[a-z]:|\\\\|\/\/)/i.test(path);
}

export function normalizeWritePath(path: string): string {
  if (windowsPath(path)) return normalizePath(path);
  // POSIX filenames may contain a literal backslash. Escape it before applying
  // the shared lexical normalizer, which otherwise treats it as a separator.
  if (!path.includes("\\")) return normalizePath(path);
  return normalizePath(path.replace(/%/gu, "%25").replace(/\\/gu, "%5C")).replace(
    /%25|%5C/gu,
    (escape) => (escape === "%25" ? "%" : "\\"),
  );
}

export function writePathKey(path: string): string {
  const spelling = normalizeWritePath(path);
  return windowsPath(path) ? spelling.toLowerCase() : spelling;
}

/** Window boundary shared by synchronous identity commits and native writes. */
export function createWindowOperationCoordinator(readWorkspaceSession: () => number | undefined) {
  const writeOwners = new Set<string>();
  const idleWaiters = new Set<() => void>();
  let exclusive = false;
  let frozen = false;
  let settling = false;
  let nextSaveBatch = 0;
  let saves: { id: number; generation: number; pending: number } | null = null;

  function busy() {
    return frozen || exclusive || settling || saves !== null || writeOwners.size > 0;
  }

  function publishIdle() {
    if (busy()) return;
    for (const waiter of idleWaiters) waiter();
    idleWaiters.clear();
  }

  function tryAcquireExclusive(): Release | null {
    if (busy()) return null;
    exclusive = true;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      exclusive = false;
      publishIdle();
    };
  }

  return {
    busy,
    whenIdle(): Promise<void> {
      return busy() ? new Promise((resolve) => idleWaiters.add(resolve)) : Promise.resolve();
    },
    tryAcquireExclusive,
    isFrozen: () => frozen,
    tryFreeze(): Release | null {
      if (busy()) return null;
      frozen = true;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        frozen = false;
        publishIdle();
      };
    },
    isSaving: () => saves !== null,
    tryAcquireSave(generation: number, forExit = false) {
      if (frozen !== forExit) return null;
      if (saves ? saves.generation !== generation : exclusive || settling || writeOwners.size > 0)
        return null;
      const batch = (saves ??= { id: ++nextSaveBatch, generation, pending: 0 });
      batch.pending++;
      let held = true;
      return {
        batchId: batch.id,
        release() {
          if (!held) return;
          held = false;
          if (--batch.pending === 0) {
            saves = null;
            publishIdle();
          }
        },
      };
    },
    tryAcquireNavigationCommit(expectedWorkspaceSession: number): Release | null {
      if (readWorkspaceSession() !== expectedWorkspaceSession) return null;
      return tryAcquireExclusive();
    },
    tryAcquireSettlement(): Release | null {
      if (frozen || exclusive || settling || saves) return null;
      settling = true;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        settling = false;
        publishIdle();
      };
    },
    isWriting(path: string): boolean {
      return exclusive || saves !== null || writeOwners.has(writePathKey(path));
    },
    tryAcquireWrite(paths: readonly string[]): Release | null {
      const keys = new Set(paths.map(writePathKey));
      if (frozen || exclusive || saves || [...keys].some((key) => writeOwners.has(key)))
        return null;
      for (const key of keys) writeOwners.add(key);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        for (const key of keys) writeOwners.delete(key);
        publishIdle();
      };
    },
  };
}
