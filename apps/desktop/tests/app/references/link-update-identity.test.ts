// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { applyLinkUpdatePlan } from "../../../src/app/references/link-update-apply";
import { createLinkUpdateJournal } from "../../../src/app/references/link-update-journal";
import {
  createLinkNativeWriteScope,
  type LinkUpdateDocumentPorts,
} from "../../../src/app/references/link-update-native-port";
import {
  type LinkUpdateEdit,
  type LinkUpdatePlan,
} from "../../../src/app/references/link-update-plan";
import { linkUpdateEditKey } from "../../../src/app/references/link-update-edit-key";
import type { LinkRetryValidation } from "../../../src/app/references/link-retry-settlement";
import {
  extractReferenceSource,
  referenceRetryDigest,
} from "../../../src/app/references/reference-extraction";
import { documentEditLock } from "../../../src/app/runtime/editor-runtime";
import type {
  AppliedWorkspaceTextEdit,
  WorkspaceTextEditPayload,
  WorkspaceTextEditResult,
} from "../../../src/types";

const A = "/identity-test/a.md";
const B = "/identity-test/b.md";
const C = "/identity-test/c.md";
const ALIAS = "/identity-test/alias.md";
const BEFORE = "[link](before.md)";
const AFTER = "[link](after.md)";

function lock(path: string, locked: boolean) {
  return documentEditLock.setLocked({ filePath: path, documentGeneration: 1 }, locked);
}

afterEach(() => {
  for (const path of [A, B, C, ALIAS]) lock(path, false);
});

function plan(source: string, from = "before.md", to = "after.md"): LinkUpdatePlan {
  const extracted = extractReferenceSource(`[link](${from})`);
  return {
    mapping: { kind: "file", from: `/identity-test/${from}`, to: `/identity-test/${to}` },
    documentCount: 1,
    edits: [
      {
        sourcePath: source,
        kind: extracted.references[0]!.kind,
        targetRange: extracted.references[0]!.targetRange,
        occurrence: extracted.occurrences[0]!,
        rawTarget: from,
        newRawTarget: to,
        oldAbsolute: `/identity-test/${from}`,
        newAbsolute: `/identity-test/${to}`,
        line: 1,
      },
    ],
  };
}

function diskFixture() {
  const aliases = new Map([[ALIAS, A]]);
  const files = new Map([
    [A, { identity: "original-a", markdown: BEFORE }],
    [B, { identity: "original-b", markdown: AFTER }],
  ]);
  let sequence = 0;
  function replacement(path: string, markdown: string): AppliedWorkspaceTextEdit {
    const identity = `replacement-${++sequence}`;
    files.set(path, { identity, markdown });
    return { path, version: markdown, identity };
  }
  const write = vi.fn(
    async (edits: readonly WorkspaceTextEditPayload[]): Promise<WorkspaceTextEditResult> => {
      for (const edit of edits) {
        const actual = aliases.get(edit.sourcePath ?? edit.path) ?? edit.path;
        const file = files.get(actual);
        if (
          actual !== edit.path ||
          file?.identity !== edit.expectedIdentity ||
          file?.markdown !== edit.expectedVersion
        ) {
          return {
            applied: [],
            failure: { path: edit.path, phase: "conflict", code: "target-changed" },
            rollback: null,
          };
        }
      }
      return {
        applied: edits.map(({ path, markdown }) => replacement(path, markdown)),
        failure: null,
        rollback: null,
      };
    },
  );
  const ports: LinkUpdateDocumentPorts = {
    ...documentEditLock,
    getOpenDocument: () => null,
    readClosedDocument: async (source) => {
      const path = aliases.get(source) ?? source;
      const file = files.get(path)!;
      return { path, ...file, version: file.markdown };
    },
    writeClosedDocuments: write,
    applyOpenDocument: async () => "skipped",
    markDocumentsChanged: vi.fn(),
  };
  const journal = createLinkUpdateJournal();
  async function scoped<T>(action: (ports: LinkUpdateDocumentPorts) => Promise<T>) {
    const scope = createLinkNativeWriteScope(ports.writeClosedDocuments);
    try {
      return await action({ ...ports, writeClosedDocuments: scope.writeClosedDocuments });
    } finally {
      scope.releaseWriteAdmission();
    }
  }
  return {
    aliases,
    files,
    journal,
    ports,
    replacement,
    write,
    apply: (update: LinkUpdatePlan) =>
      scoped((scopedPorts) => applyLinkUpdatePlan({ plan: update, ports: scopedPorts, journal })),
    undo: () => scoped(journal.undoLast),
  };
}

