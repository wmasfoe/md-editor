import type { DocumentSnapshot, DocumentState } from "@md-editor/core";
import {
  createWindowOperationCoordinator,
  normalizeWritePath,
  writePathKey,
} from "./window-operation-coordinator";

type Identity = Pick<DocumentSnapshot, "filePath" | "documentGeneration">;

interface EditAccess {
  readonly path: string;
  controller: AbortController;
  retained: boolean;
  references: number;
}

export interface DocumentWriteTicket {
  readonly path: string;
  readonly signal: AbortSignal;
  release(): void;
}

function contains(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/** Window-local identity and write admission for both open drafts and closed files. */
export function createDocumentEditLock(operations = createWindowOperationCoordinator(() => 0)) {
  const files = new Map<string, EditAccess>();
  const lastChanges = new Map<string, number>();
  const listeners = new Set<() => void>();
  let unnamed = new AbortController();
  let version = 0;
  let pathEpoch = 0;

  function notify() {
    version++;
    for (const listener of listeners) listener();
  }

  function changed(key: string) {
    lastChanges.set(key, ++pathEpoch);
  }

  function access(key: string, path: string): EditAccess {
    const existing = files.get(key);
    if (existing) return existing;
    const created = { controller: new AbortController(), retained: false, references: 0, path };
    files.set(key, created);
    return created;
  }

  function prune(key: string, entry: EditAccess) {
    if (
      !entry.retained &&
      entry.references === 0 &&
      !entry.controller.signal.aborted &&
      files.get(key) === entry
    )
      files.delete(key);
  }

  function fileSignal(path: string): AbortSignal {
    const entry = access(writePathKey(path), path);
    entry.retained = true;
    return entry.controller.signal;
  }

  function documentSignal(snapshot: Identity): AbortSignal {
    return snapshot.filePath === null ? unnamed.signal : fileSignal(snapshot.filePath);
  }

  function transfer(from: string, to: string) {
    const oldKey = writePathKey(from);
    const newKey = writePathKey(to);
    if (oldKey === newKey) return;
    changed(oldKey);
    changed(newKey);
    const entry = files.get(oldKey);
    if (!entry) return;
    const destination = files.get(newKey);
    files.delete(oldKey);
    files.delete(newKey);
    const controller = new AbortController();
    if (entry.controller.signal.aborted || destination?.controller.signal.aborted)
      controller.abort();
    const moved = {
      path: to,
      retained: entry.retained || destination?.retained === true,
      references: 0,
      controller,
    };
    files.set(newKey, moved);
    prune(newKey, moved);
    entry.controller.abort();
    destination?.controller.abort();
  }

  return {
    documentSignal,
    fileSignal,
    /** Read only the window's recorded lock for this file, without retaining an entry. */
    isFileLocked(path: string): boolean {
      return files.get(writePathKey(path))?.controller.signal.aborted === true;
    },
    captureWrite(path: string): DocumentWriteTicket {
      const key = writePathKey(path);
      const entry = access(key, path);
      entry.references++;
      let held = true;
      return {
        path,
        signal: entry.controller.signal,
        release() {
          if (!held) return;
          held = false;
          entry.references--;
          prune(key, entry);
        },
      };
    },
    isCurrentWrite({ path, signal }: Pick<DocumentWriteTicket, "path" | "signal">) {
      return !signal.aborted && files.get(writePathKey(path))?.controller.signal === signal;
    },
    getPathEpoch: () => pathEpoch,
    pathChangedSince(path: string, epoch: number) {
      let key = writePathKey(path);
      while (key) {
        if ((lastChanges.get(key) ?? 0) > epoch) return true;
        const slash = key.lastIndexOf("/");
        if (slash <= 0) return slash === 0 && (lastChanges.get("/") ?? 0) > epoch;
        key = key.slice(0, slash);
      }
      return false;
    },
    getVersion: () => version,
    protectedSavePaths(currentPath: string | null): string[] {
      const currentKey = currentPath === null ? null : writePathKey(currentPath);
      const protectedPaths: string[] = [];
      for (const [key, entry] of files) {
        if (key !== currentKey && entry.controller.signal.aborted) protectedPaths.push(entry.path);
      }
      return protectedPaths;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLocked(snapshot: Identity, locked: boolean): boolean {
      const path = snapshot.filePath;
      if (locked && (path === null ? operations.isSaving() : operations.isWriting(path)))
        return false;
      const key = path === null ? null : writePathKey(path);
      const entry = path !== null && key !== null ? access(key, path) : null;
      const previous = entry?.controller ?? unnamed;
      if (previous.signal.aborted === locked) return true;
      const next = new AbortController();
      if (locked) next.abort();
      if (entry && key !== null) {
        changed(key);
        entry.controller = next;
        prune(key, entry);
      } else {
        unnamed = next;
      }
      previous.abort();
      notify();
      return true;
    },
    followTreeMove(from: string, to: string) {
      const root = writePathKey(from);
      const destination = normalizeWritePath(to);
      const rootSegments = root.replace(/\/$/u, "").split("/").length;
      for (const [key, entry] of Array.from(files)) {
        if (!contains(key, root)) continue;
        const suffix = normalizeWritePath(entry.path).split("/").slice(rootSegments).join("/");
        transfer(entry.path, suffix ? `${destination.replace(/\/$/u, "")}/${suffix}` : destination);
      }
      changed(root);
      changed(writePathKey(to));
      notify();
    },
    removeTreePath(root: string) {
      const rootKey = writePathKey(root);
      changed(rootKey);
      for (const [key, entry] of files) {
        if (!contains(key, rootKey)) continue;
        changed(key);
        files.delete(key);
        entry.controller.abort();
      }
      notify();
    },
    track(document: DocumentState) {
      let previous = document.getSnapshot();
      return document.subscribeTransitions(({ snapshot }) => {
        const before = previous;
        previous = snapshot;
        if (snapshot.documentGeneration !== before.documentGeneration) {
          const oldUnnamed = unnamed;
          unnamed = new AbortController();
          oldUnnamed.abort();
        } else if (before.filePath !== snapshot.filePath && snapshot.filePath !== null) {
          if (before.filePath !== null) transfer(before.filePath, snapshot.filePath);
          else {
            if (unnamed.signal.aborted) {
              const key = writePathKey(snapshot.filePath);
              changed(key);
              access(key, snapshot.filePath).controller.abort();
            }
            unnamed.abort();
            unnamed = new AbortController();
          }
        }
      });
    },
    /** Holds admission through native commit and any native rollback. */
    beginNativeWrite(targets: readonly Pick<DocumentWriteTicket, "path" | "signal">[]) {
      const admitted = targets.every(
        ({ path, signal }) =>
          !signal.aborted && files.get(writePathKey(path))?.controller.signal === signal,
      );
      return admitted ? operations.tryAcquireWrite(targets.map(({ path }) => path)) : null;
    },
  };
}
