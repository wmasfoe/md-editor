import type { ConfirmationChoice } from "@md-editor/app-ui";
import { isDiscardProtectionRequired, type DocumentSnapshot } from "@md-editor/core";

type DocumentIdentity = Pick<
  DocumentSnapshot,
  "documentGeneration" | "contentRevision" | "filePath"
>;
export type DiscardDecision =
  | { readonly kind: "clean" | "saved" | "discarded"; readonly document: DocumentIdentity }
  | { readonly kind: "cancelled" | "failed" };

function identity(snapshot: DocumentSnapshot): DocumentIdentity {
  const { documentGeneration, contentRevision, filePath } = snapshot;
  return { documentGeneration, contentRevision, filePath };
}

/** Distinguish the user's choice without retaining the document's contents. */
export async function resolveDiscardDecision(deps: {
  readonly snapshot: () => DocumentSnapshot;
  readonly confirm: (snapshot: DocumentSnapshot) => Promise<ConfirmationChoice>;
  readonly save: () => Promise<boolean>;
  readonly isCurrent?: () => boolean;
}): Promise<DiscardDecision> {
  const isCurrent = deps.isCurrent ?? (() => true);
  if (!isCurrent()) return { kind: "cancelled" };
  const before = deps.snapshot();
  if (!isDiscardProtectionRequired(before)) return { kind: "clean", document: identity(before) };

  const choice = await deps.confirm(before);
  if (choice === "cancel" || !isCurrent()) return { kind: "cancelled" };
  const authorized = deps.snapshot();
  if (
    authorized.documentGeneration !== before.documentGeneration ||
    authorized.contentRevision !== before.contentRevision ||
    authorized.filePath !== before.filePath
  )
    return { kind: "failed" };
  if (choice === "secondary") return { kind: "discarded", document: identity(authorized) };

  const saved = await deps.save();
  const after = deps.snapshot();
  return saved &&
    isCurrent() &&
    after.documentGeneration === authorized.documentGeneration &&
    after.contentRevision === authorized.contentRevision &&
    !after.isDirty &&
    after.persistenceStatus.kind === "verified"
    ? { kind: "saved", document: identity(after) }
    : { kind: "failed" };
}