it("admits the canonical target of a stable alias and holds both leases through index registration", async () => {
  const { apply, undo, write, files, journal, ports } = diskFixture();
  expect(lock(A, true)).toBe(true);
  expect((await apply(plan(ALIAS))).stats.lockedDocuments).toBe(1);
  expect(write).not.toHaveBeenCalled();
  expect(lock(A, false)).toBe(true);

  const lockDuringRescan: boolean[] = [];
  vi.mocked(ports.markDocumentsChanged).mockImplementation(() => {
    lockDuringRescan.push(lock(A, true));
    if (journal.size() > 0) lockDuringRescan.push(lock(ALIAS, true));
  });
  expect((await apply(plan(ALIAS))).stats.fixed).toBe(1);
  expect(write.mock.calls[0]?.[0]).toEqual([
    {
      path: A,
      sourcePath: ALIAS,
      expectedIdentity: "original-a",
      expectedVersion: BEFORE,
      markdown: AFTER,
    },
  ]);
  expect(journal.peek()?.[0]).toMatchObject({
    path: A,
    beforeIdentity: "original-a",
    afterIdentity: files.get(A)?.identity,
  });
  expect(lock(A, true)).toBe(true);
  expect((await undo())?.locked).toEqual([A]);
  expect(journal.size()).toBe(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(lock(A, false)).toBe(true);

  expect((await undo())?.restored).toEqual([A]);
  expect(lockDuringRescan).toEqual([false, false, false]);
  expect(lock(A, true)).toBe(true);
  expect(files.get(A)?.markdown).toBe(BEFORE);
  expect(ports.markDocumentsChanged).toHaveBeenNthCalledWith(1, [A]);
  expect(ports.markDocumentsChanged).toHaveBeenNthCalledWith(2, [A]);
});

it("consumes an undo conflict when its old path resolves to a different, locked file with the same bytes", async () => {
  const { apply, undo, write, aliases, files, journal, ports } = diskFixture();
  await apply(plan(A));
  const oldIdentity = journal.peek()?.[0]?.afterIdentity;
  files.delete(A);
  aliases.set(A, B);
  expect(lock(B, true)).toBe(true);
  vi.mocked(ports.markDocumentsChanged).mockClear();

  expect(await undo()).toMatchObject({ restored: [], conflicts: [A], failed: [] });
  expect(write.mock.lastCall?.[0][0]).toMatchObject({
    path: A,
    expectedVersion: AFTER,
    expectedIdentity: oldIdentity,
  });
  expect(files.get(B)).toEqual({ identity: "original-b", markdown: AFTER });
  expect(ports.markDocumentsChanged).not.toHaveBeenCalled();
  expect(journal.size()).toBe(0);
});

it("rejects an unrelated receipt even if it appears in the expected position", async () => {
  const { apply, undo, write, journal, ports } = diskFixture();
  const wrongReceipt = {
    applied: [{ path: B, version: AFTER, identity: "original-b" }],
    rollback: null,
    failure: null,
  };
  write.mockResolvedValueOnce(wrongReceipt);
  expect((await apply(plan(A))).failure?.code).toBe("unconfirmed-workspace-write");
  expect(journal.size()).toBe(0);
  expect(ports.markDocumentsChanged).not.toHaveBeenCalled();

  await apply(plan(A));
  vi.mocked(ports.markDocumentsChanged).mockClear();
  write.mockResolvedValueOnce(wrongReceipt);
  expect(await undo()).toMatchObject({ restored: [], conflicts: [], failed: [A] });
  expect(journal.peek()?.[0]?.path).toBe(A);
  expect(ports.markDocumentsChanged).not.toHaveBeenCalled();
});

it("rebases the adjacent disk history after a successful undo of the same file", async () => {
  const { apply, undo, files, journal } = diskFixture();
  expect((await apply(plan(A))).stats.fixed).toBe(1);
  const originalReceipt = journal.peek()?.[0]?.afterIdentity;
  expect((await apply(plan(A, "after.md", "third.md"))).stats.fixed).toBe(1);
  expect(journal.size()).toBe(2);
  expect((await undo())?.restored).toEqual([A]);
  expect(files.get(A)?.markdown).toBe(AFTER);
  expect(journal.peek()?.[0]?.afterIdentity).toBe(files.get(A)?.identity);
  expect(journal.peek()?.[0]?.afterIdentity).not.toBe(originalReceipt);
  expect((await undo())?.restored).toEqual([A]);
  expect(files.get(A)?.markdown).toBe(BEFORE);
  expect(journal.size()).toBe(0);
});

it("uses the identity from a completed rollback during single-file fallback", async () => {
  const { files, journal, ports, replacement, undo, write } = diskFixture();
  files.set(A, { identity: "a-after", markdown: AFTER });
  journal.commit([
    {
      path: A,
      before: BEFORE,
      after: AFTER,
      afterVersion: AFTER,
      afterIdentity: "a-after",
      wasOpen: false,
    },
    {
      path: B,
      before: BEFORE,
      after: AFTER,
      afterVersion: AFTER,
      afterIdentity: "older-b",
      wasOpen: false,
    },
  ]);
  let refreshed: string | undefined;
  write.mockImplementationOnce(async () => {
    const restored = replacement(A, AFTER);
    refreshed = restored.identity;
    return {
      applied: [],
      failure: { path: B, phase: "conflict", code: "target-changed" },
      rollback: { restored: [A], failed: [], restoredEdits: [restored] },
    };
  });
  expect(await undo()).toMatchObject({ restored: [A], conflicts: [B], failed: [] });
  expect(write.mock.calls[1]?.[0][0]?.expectedIdentity).toBe(refreshed);
  expect(files.get(A)?.markdown).toBe(BEFORE);
  expect(files.get(B)?.markdown).toBe(AFTER);
  expect(ports.markDocumentsChanged).toHaveBeenCalledTimes(1);
  expect(ports.markDocumentsChanged).toHaveBeenCalledWith([A]);
});

function editWithDigest(
  source: string,
  markdown: string,
  from: string,
  to: string,
  occurrenceIndex = 0,
): LinkUpdateEdit {
  const extracted = extractReferenceSource(markdown);
  const matches = extracted.references
    .map((reference, index) => ({ reference, index }))
    .filter(({ reference }) => reference.rawTarget === from);
  const match = matches[occurrenceIndex]!;
  return {
    sourcePath: source,
    kind: match.reference.kind,
    targetRange: match.reference.targetRange,
    occurrence: extracted.occurrences[match.index]!,
    rawTarget: from,
    newRawTarget: to,
    oldAbsolute: `/identity-test/${from}`,
    newAbsolute: `/identity-test/${to}`,
    line: extracted.lines[match.index] ?? null,
    retrySourceDigest: referenceRetryDigest(markdown),
  };
}

function planFromEdits(
  edits: readonly LinkUpdateEdit[],
  from = "before.md",
  to = "after.md",
): LinkUpdatePlan {
  return {
    mapping: { kind: "file", from: `/identity-test/${from}`, to: `/identity-test/${to}` },
    documentCount: new Set(edits.map(({ sourcePath }) => sourcePath)).size,
    edits,
  };
}

function retryValidation(edits: readonly LinkUpdateEdit[]): LinkRetryValidation {
  return {
    workspaceRoot: "/identity-test",
    isCurrent: (edit) => edits.includes(edit),
    subscribe: () => () => undefined,
    checkDestinations: async () => new Map(),
  };
}

it("keeps ordinary batch failure semantics with real identity receipts and rescans unrecovered disk files", async () => {
  const { apply, files, journal, ports, replacement, write } = diskFixture();
  files.set(B, { identity: "original-b", markdown: BEFORE });
  const update = planFromEdits([
    editWithDigest(A, BEFORE, "before.md", "after.md"),
    editWithDigest(B, BEFORE, "before.md", "after.md"),
  ]);
  write.mockImplementationOnce(async () => {
    const writtenA = replacement(A, AFTER);
    return {
      applied: [writtenA],
      failure: { path: B, phase: "rename", code: "injected-write-failure" },
      rollback: { restored: [], failed: [A], restoredEdits: [] },
    };
  });

  const outcome = await apply(update);
  expect(outcome.stats).toMatchObject({ fixed: 0, rolledBack: true });
  expect(outcome.failure).toMatchObject({ path: B, phase: "rename" });
  expect(outcome.rollback).toEqual({ restored: [], failed: [A], restoredEdits: [] });
  expect(outcome.unrecoveredSources?.map(({ path }) => path)).toEqual([A]);
  expect(files.get(A)?.markdown).toBe(AFTER);
  expect(files.get(B)?.markdown).toBe(BEFORE);
  expect(journal.size()).toBe(0);
  expect(ports.markDocumentsChanged).toHaveBeenCalledTimes(1);
  expect(ports.markDocumentsChanged).toHaveBeenCalledWith([A]);
});

it("rebases existing disk history after rollback replacement on both ordinary and locked-retry failures", async () => {
  for (const mode of ["ordinary", "retry"] as const) {
    const { apply, files, journal, ports, replacement, undo, write } = diskFixture();
    files.set(B, { identity: "original-b", markdown: BEFORE });
    expect((await apply(plan(A))).stats.fixed).toBe(1);
    const firstHistory = journal.peek()?.[0];
    expect(firstHistory?.afterIdentity).toBeTruthy();

    const edits = [
      editWithDigest(A, AFTER, "after.md", "third.md"),
      editWithDigest(B, BEFORE, "before.md", "after.md"),
    ];
    const secondPlan = planFromEdits(edits, "after.md", "third.md");
    let rolledBackIdentity: string | undefined;
    write.mockImplementationOnce(async () => {
      const restoredA = replacement(A, AFTER);
      rolledBackIdentity = restoredA.identity;
      return {
        applied: [],
        failure: { path: B, phase: "conflict", code: "target-changed" },
        rollback: { restored: [A], failed: [], restoredEdits: [restoredA] },
      };
    });

    const scope = createLinkNativeWriteScope(ports.writeClosedDocuments);
    try {
      const outcome = await applyLinkUpdatePlan({
        plan: secondPlan,
        ports: { ...ports, writeClosedDocuments: scope.writeClosedDocuments },
        journal,
        ...(mode === "retry" ? { retry: retryValidation(edits) } : {}),
      });
      expect(outcome.stats).toMatchObject({ fixed: 0, rolledBack: true });
    } finally {
      scope.releaseWriteAdmission();
    }

    expect(journal.size()).toBe(1);
    expect(journal.peek()?.[0]?.afterIdentity).toBe(rolledBackIdentity);
    expect(journal.peek()?.[0]?.afterIdentity).not.toBe(firstHistory?.afterIdentity);
    expect((await undo())?.restored).toEqual([A]);
    expect(files.get(A)?.markdown).toBe(BEFORE);
    expect(journal.size()).toBe(0);
  }
});

it("retains uncertain single-file undo failures on top of the stack and forbids stale-identity retries when restoredEdits is missing", async () => {
  // 1) Batch undo rejected -> single-file fallback hits conflict + rollback.failed with empty applied.
  {
    const { files, journal, ports, replacement, undo, write } = diskFixture();
    files.set(A, { identity: "a-after", markdown: AFTER });
    journal.commit([
      {
        path: A,
        before: BEFORE,
        after: AFTER,
        beforeVersion: BEFORE,
        afterVersion: AFTER,
        afterIdentity: "a-after",
        wasOpen: false,
      },
      {
        path: B,
        before: BEFORE,
        after: AFTER,
        beforeVersion: BEFORE,
        afterVersion: AFTER,
        afterIdentity: "older-b",
        wasOpen: false,
      },
    ]);
    write
      .mockImplementationOnce(async () => {
        const restoredA = replacement(A, AFTER);
        return {
          applied: [],
          failure: { path: B, phase: "conflict", code: "target-changed" },
          rollback: { restored: [A], failed: [], restoredEdits: [restoredA] },
        };
      })
      .mockResolvedValueOnce({
        applied: [],
        failure: { path: A, phase: "conflict", code: "target-changed" },
        rollback: { restored: [], failed: [A], restoredEdits: [] },
      })
      .mockResolvedValueOnce({
        applied: [],
        failure: { path: B, phase: "conflict", code: "target-changed" },
        rollback: null,
      });

    expect(await undo()).toMatchObject({ restored: [], conflicts: [B], failed: [A] });
    expect(journal.size()).toBe(1);
    expect(journal.peek()?.map(({ path }) => path)).toEqual([A]);
    expect(ports.markDocumentsChanged).toHaveBeenCalledWith([A]);
  }

  // 2) Identity mode: rollback.restored includes A without valid restoredEdits -> must not retry A with old identity.
  {
    const { files, journal, undo, write } = diskFixture();
    files.set(A, { identity: "a-after", markdown: AFTER });
    journal.commit([
      {
        path: A,
        before: BEFORE,
        after: AFTER,
        beforeVersion: BEFORE,
        afterVersion: AFTER,
        afterIdentity: "a-after",
        wasOpen: false,
      },
      {
        path: B,
        before: BEFORE,
        after: AFTER,
        beforeVersion: BEFORE,
        afterVersion: AFTER,
        afterIdentity: "older-b",
        wasOpen: false,
      },
    ]);
    write
      .mockResolvedValueOnce({
        applied: [],
        failure: { path: B, phase: "conflict", code: "target-changed" },
        rollback: { restored: [A], failed: [], restoredEdits: [] },
      })
      .mockResolvedValueOnce({
        applied: [],
        failure: { path: B, phase: "conflict", code: "target-changed" },
        rollback: null,
      });

    expect(await undo()).toMatchObject({ restored: [], conflicts: [B], failed: [A] });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[0].map(({ path }) => path)).toEqual([B]);
    expect(journal.peek()?.map(({ path }) => path)).toEqual([A]);
  }

  // 3) Undo receipt with mismatched beforeVersion must not count as restored or rebase earlier history.
  {
    const { apply, files, journal, undo, write } = diskFixture();
    expect((await apply(plan(A))).stats.fixed).toBe(1);
    const firstAfterId = journal.peek()?.[0]?.afterIdentity;
    expect(firstAfterId).toBeTruthy();
    expect((await apply(plan(A, "after.md", "third.md"))).stats.fixed).toBe(1);
    write.mockResolvedValueOnce({
      applied: [{ path: A, version: "wrong-version", identity: "replacement-bad" }],
      failure: null,
      rollback: null,
    });

    expect(await undo()).toMatchObject({ restored: [], conflicts: [], failed: [A] });
    expect(journal.size()).toBe(2);
    expect(journal.peek()?.[0]?.path).toBe(A);
    // Retrying with a valid receipt restores batch 2 and rebases batch 1 from firstAfterId (not replacement-bad).
    expect(await undo()).toMatchObject({ restored: [A], conflicts: [], failed: [] });
    expect(journal.size()).toBe(1);
    expect(journal.peek()?.[0]?.afterIdentity).toBe(files.get(A)?.identity);
    expect(journal.peek()?.[0]?.afterIdentity).not.toBe("replacement-bad");
    expect(journal.peek()?.[0]?.afterIdentity).not.toBe(firstAfterId);
    expect(await undo()).toMatchObject({ restored: [A], conflicts: [], failed: [] });
    expect(files.get(A)?.markdown).toBe(BEFORE);
    expect(journal.size()).toBe(0);
  }
});

