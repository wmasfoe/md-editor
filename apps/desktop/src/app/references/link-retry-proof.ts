import {
  collectReferenceTargetCandidatesSync,
  splitReferenceTargetSuffix,
} from "@md-editor/file-system";
import type { MarkdownReference } from "@md-editor/editor";
import { writePathKey } from "../runtime/window-operation-coordinator";
import type { LinkUpdateEdit } from "./link-update-plan";
import { referenceRetryDigest, type ReferenceExtraction } from "./reference-extraction";

export type LinkRetryStatus = "compliant" | "edited" | "unverified" | "locked" | "temporary";

export async function inspectRetainedReference(
  edit: LinkUpdateEdit,
  markdown: string,
  extraction: ReferenceExtraction,
  workspaceRoot: string | null,
): Promise<{ reference: MarkdownReference } | { status: LinkRetryStatus }> {
  const { retryShape, retryShapeCount, retryTarget } = edit.occurrence;
  if (retryShape === undefined || retryShapeCount !== 1 || retryTarget === undefined) {
    return { status: "unverified" };
  }
  const index = extraction.occurrences.findIndex(
    (occurrence) => occurrence.retryShape === retryShape && occurrence.retryShapeCount === 1,
  );
  const reference = extraction.references[index];
  if (!reference) return { status: "unverified" };
  const current = reference.targetRange;
  // Restore just this exact target to prove the rest of the source still matches.
  const original = await edit.retrySourceDigest;
  const reconstructed = markdown.slice(0, current.from) + retryTarget + markdown.slice(current.to);
  if (!original || (await referenceRetryDigest(reconstructed)) !== original)
    return { status: "unverified" };
  const actual = splitReferenceTargetSuffix(reference.rawTarget);
  const expected = splitReferenceTargetSuffix(edit.newRawTarget);
  const [candidate] = collectReferenceTargetCandidatesSync({
    rawTarget: reference.rawTarget,
    documentPath: edit.sourcePath,
    workspaceRoot,
  });
  if (
    candidate &&
    actual.suffix === expected.suffix &&
    writePathKey(candidate.absolutePath) === writePathKey(edit.newAbsolute)
  ) {
    return { status: "compliant" };
  }
  if (reference.rawTarget === edit.rawTarget) return { reference };
  return { status: "edited" };
}
