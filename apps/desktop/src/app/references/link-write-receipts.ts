import type {
  AppliedWorkspaceTextEdit,
  WorkspaceTextEditPayload,
  WorkspaceTextEditResult,
  WorkspaceTextEditRollback,
} from "../../types";
import { writePathKey } from "../runtime/window-operation-coordinator";

export interface LinkWriteIdentityChange {
  readonly path: string;
  readonly version: string;
  readonly beforeIdentity: string;
  readonly afterIdentity: string;
}

/** Only attribute receipts to the canonical path that was admitted for this request. */
export function matchLinkWriteReceipts(
  edits: readonly WorkspaceTextEditPayload[],
  receipts: readonly AppliedWorkspaceTextEdit[],
): ReadonlyMap<string, AppliedWorkspaceTextEdit> {
  const requested = new Map(edits.map((edit) => [writePathKey(edit.path), edit]));
  const matched = new Map<string, AppliedWorkspaceTextEdit>();
  const seen = new Set<string>();
  for (const receipt of receipts) {
    const key = writePathKey(receipt.path);
    if (seen.has(key)) matched.delete(key);
    else {
      const edit = requested.get(key);
      if (edit && receipt.version && (!edit.expectedIdentity || receipt.identity)) {
        matched.set(key, receipt);
      }
      seen.add(key);
    }
  }
  return matched;
}

/**
 * Return only uniquely valid write receipts that do not contradict rollback
 * records. On a failed batch, a write is confirmed only when it also appears in
 * `rollback.failed` (unrecovered on disk).
 */
export function matchConfirmedDiskWrites(
  edits: readonly WorkspaceTextEditPayload[],
  result: WorkspaceTextEditResult,
): ReadonlyMap<string, AppliedWorkspaceTextEdit> {
  const matched = new Map(matchLinkWriteReceipts(edits, result.applied));
  const restored = rollbackRestoredKeys(result.rollback);
  const failed = new Set((result.rollback?.failed ?? []).map(writePathKey));
  for (const key of restored) matched.delete(key);
  if (result.failure) {
    for (const key of matched.keys()) {
      if (!failed.has(key)) matched.delete(key);
    }
  } else {
    for (const key of failed) matched.delete(key);
  }
  return matched;
}

/** True when a nominal success result contains missing, foreign, duplicate, or contradictory receipts. */
export function hasReceiptAnomaly(
  edits: readonly WorkspaceTextEditPayload[],
  result: WorkspaceTextEditResult,
  confirmed: ReadonlyMap<string, AppliedWorkspaceTextEdit>,
): boolean {
  if (confirmed.size !== edits.length) return true;
  const requested = new Set(edits.map((edit) => writePathKey(edit.path)));
  if (result.applied.some((receipt) => !requested.has(writePathKey(receipt.path)))) return true;
  return (
    (result.rollback?.restored.length ?? 0) > 0 ||
    (result.rollback?.failed.length ?? 0) > 0 ||
    (result.rollback?.restoredEdits?.length ?? 0) > 0
  );
}

export function linkRollbackIdentityChanges(
  edits: readonly WorkspaceTextEditPayload[],
  rollback: WorkspaceTextEditRollback | null,
  applied: readonly AppliedWorkspaceTextEdit[] = [],
): readonly LinkWriteIdentityChange[] {
  if (!rollback?.restoredEdits?.length) return [];
  const restoredPaths = new Set((rollback.restored ?? []).map(writePathKey));
  const failedPaths = new Set((rollback.failed ?? []).map(writePathKey));
  const appliedPaths = new Set(applied.map((receipt) => writePathKey(receipt.path)));
  const restored = matchLinkWriteReceipts(edits, rollback.restoredEdits);
  return edits.flatMap(({ path, expectedIdentity, expectedVersion }) => {
    const key = writePathKey(path);
    const receipt = restored.get(key);
    if (
      !expectedIdentity ||
      !receipt?.identity ||
      receipt.version !== expectedVersion ||
      !restoredPaths.has(key) ||
      failedPaths.has(key) ||
      appliedPaths.has(key)
    ) {
      return [];
    }
    return [
      {
        path,
        version: receipt.version,
        beforeIdentity: expectedIdentity,
        afterIdentity: receipt.identity,
      },
    ];
  });
}

/** Failed rollback entries need a rescan even when there is no confirmed write receipt. */
export function linkRollbackRescanPaths(
  edits: readonly WorkspaceTextEditPayload[],
  rollback: WorkspaceTextEditRollback | null,
): readonly string[] {
  if (!rollback?.failed.length) return [];
  const failed = new Set(rollback.failed.map(writePathKey));
  return edits.filter(({ path }) => failed.has(writePathKey(path))).map(({ path }) => path);
}

/** Request-scoped paths whose disk state may have changed (unrecovered or uncertain). */
export function linkWriteRescanPaths(
  edits: readonly WorkspaceTextEditPayload[],
  result: WorkspaceTextEditResult,
): readonly string[] {
  const touched = new Set<string>();
  for (const path of result.rollback?.failed ?? []) touched.add(writePathKey(path));
  for (const receipt of result.applied) touched.add(writePathKey(receipt.path));
  if (touched.size === 0) return [];
  return edits.filter(({ path }) => touched.has(writePathKey(path))).map(({ path }) => path);
}

/** All canonical keys mentioned as restored in a rollback report. */
export function rollbackRestoredKeys(
  rollback: WorkspaceTextEditRollback | null,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const path of rollback?.restored ?? []) keys.add(writePathKey(path));
  for (const receipt of rollback?.restoredEdits ?? []) keys.add(writePathKey(receipt.path));
  return keys;
}
