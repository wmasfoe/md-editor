import { isDiscardProtectionRequired, type DocumentSnapshot } from "@md-editor/core";
import {
  createDesktopRecoveryStorage,
  type DraftRevision,
  type RecoveryDraft,
} from "../../desktop/session-adapter";
import { setDraftProtection } from "../../desktop/document-protection";
import { expectedVersionFor } from "./document-disk-sync";

type Checkpoint = {
  readonly draft: RecoveryDraft;
  readonly cursorSequence: number;
  pending?: Promise<boolean>;
};

type HistoryBackup = {
  readonly stateRevision: number;
  readonly draft: RecoveryDraft;
  pending?: Promise<void>;
  releasing?: Promise<void>;
};

type Instance = {
  readonly generation: number;
  readonly id: string;
  readonly candidateId: string;
  checkpoint?: Checkpoint;
  historyBackup?: HistoryBackup;
  readonly pendingWrites: Set<{ revision: number; result: Promise<boolean> }>;
  retirement?: Retirement;
  retiringThrough: number;
};

type Retirement = {
  readonly revision: number;
  readonly result: Promise<void>;
  retryOnExit: boolean;
};

export const RECOVERY_REFRESH_EVENT = "inkpoint:refresh-recovery-drafts";
export const RECOVERY_OPEN_EVENT = "inkpoint:open-recovery-drafts";

const storage = createDesktopRecoveryStorage();
let current: Instance | undefined;

export function draftInstance(snapshot: DocumentSnapshot): Instance {
  if (current?.generation !== snapshot.documentGeneration) {
    const previous = current;
    current = {
      generation: snapshot.documentGeneration,
      id: crypto.randomUUID(),
      candidateId: crypto.randomUUID(),
      pendingWrites: new Set(),
      retiringThrough: -1,
    };
    if (previous) {
      void setDraftProtection(previous.id, null);
      void setDraftProtection(previous.candidateId, null);
      if (previous.checkpoint) {
        void (previous.retirement?.result ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => storage.release(previous.id))
          .catch((error: unknown) =>
            console.warn("Could not release the inactive recovery draft", error),
          );
      }
      releaseOutdatedHistoryBackup(previous);
    }
  }
  return current;
}

export function trackDraftProtection(
  snapshot: DocumentSnapshot,
  previous?: DocumentSnapshot,
): void {
  const instance = draftInstance(snapshot);
  if (instance.historyBackup?.stateRevision !== snapshot.stateRevision) {
    releaseOutdatedHistoryBackup(instance);
  }
  if (
    previous?.documentGeneration === snapshot.documentGeneration &&
    previous.filePath === snapshot.filePath &&
    isDiscardProtectionRequired(previous) &&
    !isDiscardProtectionRequired(snapshot)
  ) {
    void releaseDraftProtection(snapshot);
    void confirmDraftRevision(instance, previous.stateRevision).catch((error: unknown) =>
      console.warn("Could not retire reverted draft edits", error),
    );
    return;
  }
  void ensureDraftProtection(snapshot);
}

export async function ensureDraftProtection(snapshot: DocumentSnapshot): Promise<boolean> {
  const { id, candidateId } = draftInstance(snapshot);
  if (!isDiscardProtectionRequired(snapshot)) return true;
  const candidate =
    snapshot.persistenceStatus.kind === "verification-required"
      ? snapshot.persistenceStatus.candidatePath
      : undefined;
  // An indeterminate Save As can leave both the original and the candidate in use.
  const [primary, pending] = await Promise.all([
    setDraftProtection(id, snapshot.filePath),
    setDraftProtection(
      candidateId,
      candidate && candidate !== snapshot.filePath ? candidate : null,
    ),
  ]);
  return primary && pending;
}

export async function releaseDraftProtection(snapshot: DocumentSnapshot): Promise<boolean> {
  if (current?.generation !== snapshot.documentGeneration) return true;
  const { id, candidateId } = current;
  const [primary, pending] = await Promise.all([
    setDraftProtection(id, null),
    setDraftProtection(candidateId, null),
  ]);
  return primary && pending;
}

function toReceipt(draft: RecoveryDraft): DraftRevision {
  return { documentId: draft.documentId, revision: draft.revision };
}

async function writeCheckpoint(instance: Instance, checkpoint: Checkpoint): Promise<boolean> {
  const { draft, cursorSequence } = checkpoint;
  const pending = { revision: draft.revision, result: storage.checkpoint(draft, cursorSequence) };
  instance.pendingWrites.add(pending);
  try {
    return await pending.result;
  } finally {
    instance.pendingWrites.delete(pending);
  }
}

/** Capture the exact editor revision and sequence independent updates to its caret. */
export async function checkpointDraft(
  snapshot: DocumentSnapshot,
  cursorOffset: number | null,
  hasActiveDocument: boolean,
  revalidate = false,
): Promise<DraftRevision | null> {
  if (
    !isDiscardProtectionRequired(snapshot) &&
    (!hasActiveDocument || snapshot.filePath !== null)
  ) {
    return null;
  }
  const instance = draftInstance(snapshot);
  const revision = snapshot.stateRevision;
  const previous = instance.checkpoint;
  if (instance.retiringThrough >= revision || (previous && previous.draft.revision > revision)) {
    throw new Error("Draft revision is stale");
  }
  let captured = previous;
  if (captured?.draft.revision !== revision) {
    captured = {
      cursorSequence: 1,
      draft: {
        version: 2,
        documentId: instance.id,
        revision,
        filePath: snapshot.filePath,
        baselineVersion:
          snapshot.filePath && snapshot.persistenceStatus.kind === "verified"
            ? (expectedVersionFor(snapshot.filePath) ?? null)
            : null,
        markdown: snapshot.markdown,
        cursorOffset,
        modifiedAt: Date.now(),
        legacy: false,
        historySnapshot: false,
      },
    };
  } else if (cursorOffset !== null && cursorOffset !== captured.draft.cursorOffset) {
    captured = {
      cursorSequence: captured.cursorSequence + 1,
      draft: { ...captured.draft, cursorOffset },
    };
  }
  instance.checkpoint = captured;
  const checkpoint = captured;
  try {
    checkpoint.pending ??= writeCheckpoint(instance, checkpoint);
    if (await checkpoint.pending) {
      if (
        instance.retiringThrough < revision &&
        (!revalidate || (await writeCheckpoint(instance, checkpoint)))
      ) {
        return toReceipt(checkpoint.draft);
      }
    }
    throw new Error("Draft revision was superseded");
  } catch (error) {
    delete checkpoint.pending;
    throw error;
  }
}