it("handles mixed retry partial rollback: confirmed A, restored B, uncertain/duplicate/contradictory C, and foreign receipt", async () => {
  const { files, journal, ports, replacement, write } = diskFixture();
  const OPEN_PATH = "/identity-test/open.md";
  const FOREIGN = "/identity-test/foreign.md";
  files.set(A, { identity: "id-a1", markdown: BEFORE });
  files.set(B, { identity: "id-b1", markdown: BEFORE });
  files.set(C, { identity: "id-c1", markdown: BEFORE });

  // Prior history on B that must be rebased to B's restoredEdits identity (never to A's applied identity).
  journal.commit([
    {
      path: B,
      before: "[link](zero.md)",
      after: BEFORE,
      beforeVersion: "[link](zero.md)",
      afterVersion: BEFORE,
      afterIdentity: "id-b1",
      wasOpen: false,
    },
  ]);

  const editA = editWithDigest(A, BEFORE, "before.md", "after.md");
  const editB = editWithDigest(B, BEFORE, "before.md", "after.md");
  const editC = editWithDigest(C, BEFORE, "before.md", "after.md");
  const editOpen = editWithDigest(OPEN_PATH, BEFORE, "before.md", "after.md");
  const edits = [editA, editB, editC, editOpen];
  const applyOpenDocument = vi.fn(async () => "applied" as const);
  const openDoc = { path: OPEN_PATH, markdown: BEFORE, generation: 1, contentRevision: 1 };

  let writtenA!: AppliedWorkspaceTextEdit;
  let restoredB!: AppliedWorkspaceTextEdit;
  write.mockImplementationOnce(async () => {
    writtenA = replacement(A, AFTER);
    restoredB = replacement(B, BEFORE);
    return {
      applied: [
        writtenA,
        { path: C, version: AFTER, identity: "dup-c-1" },
        { path: C, version: AFTER, identity: "dup-c-2" },
        { path: FOREIGN, version: AFTER, identity: "foreign-id" },
      ],
      failure: { path: C, phase: "rename", code: "partial-failure" },
      rollback: {
        restored: [B, C],
        failed: [A, C, FOREIGN],
        restoredEdits: [restoredB],
      },
    };
  });

  const scope = createLinkNativeWriteScope(ports.writeClosedDocuments);
  let outcome;
  try {
    outcome = await applyLinkUpdatePlan({
      plan: planFromEdits(edits),
      ports: {
        ...ports,
        getOpenDocument: () => openDoc,
        applyOpenDocument,
        writeClosedDocuments: scope.writeClosedDocuments,
      },
      journal,
      retry: retryValidation(edits),
    });
  } finally {
    scope.releaseWriteAdmission();
  }

  expect(outcome.stats).toMatchObject({ fixed: 1, rolledBack: true });
  expect(outcome.appliedEditIds).toEqual(new Set([linkUpdateEditKey(editA)]));
  expect(outcome.retryStatuses?.get(linkUpdateEditKey(editB))).toBe("temporary");
  expect(outcome.retryStatuses?.get(linkUpdateEditKey(editC))).toBe("temporary");
  expect(applyOpenDocument).not.toHaveBeenCalled();
  expect(files.get(A)?.markdown).toBe(AFTER);
  expect(files.get(B)?.markdown).toBe(BEFORE);
  expect(files.get(C)?.markdown).toBe(BEFORE);
  // Top journal batch has ONLY A (with before/after identity & version); B's earlier batch rebased to restoredB.
  expect(journal.size()).toBe(2);
  expect(journal.peek()).toEqual([
    expect.objectContaining({
      path: A,
      beforeVersion: BEFORE,
      beforeIdentity: "id-a1",
      afterVersion: writtenA.version,
      afterIdentity: writtenA.identity,
    }),
  ]);
  // Index rescans ONLY request-scoped unrecovered/uncertain paths [A, C] (not restored B, not foreign).
  expect(ports.markDocumentsChanged).toHaveBeenCalledTimes(1);
  expect(ports.markDocumentsChanged).toHaveBeenCalledWith([A, C]);

  // Undoing A pops A, leaving B's earlier batch with B's rebased restored identity.
  const undoScope = createLinkNativeWriteScope(ports.writeClosedDocuments);
  try {
    expect(
      await journal.undoLast({ ...ports, writeClosedDocuments: undoScope.writeClosedDocuments }),
    ).toMatchObject({ restored: [A], conflicts: [], failed: [] });
  } finally {
    undoScope.releaseWriteAdmission();
  }
  expect(journal.peek()?.[0]?.afterIdentity).toBe(restoredB.identity);
});

