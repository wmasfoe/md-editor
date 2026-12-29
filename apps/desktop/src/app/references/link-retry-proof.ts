import {
  collectReferenceTargetCandidatesSync,
  splitReferenceTargetSuffix,
} from "@md-editor/file-system";
import type { MarkdownReference } from "@md-editor/editor";
import { writePathKey } from "../runtime/window-operation-coordinator";
import { type LinkUpdateEdit, type LinkUpdatePlan } from "./link-update-plan";
import { linkUpdateEditKey } from "./link-update-edit-key";
import {
  extractReferenceSource,
  referenceRetryDigest,
  type ReferenceExtraction,
} from "./reference-extraction";

export type LinkRetryStatus = "compliant" | "edited" | "unverified" | "locked" | "temporary";

export async function inspectRetainedReference(
  edit: LinkUpdateEdit,
  markdown: string,
  extraction: ReferenceExtraction,
  workspaceRoot: string | null,
  digest = referenceRetryDigest(markdown),
): Promise<{ reference: MarkdownReference } | { status: LinkRetryStatus }> {
  const { retryShape, retryShapeCount, retryTarget } = edit.occurrence;
  const original = await edit.retrySourceDigest;
  if (!original) return { status: "unverified" };
  if ((await digest) === original) {
    const index = exactReferenceIndex(edit, extraction, edit.targetRange);
    const reference = extraction.references[index];
    if (!reference) return { status: "unverified" };
    if (!matchesRetryDestination(edit, reference.rawTarget, workspaceRoot)) return { reference };
    // An unchanged duplicate can be written by its range, but an already compliant row
    // still needs a unique occurrence, including when a move returns to its original path.
    return { status: retryShapeCount === 1 ? "compliant" : "unverified" };
  }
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
  const reconstructed = markdown.slice(0, current.from) + retryTarget + markdown.slice(current.to);
  if (
    current.from !== edit.targetRange.from ||
    (await referenceRetryDigest(reconstructed)) !== original
  )
    return { status: "unverified" };
  return {
    status: matchesRetryDestination(edit, reference.rawTarget, workspaceRoot)
      ? "compliant"
      : "edited",
  };
}

export function matchesRetryDestination(
  edit: LinkUpdateEdit,
  rawTarget: string,
  workspaceRoot: string | null,
): boolean {
  const actual = splitReferenceTargetSuffix(rawTarget);
  const expected = splitReferenceTargetSuffix(edit.newRawTarget);
  const [candidate] = collectReferenceTargetCandidatesSync({
    rawTarget,
    documentPath: edit.sourcePath,
    workspaceRoot,
  });
  return (
    !!candidate &&
    candidate.kind !== "outside-workspace" &&
    actual.suffix === expected.suffix &&
    writePathKey(candidate.absolutePath) === writePathKey(edit.newAbsolute)
  );
}

type Range = MarkdownReference["targetRange"];
export type LinkReplacement = Range & { readonly text: string };

function exactReferenceIndex(edit: LinkUpdateEdit, extraction: ReferenceExtraction, range: Range) {
  return extraction.references.findIndex((reference, index) => {
    const occurrence = extraction.occurrences[index];
    return (
      reference.kind === edit.kind &&
      reference.rawTarget === edit.rawTarget &&
      reference.targetRange.from === range.from &&
      reference.targetRange.to === range.to &&
      occurrence?.key === edit.occurrence.key &&
      occurrence.ordinal === edit.occurrence.ordinal
    );
  });
}

/** Advance only rows whose own exact preimage is proved by a confirmed write. */
export async function advanceRetryEdits(
  edits: readonly LinkUpdateEdit[],
  before: string,
  after: string,
  replacements: readonly LinkReplacement[],
): Promise<ReadonlyMap<LinkUpdateEdit, LinkUpdateEdit>> {
  const updates = new Map<LinkUpdateEdit, LinkUpdateEdit>();
  if (!edits.length) return updates;
  const beforeDigest = await referenceRetryDigest(before);
  if (!beforeDigest) return updates;
  const original = extractReferenceSource(before);
  const current = extractReferenceSource(after);
  const afterDigest = referenceRetryDigest(after);
  for (const edit of edits) {
    const { from, to } = edit.targetRange;
    if (
      (await edit.retrySourceDigest) !== beforeDigest ||
      exactReferenceIndex(edit, original, edit.targetRange) < 0 ||
      replacements.some((replacement) => replacement.from < to && replacement.to > from)
    )
      continue;
    const offset = replacements.reduce(
      (delta, replacement) =>
        replacement.to <= from
          ? delta + replacement.text.length - (replacement.to - replacement.from)
          : delta,
      0,
    );
    const index = current.references.findIndex(
      (reference) =>
        reference.kind === edit.kind &&
        reference.rawTarget === edit.rawTarget &&
        reference.targetRange.from === from + offset &&
        reference.targetRange.to === to + offset,
    );
    if (index < 0) continue;
    updates.set(edit, {
      ...edit,
      retainedId: linkUpdateEditKey(edit),
      targetRange: current.references[index]!.targetRange,
      occurrence: current.occurrences[index]!,
      line: current.lines[index] ?? null,
      retrySourceDigest: afterDigest,
    });
  }
  return updates;
}

/** Keep the inverse proof only while its actual undo batch is reachable. */
export function createRetryRebases() {
  const batches = new WeakMap<object, ReadonlyMap<LinkUpdateEdit, LinkUpdateEdit>>();
  return {
    remember(batch: object, edits: ReadonlyMap<LinkUpdateEdit, LinkUpdateEdit>) {
      batches.set(batch, edits);
    },
    restore(batch: object, plan: LinkUpdatePlan | null, restored: readonly string[]) {
      const edits = batches.get(batch);
      if (!edits || !plan || !restored.length) return plan;
      const paths = new Set(restored.map(writePathKey));
      const previous = new Map(
        [...edits].map(([before, after]) => [linkUpdateEditKey(after), { before, after }]),
      );
      return {
        ...plan,
        edits: plan.edits.map((edit) => {
          const receipt = previous.get(linkUpdateEditKey(edit));
          if (
            !receipt ||
            !paths.has(writePathKey(edit.sourcePath)) ||
            edit.sourcePath !== receipt.after.sourcePath ||
            edit.retrySourceDigest !== receipt.after.retrySourceDigest
          )
            return edit;
          return {
            ...edit,
            targetRange: receipt.before.targetRange,
            occurrence: receipt.before.occurrence,
            line: receipt.before.line,
            retrySourceDigest: receipt.before.retrySourceDigest,
          };
        }),
      };
    },
  };
}
