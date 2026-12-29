import type { DocumentSaveExecution, DocumentSnapshot } from "@md-editor/core";
import type { WorkspaceFolderPublication } from "../runtime/workspace-operations";

export interface ImageFirstSaveRequest {
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly stateRevision: number;
  readonly clientId: string | undefined;
  readonly editSignal: AbortSignal | undefined;
  readonly lockVersion: number;
  readonly workspaceSession: number;
}

export type ImageFirstSaveResult =
  | { readonly status: "did-not-save" | "stale" }
  | {
      readonly status: "saved";
      readonly checkpointId: string;
      readonly sequence: number;
      readonly path: string;
      readonly editSignal: AbortSignal;
      readonly publication: WorkspaceFolderPublication;
    };

export type SaveForImageInsertion = (
  request: ImageFirstSaveRequest,
) => Promise<ImageFirstSaveResult>;

export function isImageFirstSaveCurrent(
  request: ImageFirstSaveRequest,
  snapshot: DocumentSnapshot,
  checkpointId: string,
  sequence: number,
  path: string,
): boolean {
  const { persistenceStatus } = snapshot;
  return (
    snapshot.documentGeneration === request.documentGeneration &&
    snapshot.contentRevision === request.contentRevision &&
    // An unnamed draft's own settlement only changes its path and saved baseline.
    snapshot.stateRevision === request.stateRevision + 1 &&
    snapshot.filePath === path &&
    !snapshot.isDirty &&
    persistenceStatus.kind === "verified" &&
    persistenceStatus.checkpointId === checkpointId &&
    persistenceStatus.sequence === sequence
  );
}

export function ownImageFirstSavePath(
  request: ImageFirstSaveRequest,
  execution: DocumentSaveExecution,
  snapshot: DocumentSnapshot,
): string | null {
  const { checkpoint, outcome, previousPath, settlement } = execution;
  if (
    previousPath !== null ||
    checkpoint.destination.kind !== "prompt" ||
    checkpoint.documentGeneration !== request.documentGeneration ||
    checkpoint.contentRevision !== request.contentRevision ||
    outcome.status !== "succeeded" ||
    settlement.status !== "applied" ||
    settlement.authoritativeCheckpointId !== checkpoint.id ||
    !isImageFirstSaveCurrent(
      request,
      snapshot,
      checkpoint.id,
      checkpoint.sequence,
      outcome.filePath,
    )
  )
    return null;
  return outcome.filePath;
}
