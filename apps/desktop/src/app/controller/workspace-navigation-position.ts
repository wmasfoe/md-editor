import { normalizeLineEndings } from "@md-editor/shared";

/** Values captured from the actual synchronous replacement, not a later snapshot. */
export interface CommittedSearchTarget {
  readonly inputVersion: number;
  readonly navigationSequence: number;
  readonly workspaceSession: number;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly filePath: string;
  readonly version: string;
  readonly clientId: string;
  readonly markdown: string;
  readonly from: number;
  readonly to: number;
}

export interface CurrentSearchTarget {
  readonly aborted: boolean;
  readonly inputVersion: number;
  readonly navigationSequence: number;
  readonly workspaceSession: number;
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly filePath: string | null;
  readonly version: string | undefined;
  readonly clientId: string;
  readonly samePort: boolean;
  readonly rendererGeneration: number;
  readonly rendererRevision: number;
  readonly rendererMarkdown: string;
  readonly memberPresent: boolean;
}

/** Fail closed if a user intent, document, member or renderer changed while awaiting synchronization. */
export function canPositionCommittedSearch(
  expected: CommittedSearchTarget,
  current: CurrentSearchTarget,
): boolean {
  const markdown = normalizeLineEndings(expected.markdown);
  return (
    !current.aborted &&
    current.inputVersion === expected.inputVersion &&
    current.navigationSequence === expected.navigationSequence &&
    current.workspaceSession === expected.workspaceSession &&
    current.documentGeneration === expected.documentGeneration &&
    current.contentRevision === expected.contentRevision &&
    current.filePath === expected.filePath &&
    current.version === expected.version &&
    current.clientId === expected.clientId &&
    current.samePort &&
    current.rendererGeneration === expected.documentGeneration &&
    current.rendererRevision === expected.contentRevision &&
    current.rendererMarkdown === markdown &&
    current.memberPresent &&
    Number.isInteger(expected.from) &&
    Number.isInteger(expected.to) &&
    expected.from >= 0 &&
    expected.from < expected.to &&
    expected.to <= markdown.length
  );
}

/** Wait for the same renderer to catch up, but stop immediately when user intent or identity changes. */
export async function waitForCommittedSearchPosition(
  expected: CommittedSearchTarget,
  readCurrent: () => CurrentSearchTarget | null,
  nextFrame: () => Promise<void>,
  apply: () => boolean,
  maxFrames = 120,
): Promise<boolean> {
  for (let frame = 0; frame < maxFrames; frame++) {
    const current = readCurrent();
    if (!current || !hasCurrentSearchIdentity(expected, current)) return false;
    if (canPositionCommittedSearch(expected, current)) return apply();
    await nextFrame();
  }
  return false;
}

function hasCurrentSearchIdentity(
  expected: CommittedSearchTarget,
  current: CurrentSearchTarget,
): boolean {
  return (
    !current.aborted &&
    current.inputVersion === expected.inputVersion &&
    current.navigationSequence === expected.navigationSequence &&
    current.workspaceSession === expected.workspaceSession &&
    current.documentGeneration === expected.documentGeneration &&
    current.contentRevision === expected.contentRevision &&
    current.filePath === expected.filePath &&
    current.version === expected.version &&
    current.clientId === expected.clientId &&
    current.samePort &&
    current.memberPresent
  );
}