it("verifies disk identity during no-write compliance and uses the new receipt identity for own writes", async () => {
  // 1) Same-name same-content identity swap prevents retiring a compliant retry without writes.
  {
    const { files, journal, ports, write } = diskFixture();
    files.set(A, { identity: "original-a", markdown: AFTER });
    const edit = editWithDigest(A, BEFORE, "before.md", "after.md");
    let reads = 0;
    const readClosedDocument: LinkUpdateDocumentPorts["readClosedDocument"] = async (source) => {
      reads++;
      if (reads === 2) files.set(A, { identity: "swapped-a", markdown: AFTER });
      return ports.readClosedDocument(source);
    };
    const outcome = await applyLinkUpdatePlan({
      plan: planFromEdits([edit]),
      ports: { ...ports, readClosedDocument },
      journal,
      retry: retryValidation([edit]),
    });
    expect(write).not.toHaveBeenCalled();
    expect(outcome.settleCompliance?.().get(linkUpdateEditKey(edit))).toBe("temporary");
  }

  // 2) Same file has one written link + one compliant link: compliance compares the new receipt identity.
  {
    const { files, journal, ports, write } = diskFixture();
    const initial = "[write](before.md)\n[keep](stay.md)\n";
    files.set(A, { identity: "original-a", markdown: initial });
    const writeEdit = editWithDigest(A, initial, "before.md", "after.md");
    const compliantEdit: LinkUpdateEdit = {
      ...editWithDigest(A, initial, "stay.md", "stay.md"),
      oldAbsolute: "/identity-test/old.md",
      newAbsolute: "/identity-test/stay.md",
    };
    const edits = [writeEdit, compliantEdit];
    const scope = createLinkNativeWriteScope(ports.writeClosedDocuments);
    let outcome;
    try {
      outcome = await applyLinkUpdatePlan({
        plan: planFromEdits(edits),
        ports: { ...ports, writeClosedDocuments: scope.writeClosedDocuments },
        journal,
        retry: retryValidation(edits),
      });
    } finally {
      scope.releaseWriteAdmission();
    }
    expect(write).toHaveBeenCalledTimes(1);
    expect(outcome.stats.fixed).toBe(1);
    expect(files.get(A)?.identity).not.toBe("original-a");
    expect(outcome.settleCompliance?.().get(linkUpdateEditKey(compliantEdit))).toBe("compliant");
  }
});

