import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  createMemoryHistoryStorageAdapter,
  type DocumentHistoryIndex,
  type HistoryStorageAdapter,
  type VersionedDocumentHistoryIndex,
} from "@md-editor/file-system";

export interface DraftRevision {
  readonly documentId: string;
  readonly revision: number;
}

export interface RecoveryDraft extends DraftRevision {
  readonly version: 2;
  readonly filePath: string | null;
  readonly baselineVersion: string | null;
  readonly markdown: string;
  readonly cursorOffset: number | null;
  readonly modifiedAt: number;
  readonly legacy: boolean;
  readonly historySnapshot?: boolean;
  readonly source?: "before-history-restore";
}

export interface RecoveryList {
  readonly drafts: readonly RecoveryDraft[];
  readonly preservedUnreadable: number;
}

export interface RecoveryStorage {
  checkpoint(draft: RecoveryDraft, cursorSequence?: number): Promise<boolean>;
  list(): Promise<RecoveryList>;
  retire(draft: DraftRevision, exact: boolean): Promise<boolean>;
  verify(draft: DraftRevision, markdown: string): Promise<boolean>;
  release(documentId: string): Promise<void>;
}

export function createDesktopRecoveryStorage(): RecoveryStorage {
  if (!isTauri()) {
    const active = new Map<
      string,
      { draft: RecoveryDraft; cursorSequence: number; released: boolean }
    >();
    const retired = new Map<string, number>();
    return {
      async checkpoint(draft, cursorSequence = 0) {
        const existing = active.get(draft.documentId);
        if (draft.revision <= (retired.get(draft.documentId) ?? -1)) return false;
        if (existing) {
          if (draft.revision < existing.draft.revision) return false;
          if (existing.draft.source === "before-history-restore" && existing.released) return false;
          if (
            draft.revision === existing.draft.revision &&
            cursorSequence <= existing.cursorSequence
          )
            return true;
        }
        active.set(draft.documentId, { draft, cursorSequence, released: false });
        return true;
      },
      async list() {
        return {
          drafts: [...active.values()]
            .filter(({ draft, released }) => draft.source !== "before-history-restore" || released)
            .map(({ draft }) => draft)
            .toSorted((a, b) => b.modifiedAt - a.modifiedAt),
          preservedUnreadable: 0,
        };
      },
      async retire({ documentId, revision }, exact) {
        const entry = active.get(documentId);
        const current = entry?.draft;
        if (entry?.draft.source === "before-history-restore" && exact !== entry.released)
          return false;
        if (exact && current?.revision !== revision) return false;
        retired.set(documentId, Math.max(retired.get(documentId) ?? -1, revision));
        if (current && current.revision <= revision) active.delete(documentId);
        return true;
      },
      async verify({ documentId, revision }, markdown) {
        const entry = active.get(documentId);
        return (
          entry?.draft.revision === revision && entry.draft.markdown === markdown && !entry.released
        );
      },
      async release(documentId) {
        const entry = active.get(documentId);
        if (entry?.draft.source === "before-history-restore") entry.released = true;
      },
    };
  }
  return {
    checkpoint: (draft, cursorSequence) =>
      invoke("checkpoint_recovery_draft", { draft, cursorSequence }),
    list: () => invoke("list_recovery_drafts"),
    retire: ({ documentId, revision }, exact) =>
      invoke("retire_recovery_draft", { documentId, revision, exact }),
    verify: ({ documentId, revision }, markdown) =>
      invoke("verify_recovery_draft", { documentId, revision, markdown }),
    release: (documentId) => invoke("release_recovery_draft", { documentId }),
  };
}

export class DesktopHistoryIndexUnreadableError extends Error {
  constructor(cause: unknown) {
    super("The document history index could not be read", { cause });
  }
}

async function readHistory<T>(command: string, args: Record<string, string>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    if (typeof error === "string" && error.startsWith("history-index-unreadable:")) {
      throw new DesktopHistoryIndexUnreadableError(error);
    }
    throw error;
  }
}

const loadIndexVersioned = (documentPath: string) =>
  readHistory<VersionedDocumentHistoryIndex>("load_history_index_versioned", { documentPath });
const compareAndSwapIndex = (
  documentPath: string,
  expectedVersion: string,
  nextIndex: DocumentHistoryIndex,
) =>
  invoke<boolean>("compare_and_swap_history_index", { documentPath, expectedVersion, nextIndex });

export function createDesktopHistoryStorageAdapter(): HistoryStorageAdapter {
  if (!isTauri()) return createMemoryHistoryStorageAdapter();

  const saveIndex = async (index: DocumentHistoryIndex) => {
    const { documentPath } = index;
    const { version } = await loadIndexVersioned(documentPath);
    if (!(await compareAndSwapIndex(documentPath, version, index))) {
      throw new Error("History changed during index update");
    }
  };
  const adapter = {
    loadIndexVersioned,
    compareAndSwapIndex,
    async loadIndex(documentPath: string) {
      return (await loadIndexVersioned(documentPath)).index;
    },
    saveIndex,
    loadSnapshot: (documentPath: string, snapshotId: string) =>
      readHistory<string | null>("load_history_snapshot", { documentPath, snapshotId }),
    saveSnapshot: (documentPath: string, snapshotId: string, content: string) =>
      invoke<void>("save_history_snapshot", { documentPath, snapshotId, content }),
    deleteSnapshot: (documentPath: string, snapshotId: string) =>
      invoke<void>("delete_history_snapshot", { documentPath, snapshotId }),
    clearHistory: (documentPath: string) => saveIndex({ documentPath, entries: [] }),
  };
  return adapter;
}
