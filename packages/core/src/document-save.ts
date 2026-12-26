import type { DocumentState } from "./types/document.ts";
import type { DocumentSnapshot } from "./types/snapshot.ts";
import type {
  DocumentSaveCheckpoint,
  SaveDestination,
  SaveOutcome,
  SettleSaveResult,
} from "./types/save.ts";

/** The host writes the exact checkpoint and reports what it knows about the commit. */
export type DocumentSavePort = (
  checkpoint: DocumentSaveCheckpoint,
) => SaveOutcome | Promise<SaveOutcome>;

export interface DocumentSaveExecution {
  readonly checkpoint: DocumentSaveCheckpoint;
  readonly previousPath: string | null;
  readonly outcome: SaveOutcome;
  readonly settlement: SettleSaveResult;
}

/** Platform-independent save lifecycle; native ordering remains owned by the injected port. */
export async function executeDocumentSave(
  document: DocumentState,
  save: DocumentSavePort,
  destination: SaveDestination,
): Promise<DocumentSaveExecution> {
  // Reject stale JavaScript callers before reserving a checkpoint or invoking a write port.
  if (
    destination?.kind !== "prompt" &&
    (destination?.kind !== "current-path" ||
      typeof destination.path !== "string" ||
      !destination.path)
  ) {
    throw new TypeError("A prompt or current-path save destination is required.");
  }
  const { filePath: previousPath } = document.getSnapshot();
  const checkpoint = document.beginSave(destination);
  let outcome: SaveOutcome;
  try {
    // Invoke before the first await: native adapters must synchronously acquire their FIFO slot.
    outcome = await save(checkpoint);
  } catch (error) {
    // An unclassified transport exception cannot prove that the write did not commit.
    outcome = {
      status: "indeterminate",
      commit: "unknown",
      verificationRequired: true,
      ...(checkpoint.destination.kind === "current-path"
        ? { candidatePath: checkpoint.destination.path }
        : {}),
      errorCode: error instanceof Error ? error.message : String(error),
    };
  }
  const settlement = document.settleSave(checkpoint, outcome);
  return Object.freeze({ checkpoint, previousPath, outcome, settlement });
}

export function isDiscardProtectionRequired(snapshot: DocumentSnapshot): boolean {
  return snapshot.isDirty || snapshot.persistenceStatus.kind === "verification-required";
}