it("rejects duplicate and missing-identity receipts and releases alias leases on transport exceptions", async () => {
  const { apply, journal, ports, write } = diskFixture();
  // Duplicate receipt for A -> rejected, zero journal.
  write.mockResolvedValueOnce({
    applied: [
      { path: A, version: AFTER, identity: "dup-1" },
      { path: A, version: AFTER, identity: "dup-2" },
    ],
    failure: null,
    rollback: null,
  });
  expect((await apply(plan(A))).failure?.code).toBe("unconfirmed-workspace-write");
  expect(journal.size()).toBe(0);

  // Missing identity when expectedIdentity was sent -> rejected, zero journal.
  write.mockResolvedValueOnce({
    applied: [{ path: A, version: AFTER }],
    failure: null,
    rollback: null,
  });
  expect((await apply(plan(A))).failure?.code).toBe("unconfirmed-workspace-write");
  expect(journal.size()).toBe(0);

  // Transport exception during alias write -> both canonical and alias leases released in finally.
  write.mockRejectedValueOnce(new Error("ipc-exploded"));
  const outcome = await apply(plan(ALIAS));
  expect(outcome.failure).toMatchObject({ phase: "transport", code: "ipc-exploded" });
  expect(lock(A, true)).toBe(true);
  expect(lock(ALIAS, true)).toBe(true);
  expect(ports.markDocumentsChanged).toHaveBeenCalledWith([A]);
});
