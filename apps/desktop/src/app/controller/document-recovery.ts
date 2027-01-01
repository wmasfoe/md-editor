import { isDiscardProtectionRequired, type DocumentSnapshot } from "@md-editor/core";
import {
  createDesktopRecoveryStorage,
  type DraftRevision,
  type RecoveryDraft,
} from "../../desktop/session-adapter";
import { setDraftProtection } from "../../desktop/document-protection";
import { expectedVersionFor } from "./document-disk-sync";

type Instance = {
  readonly generation: number;
  readonly id: string;
  readonly candidateId: string;
  checkpoint?: {
    readonly draft: RecoveryDraft;
    pending?: Promise<boolean>;
  };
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
    }
  }
  return current;
}

export function trackDraftProtection(
  snapshot: DocumentSnapshot,
  previous?: DocumentSnapshot,
): void {
  if (
    previous?.documentGeneration === snapshot.documentGeneration &&
    previous.filePath === snapshot.filePath &&
    isDiscardProtectionRequired(previous) &&
    !isDiscardProtectionRequired(snapshot)
  ) {
    const instance = draftInstance(snapshot);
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

async function writeCheckpoint(instance: Instance, draft: RecoveryDraft): Promise<boolean> {
  const pending = { revision: draft.revision, result: storage.checkpoint(draft) };
  instance.pendingWrites.add(pending);
  try {
    return await pending.result;
  } finally {
    instance.pendingWrites.delete(pending);
  }
}

/** Capture the exact editor revision. Retries reuse its metadata and never publish late contents. */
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
    instance.checkpoint = captured;
  }
  const checkpoint = captured;
  try {
    checkpoint.pending ??= writeCheckpoint(instance, checkpoint.draft);
    if (await checkpoint.pending) {
      if (
        instance.retiringThrough < revision &&
        (!revalidate || (await writeCheckpoint(instance, checkpoint.draft)))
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