/** Keep the pre-restore text under a separate durable identity, even when it is empty. */
export async function preserveBeforeHistoryRestore(
  snapshot: DocumentSnapshot,
  cursorOffset: number | null,
): Promise<() => Promise<void>> {
  const instance = draftInstance(snapshot);
  let backup = instance.historyBackup;
  if (backup?.stateRevision !== snapshot.stateRevision) {
    releaseOutdatedHistoryBackup(instance);
    backup = {
      stateRevision: snapshot.stateRevision,
      draft: {
        version: 2,
        documentId: crypto.randomUUID(),
        revision: 1,
        filePath: snapshot.filePath,
        baselineVersion: null,
        markdown: snapshot.markdown,
        cursorOffset,
        modifiedAt: Date.now(),
        legacy: false,
        source: "before-history-restore",
      },
    };
    instance.historyBackup = backup;
  }
  const { draft } = backup;
  // Hold the independent lease until the edit settles. Other windows cannot
  // consume the copy between verification and replacement.
  const pending = (backup.pending ??= (async () => {
    if (!(await storage.checkpoint(draft)) || !(await storage.verify(draft, draft.markdown))) {
      throw new Error("Draft could not be verified");
    }
  })());
  try {
    await pending;
  } finally {
    if (backup.pending === pending) delete backup.pending;
  }
  const verified = backup;
  return () => releaseHistoryBackup(instance, verified);
}

function releaseHistoryBackup(instance: Instance, backup: HistoryBackup): Promise<void> {
  if (instance.historyBackup === backup) delete instance.historyBackup;
  backup.releasing ??= (backup.pending ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => storage.release(backup.draft.documentId))
    .finally(() => window.dispatchEvent(new Event(RECOVERY_REFRESH_EVENT)));
  return backup.releasing;
}

function releaseOutdatedHistoryBackup(instance: Instance): void {
  if (instance.historyBackup) {
    void releaseHistoryBackup(instance, instance.historyBackup).catch((error: unknown) =>
      console.warn("Could not release the pre-restore recovery draft", error),
    );
  }
}

/** Retire through the captured state revision, including checkpoints that are still in flight. */
export function confirmDraftRevision(instance: Instance, revision: number): Promise<void> {
  if (revision <= instance.retiringThrough) return instance.retirement?.result ?? Promise.resolve();
  instance.retiringThrough = revision;
  if (!instance.checkpoint) return Promise.resolve();
  return beginRetirement(instance, revision).result;
}

function beginRetirement(instance: Instance, revision: number): Retirement {
  const previous = instance.retirement;
  const issued = [...instance.pendingWrites].filter((pending) => pending.revision <= revision);
  const result = (async () => {
    await previous?.result.catch(() => undefined);
    await Promise.allSettled(issued.map((pending) => pending.result));
    // A first checkpoint may still be acquiring its native lease when the user undoes it.
    if (!(await storage.retire({ documentId: instance.id, revision }, false))) {
      throw new Error("Could not confirm draft retirement");
    }
  })();
  const attempt: Retirement = { revision, result, retryOnExit: false };
  instance.retirement = attempt;
  void result.then(
    () => {
      if (instance.retirement === attempt) delete instance.retirement;
    },
    () => undefined,
  );
  return attempt;
}

export async function awaitDraftRetirement(snapshot: DocumentSnapshot): Promise<void> {
  const instance = current;
  if (instance?.generation !== snapshot.documentGeneration || !instance.retirement) return;
  const prior = instance.retirement;
  const attempt = prior.retryOnExit ? beginRetirement(instance, prior.revision) : prior;
  try {
    await attempt.result;
  } catch (error) {
    // Keep a settled failure visible to the first exit. A subsequent exit can retry it.
    attempt.retryOnExit = true;
    throw error;
  }
}

export async function listRecoverableDrafts(snapshot: DocumentSnapshot) {
  const { id } = draftInstance(snapshot);
  const result = await storage.list();
  return { ...result, drafts: result.drafts.filter((draft) => draft.documentId !== id) };
}

export async function findRecoverableRevision(
  receipt: DraftRevision,
): Promise<RecoveryDraft | null> {
  const { drafts } = await storage.list();
  return (
    drafts.find(
      (draft) => draft.documentId === receipt.documentId && draft.revision === receipt.revision,
    ) ?? null
  );
}

export function discardRecoverableRevision(receipt: DraftRevision): Promise<boolean> {
  return storage.retire(receipt, true);
}

export async function verifyDraftReceipt(
  receipt: DraftRevision,
  markdown: string,
): Promise<boolean> {
  try {
    return await storage.verify(receipt, markdown);
  } catch (error) {
    console.warn("Could not verify the durable draft receipt", error);
    return false;
  }
}
