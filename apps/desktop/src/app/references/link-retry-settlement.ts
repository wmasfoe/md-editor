import type { LinkUpdateDocumentPorts, LinkUpdateOpenDocument } from "./link-update-native-port";
import type { LinkUpdateEdit } from "./link-update-plan";
import type { LinkRetryStatus } from "./link-retry-proof";
import { writePathKey } from "../runtime/window-operation-coordinator";

export interface LinkRetryValidation {
  readonly workspaceRoot: string;
  readonly isCurrent: (edit: LinkUpdateEdit) => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly checkDestinations: (
    edits: readonly LinkUpdateEdit[],
  ) => Promise<ReadonlyMap<LinkUpdateEdit, LinkRetryStatus>>;
}

export async function checkRetryDestinations(
  check: (root: string, paths: readonly string[]) => Promise<readonly boolean[]>,
  root: string | null,
  edits: readonly LinkUpdateEdit[],
): Promise<ReadonlyMap<LinkUpdateEdit, LinkRetryStatus>> {
  const paths = [
    ...new Set(edits.filter((edit) => !edit.retryUnresolved).map((edit) => edit.newAbsolute)),
  ];
  const statuses = new Map<LinkUpdateEdit, LinkRetryStatus>();
  let existing: ReadonlySet<string> | undefined;
  if (root && paths.length) {
    try {
      const result = await check(root, paths);
      // This port guarantees results in request order. A malformed result cannot
      // be attributed to any one target in the request.
      if (
        result.length === paths.length &&
        paths.every((_, index) => typeof result[index] === "boolean")
      )
        existing = new Set(paths.filter((_, index) => result[index] === true));
    } catch {
      // An unavailable probe leaves the selected rows pending.
    }
  }
  for (const edit of edits) {
    if (edit.retryUnresolved || (existing && !existing.has(edit.newAbsolute)))
      statuses.set(edit, "unverified");
    else if (!existing) statuses.set(edit, "temporary");
  }
  return statuses;
}

export interface LinkRetrySource {
  readonly sourcePath: string;
  readonly path: string;
  readonly before: string;
  readonly version: string | null;
  readonly identity?: string;
  readonly editSignal: AbortSignal | undefined;
  readonly sourceSignal: AbortSignal | undefined;
}

export function sourceIsLocked(source: LinkRetrySource): boolean {
  return source.editSignal?.aborted === true || source.sourceSignal?.aborted === true;
}

export function sourceIsOpen(
  source: LinkRetrySource,
  open: LinkUpdateOpenDocument | null,
): boolean {
  if (!open) return false;
  const key = writePathKey(open.path);
  return key === writePathKey(source.path) || key === writePathKey(source.sourcePath);
}

export function matchesOpenRevision(
  source: LinkRetrySource,
  current: LinkUpdateOpenDocument | null,
  original: LinkUpdateOpenDocument | null,
  after?: string,
): boolean {
  return (
    !!current &&
    !!original &&
    sourceIsOpen(source, current) &&
    current.generation === original.generation &&
    current.contentRevision === original.contentRevision + (after === undefined ? 0 : 1) &&
    current.markdown === (after ?? source.before)
  );
}

export async function matchesDiskRevision(
  ports: LinkUpdateDocumentPorts,
  source: LinkRetrySource,
  markdown = source.before,
  version = source.version,
  identity = source.identity,
): Promise<boolean> {
  if (!version) return false;
  try {
    const read = await ports.readClosedDocument(source.sourcePath);
    return (
      !!read.path &&
      writePathKey(read.path) === writePathKey(source.path) &&
      read.version === version &&
      read.markdown === markdown &&
      (identity === undefined ? read.identity === undefined : read.identity === identity)
    );
  } catch {
    return false;
  }
}
