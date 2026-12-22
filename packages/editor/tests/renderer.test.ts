import { prepareImageInsertion } from "../src/image-insertion.ts";
import {
  createDocumentState,
  switchEditorModeSafely,
  type DocumentSnapshot,
  type DocumentState,
  type DocumentStateEvent,
  type RendererSyncResult,
} from "@md-editor/core";
import type { Markdown } from "@md-editor/shared";
import { describe, expect, it } from "vitest";
import type {
  CodeMirrorRenderer,
  ExternalEditRequest,
  ExternalEditResult,
} from "../src/renderer/index.ts";
import {
  createRendererTestHarness,
  type RendererTestHarness,
  type RendererTestingProbe,
} from "../src/testing.ts";

interface RendererSetup {
  readonly document: DocumentState;
  readonly harness: RendererTestHarness;
  readonly changes: Array<{
    readonly markdown: Markdown;
    readonly origin: {
      readonly kind: "renderer";
      readonly clientId: string;
      readonly sequence: number;
    };
  }>;
  readonly ready: ExternalEditRequest[];
  readonly cancellations: Array<Extract<ExternalEditResult, { readonly status: "cancelled" }>>;
  readonly events: DocumentStateEvent[];
  readonly syncResults: RendererSyncResult[];
}

function createSetup(
  input: Parameters<typeof createDocumentState>[0] = {},
  options: {
    readonly wireTransitions?: boolean;
    readonly commitLocalChanges?: boolean;
    readonly onCursorLineChange?: (line: number) => void;
  } = {},
): RendererSetup {
  const document = createDocumentState(input);
  const changes: RendererSetup["changes"] = [];
  const ready: ExternalEditRequest[] = [];
  const cancellations: RendererSetup["cancellations"] = [];
  const events: DocumentStateEvent[] = [];
  const syncResults: RendererSyncResult[] = [];
  let renderer: CodeMirrorRenderer | null = null;

  if (options.wireTransitions !== false) {
    document.subscribeTransitions((event) => {
      events.push(event);
      if (renderer === null) {
        throw new Error("Renderer must exist before document transitions are delivered.");
      }
      syncResults.push(renderer.sync(event));
    });
  }

  const harness = createRendererTestHarness({
    initialSnapshot: document.getSnapshot(),
    onCursorLineChange: options.onCursorLineChange,
    onEditorChange(change) {
      changes.push(change);
      if (options.commitLocalChanges === false) {
        return;
      }
      const result = document.applyEditorChange(change.markdown, change.origin);
      if (result.status !== "applied" && result.status !== "noop") {
        throw new Error(`Local editor change did not commit: ${result.status}`);
      }
    },
    onQueuedExternalEditReady(request) {
      ready.push(request);
    },
    onQueuedExternalEditCancelled(result) {
      cancellations.push(result);
    },
  });
  renderer = harness.renderer;

  return { document, harness, changes, ready, cancellations, events, syncResults };
}

function applyExternalEdit(
  setup: RendererSetup,
  markdown: Markdown,
  operationId = "external:1",
  selection: ExternalEditRequest["selection"] = "preserve-offset-clamped",
  signal?: AbortSignal,
): ExternalEditResult {
  const snapshot = setup.document.getSnapshot();
  const request: ExternalEditRequest = {
    operationId,
    markdown,
    expectedGeneration: snapshot.documentGeneration,
    expectedContentRevision: snapshot.contentRevision,
    selection,
    signal,
  };
  const reservation = setup.document.reserveExternalEdit(request);
  expect(reservation.status).toBe("reserved");
  if (reservation.status !== "reserved") {
    throw new Error("Expected an external edit reservation.");
  }

  const result = setup.harness.renderer.applyReservedExternalEdit(request);
  if (result.status === "applied") {
    setup.document.finalizeExternalEdit(reservation.reservation, result.receipt);
  } else if (result.status === "noop") {
    setup.document.releaseExternalEdit(reservation.reservation, "renderer-noop");
  } else if (result.status === "queued-composition") {
    setup.document.releaseExternalEdit(reservation.reservation, "composition-deferred");
  } else {
    setup.document.releaseExternalEdit(reservation.reservation, "renderer-failed");
  }
  return result;
}

function cloneSnapshot(base: DocumentSnapshot, patch: Partial<DocumentSnapshot>): DocumentSnapshot {
  const markdown = patch.markdown ?? base.markdown;
  const savedMarkdown = patch.savedMarkdown ?? base.savedMarkdown;
  return Object.freeze({
    ...base,
    ...patch,
    markdown,
    savedMarkdown,
    isDirty: markdown !== savedMarkdown,
    persistenceStatus: Object.freeze({
      ...(patch.persistenceStatus ?? base.persistenceStatus),
    }),
  });
}

function contentEvent(
  snapshot: DocumentSnapshot,
  renderer: CodeMirrorRenderer,
  sequence: number,
): DocumentStateEvent {
  return Object.freeze({
    snapshot,
    transition: Object.freeze({
      kind: "content" as const,
      origin: Object.freeze({
        kind: "renderer" as const,
        clientId: renderer.clientId,
        sequence,
      }),
      operationId: `cm:${renderer.clientId}:${sequence}`,
      sync: "already-applied" as const,
    }),
  });
}

function documentReplaceEvent(snapshot: DocumentSnapshot): DocumentStateEvent {
  return Object.freeze({
    snapshot,
    transition: Object.freeze({
      kind: "document-replace" as const,
      origin: Object.freeze({ kind: "command" as const, commandId: "file.open" }),
    }),
  });
}

function expectStableIdentity(before: RendererTestingProbe, after: RendererTestingProbe): void {
  expect(after.viewId).toBe(before.viewId);
  expect(after.stateEpochId).toBe(before.stateEpochId);
  expect(after.rootExtensionId).toBe(before.rootExtensionId);
  expect(after.viewCreationCount).toBe(1);
  expect(after.explicitStateCreationCount).toBe(before.explicitStateCreationCount);
}

describe("CodeMirror renderer lifecycle and protocol", () => {
  it("R1 creates and destroys one view exactly once", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    const initial = setup.harness.probe();

    setup.harness.probe();
    setup.harness.renderer.reconcile(setup.document.getSnapshot());
    setup.harness.renderer.setCodeBlockLineNumbers(false);
    setup.harness.renderer.destroy();
    setup.harness.renderer.destroy();

    const final = setup.harness.probe();
    expect(initial.viewCreationCount).toBe(1);
    expect(initial.explicitStateCreationCount).toBe(1);
    expect(final.viewCreationCount).toBe(1);
    expect(final.viewDestructionCount).toBe(1);
    expect(final.destroyed).toBe(true);
  });

  it("R2 keeps root history while reconfiguring only mode and code-block line-number compartments", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.replaceAsUser("alpha beta\n");
    setup.harness.setSelection(2, 7);
    setup.harness.setScrollTop(96);
    const before = setup.harness.probe();

    const result = switchEditorModeSafely(setup.document, "source", {
      operationId: "mode:r2",
      renderer: setup.harness.renderer,
    });
    expect(result.ok).toBe(true);
    expect(setup.harness.renderer.setCodeBlockLineNumbers(true)).toEqual({ status: "applied" });

    const after = setup.harness.probe();
    expectStableIdentity(before, after);
    expect(after.mode).toBe("source");
    expect(after.wysiwygProjection).toMatchObject({
      mode: "source",
      activeSyntaxIds: [],
      selectedAtomIds: [],
      protectedRanges: [],
      layoutDecorationCount: 0,
      atomicRangeCount: 0,
    });
    expect(after.undoDepth).toBe(before.undoDepth);
    expect(after.selectionAnchor).toBe(before.selectionAnchor);
    expect(after.selectionHead).toBe(before.selectionHead);
    expect(after.scrollTop).toBe(before.scrollTop);
    expect(after.codeBlockLineNumbers).toBe(true);
    expect(after.modeTransactionCount).toBe(1);
    expect(after.codeBlockLineNumberTransactionCount).toBe(1);
  });

  it("R2a enables parser-backed default atoms in the production root extension", () => {
    const markdown = "Setext\n=======\n\nhttps://example.com\n\n[^note]\n";
    const setup = createSetup({ markdown });
    const probe = setup.harness.probe();

    expect(probe.markdown).toBe(markdown);
    // 夹具为 Setext 标题 + 裸 URL + 脚注：裸 URL 改为普通文本后不再是原子 ⇒ 3 → 2
    expect(probe.wysiwygProjection).toMatchObject({
      mode: "wysiwyg",
      // 裸 URL 现在也会产出链接装饰（<a href> + .cm-md-link）⇒ 装饰数 2 → 3；
      // 它**不是**原子（原子数保持 2：Setext + 脚注）
      layoutDecorationCount: 3,
      atomicRangeCount: 2,
    });
    expect(probe.wysiwygProjection.protectedRanges).toHaveLength(2);
  });

  it("R3 publishes one local origin and acknowledges it without an echo transaction", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.replaceAsUser("alpha beta\n");

    expect(setup.changes).toHaveLength(1);
    expect(setup.changes[0]?.origin).toEqual({
      kind: "renderer",
      clientId: setup.harness.renderer.clientId,
      sequence: 1,
    });
    expect(setup.syncResults.at(-1)).toEqual({ status: "acknowledged", transactionCount: 0 });
    expect(setup.harness.probe()).toMatchObject({
      documentTransactionCount: 1,
      highestPublishedRendererSequence: 1,
      lastAcknowledgedRendererSequence: 1,
    });
  });

  it("R4 rejects future acknowledgements and never regresses on duplicates", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.replaceAsUser("alpha beta\n");
    const committedEvent = setup.events.at(-1);
    if (!committedEvent) {
      throw new Error("Expected the committed local event.");
    }
    const before = setup.harness.probe();

    expect(setup.harness.renderer.sync(committedEvent)).toEqual({
      status: "duplicate",
      transactionCount: 0,
    });

    const futureSnapshot = cloneSnapshot(setup.document.getSnapshot(), {
      stateRevision: setup.document.getSnapshot().stateRevision + 1,
      contentRevision: setup.document.getSnapshot().contentRevision + 1,
    });
    expect(
      setup.harness.renderer.sync(contentEvent(futureSnapshot, setup.harness.renderer, 99)),
    ).toEqual({
      status: "reconcile-required",
      expectedStateRevision: before.stateRevision + 1,
      receivedStateRevision: futureSnapshot.stateRevision,
    });
    expect(setup.harness.probe().documentTransactionCount).toBe(before.documentTransactionCount);
  });

  it("R5 applies one reserved external transaction with clamped selection and no callback", () => {
    const setup = createSetup({ markdown: "abcdef\n" });
    setup.harness.setSelection(5, 2);
    const result = applyExternalEdit(setup, "xyz\n", "external:r5");

    expect(result.status).toBe("applied");
    expect(setup.changes).toHaveLength(0);
    expect(setup.syncResults.at(-1)).toEqual({ status: "acknowledged", transactionCount: 0 });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "xyz\n",
      selectionAnchor: 4,
      selectionHead: 2,
      externalEditTransactionCount: 1,
      documentTransactionCount: 1,
      undoDepth: 1,
    });
  });

  it("R5a authorizes external replacement across protected default atoms", () => {
    const initial = "<https://example.com>\n";
    const setup = createSetup({ markdown: initial });
    setup.harness.setSelection(4, 4);

    const result = applyExternalEdit(setup, "replacement\n", "external:r5a");

    expect(result.status).toBe("applied");
    expect(setup.harness.probe()).toMatchObject({
      markdown: "replacement\n",
      externalEditTransactionCount: 1,
      documentTransactionCount: 1,
      undoDepth: 1,
    });
  });

  it("R6 isolates an external whole-document edit between adjacent user undo steps", () => {
    const setup = createSetup({ markdown: "A\n" });
    setup.harness.replaceAsUser("B\n");
    expect(applyExternalEdit(setup, "C\n", "external:r6").status).toBe("applied");
    setup.harness.replaceAsUser("D\n");
    expect(setup.harness.probe().undoDepth).toBe(3);

    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("C\n");
    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("B\n");
    expect(setup.harness.redo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("C\n");
  });

  it("R7 treats a valid same-text external request as a protocol no-op", () => {
    const setup = createSetup({ markdown: "same\n" });
    const before = setup.harness.probe();
    expect(applyExternalEdit(setup, "same\r\n", "external:r7")).toEqual({ status: "noop" });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "same\n",
      documentTransactionCount: before.documentTransactionCount,
      undoDepth: before.undoDepth,
    });
  });

  it("R8 replaces a document generation with one fresh state on the same view", () => {
    const setup = createSetup({ markdown: "old\n" });
    setup.harness.replaceAsUser("old changed\n");
    setup.harness.setSelection(4, 1);
    setup.harness.setScrollTop(240);
    expect(setup.harness.renderer.setCodeBlockLineNumbers(true)).toEqual({ status: "applied" });
    const before = setup.harness.probe();

    const result = setup.document.replaceDocument(
      { markdown: "new\n", savedMarkdown: "new\n", filePath: "/new.md", mode: "source" },
      { kind: "command", commandId: "file.open" },
    );
    expect(result.status).toBe("applied");

    const after = setup.harness.probe();
    expect(after.viewId).toBe(before.viewId);
    expect(after.stateEpochId).not.toBe(before.stateEpochId);
    expect(after.stateReplacementCount).toBe(1);
    expect(after.explicitStateCreationCount).toBe(2);
    expect(after.undoDepth).toBe(0);
    expect(after.redoDepth).toBe(0);
    expect(after.selectionAnchor).toBe(0);
    expect(after.selectionHead).toBe(0);
    expect(after.scrollTop).toBe(0);
    expect(after.mode).toBe("source");
    expect(after.codeBlockLineNumbers).toBe(true);
    expect(setup.changes).toHaveLength(1);
  });

  it("R9 rejects old generations and accepts a skipped authoritative boundary", () => {
    const setup = createSetup(
      { markdown: "one\n" },
      { wireTransitions: false, commitLocalChanges: false },
    );
    const initial = setup.document.getSnapshot();
    const oldSnapshot = cloneSnapshot(initial, { documentGeneration: 0 });
    expect(setup.harness.renderer.sync(documentReplaceEvent(oldSnapshot))).toEqual({
      status: "stale-generation",
      rendererGeneration: 1,
      eventGeneration: 0,
    });

    setup.harness.startComposition();
    expect(applyExternalEdit(setup, "queued\n", "external:r9").status).toBe("queued-composition");
    const skipped = cloneSnapshot(initial, {
      markdown: "three\n",
      savedMarkdown: "three\n",
      mode: "source",
      documentGeneration: 3,
      stateRevision: 1,
      contentRevision: 0,
    });
    expect(setup.harness.renderer.sync(documentReplaceEvent(skipped))).toEqual({
      status: "applied",
      transactionCount: 1,
    });
    expect(setup.cancellations).toEqual([{ status: "cancelled", reason: "document-replaced" }]);
    expect(setup.harness.probe()).toMatchObject({
      documentGeneration: 3,
      markdown: "three\n",
      queuedExternalEditOperationId: null,
      wysiwygProjection: { compositionGuardRanges: [] },
    });
  });

  it("clears DOM selection and resets observer state on document boundary replacement", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    expect(setup.harness.clearDomSelectionCount()).toBe(0);

    const nextDoc = cloneSnapshot(setup.document.getSnapshot(), {
      markdown: "beta\n",
      savedMarkdown: "beta\n",
      mode: "wysiwyg",
      documentGeneration: 2,
      stateRevision: 1,
      contentRevision: 0,
    });

    expect(setup.harness.renderer.sync(documentReplaceEvent(nextDoc))).toEqual({
      status: "applied",
      transactionCount: 1,
    });
    expect(setup.harness.clearDomSelectionCount()).toBe(1);
    expect(setup.harness.probe()).toMatchObject({
      documentGeneration: 2,
      markdown: "beta\n",
      selectionAnchor: 0,
      selectionHead: 0,
    });
  });

  it("R10 switches mode atomically without changing document-owned view state", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.replaceAsUser("alpha beta\n");
    setup.harness.setSelection(3, 8);
    setup.harness.setScrollTop(180);
    const before = setup.harness.probe();
    const changeCount = setup.changes.length;

    expect(
      switchEditorModeSafely(setup.document, "source", {
        operationId: "mode:r10",
        renderer: setup.harness.renderer,
      }).ok,
    ).toBe(true);
    const after = setup.harness.probe();

    expectStableIdentity(before, after);
    expect(after.markdown).toBe(before.markdown);
    expect(after.selectionAnchor).toBe(before.selectionAnchor);
    expect(after.selectionHead).toBe(before.selectionHead);
    expect(after.scrollTop).toBe(before.scrollTop);
    expect(after.undoDepth).toBe(before.undoDepth);
    expect(after.redoDepth).toBe(before.redoDepth);
    expect(after.mode).toBe("source");
    expect(after.modeTransactionCount).toBe(before.modeTransactionCount + 1);
    expect(setup.changes).toHaveLength(changeCount);
    expect(setup.syncResults.at(-1)).toEqual({ status: "acknowledged", transactionCount: 0 });
  });

  it("R11 survives 50 mode switches and code-block line-number toggles without state replacement", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.replaceAsUser("alpha beta\n");
    setup.harness.setSelection(4, 7);
    const before = setup.harness.probe();

    for (let index = 0; index < 50; index += 1) {
      const mode = index % 2 === 0 ? "source" : "wysiwyg";
      const result = switchEditorModeSafely(setup.document, mode, {
        operationId: `mode:r11:${index}`,
        renderer: setup.harness.renderer,
      });
      expect(result.ok).toBe(true);
    }
    expect(setup.harness.renderer.setCodeBlockLineNumbers(true)).toEqual({ status: "applied" });
    expect(setup.harness.renderer.setCodeBlockLineNumbers(false)).toEqual({ status: "applied" });

    const after = setup.harness.probe();
    expectStableIdentity(before, after);
    expect(after.markdown).toBe(before.markdown);
    expect(after.selectionAnchor).toBe(before.selectionAnchor);
    expect(after.selectionHead).toBe(before.selectionHead);
    expect(after.undoDepth).toBe(before.undoDepth);
    expect(after.stateRevision).toBe(before.stateRevision + 50);
    expect(after.modeTransactionCount).toBe(50);
    expect(after.codeBlockLineNumberTransactionCount).toBe(2);
    expect(after.pendingModeOperationId).toBeNull();
    expect(after.wysiwygProjection.mode).toBe("wysiwyg");
  });

  it("R11a preserves every selection range and direction across mode switches", () => {
    const setup = createSetup({ markdown: "alpha beta gamma delta\n" });
    setup.harness.setSelections([
      { anchor: 5, head: 1 },
      { anchor: 8, head: 12 },
      { anchor: 20, head: 16 },
    ]);
    const before = setup.harness.probe();

    expect(before.selectionRanges).toEqual([
      { anchor: 5, head: 1 },
      { anchor: 8, head: 12 },
      { anchor: 20, head: 16 },
    ]);
    expect(before.selectionRangeCount).toBe(3);

    for (let index = 0; index < 50; index += 1) {
      const mode = index % 2 === 0 ? "source" : "wysiwyg";
      const result = switchEditorModeSafely(setup.document, mode, {
        operationId: `mode:r11a:${index}`,
        renderer: setup.harness.renderer,
      });
      expect(result.ok).toBe(true);
    }

    const after = setup.harness.probe();
    expectStableIdentity(before, after);
    expect(after.selectionRanges).toEqual(before.selectionRanges);
    expect(after.selectionRangeCount).toBe(3);
    expect(after.undoDepth).toBe(before.undoDepth);
    expect(after.scrollTop).toBe(before.scrollTop);
  });

  it("R11b switches mode cleanly when an AI suggestion is active, clearing the suggestion and succeeding", () => {
    const setup = createSetup({ markdown: "alpha beta\n" });
    setup.harness.renderer.showSuggestion({
      items: [{ from: 5, to: 5, text: "gamma " }],
      activeIndex: 0,
      from: 5,
      to: 5,
      text: "gamma ",
    });
    expect(setup.harness.renderer.getSuggestion()).not.toBeNull();

    const result = switchEditorModeSafely(setup.document, "source", {
      operationId: "mode:r11b:1",
      renderer: setup.harness.renderer,
    });
    expect(result.ok).toBe(true);
    expect(setup.harness.renderer.getSuggestion()).toBeNull();

    // 再次从 source 模式切回 wysiwyg 模式，验证切换流畅且建议依然为 null
    const switchBack = switchEditorModeSafely(setup.document, "wysiwyg", {
      operationId: "mode:r11b:2",
      renderer: setup.harness.renderer,
    });
    expect(switchBack.ok).toBe(true);
    expect(setup.document.getSnapshot().mode).toBe("wysiwyg");
    expect(setup.harness.renderer.getSuggestion()).toBeNull();
  });

  it("R12 acknowledges metadata and persistence events without CM transactions", () => {
    const setup = createSetup({ markdown: "alpha\n", savedMarkdown: "older\n" });
    const before = setup.harness.probe();

    const pathResult = setup.document.setDocumentPath({
      filePath: "/alpha.md",
      expectedGeneration: setup.document.getSnapshot().documentGeneration,
      expectedStateRevision: setup.document.getSnapshot().stateRevision,
      origin: { kind: "command", commandId: "file.rename" },
    });
    expect(pathResult.status).toBe("applied");

    const saved = setup.document.beginSave({ kind: "current-path", path: "/alpha.md" });
    expect(
      setup.document.settleSave(saved, {
        status: "succeeded",
        commit: "committed",
        filePath: "/alpha.md",
        version: "sha256:alpha",
        warnings: [],
      }).status,
    ).toBe("applied");

    setup.harness.replaceAsUser("alpha changed\n");
    const uncertain = setup.document.beginSave({ kind: "current-path", path: "/alpha.md" });
    expect(
      setup.document.settleSave(uncertain, {
        status: "indeterminate",
        commit: "unknown",
        candidatePath: "/alpha.md",
        errorCode: "TIMEOUT",
        verificationRequired: true,
      }).status,
    ).toBe("verification-required");

    expect(setup.syncResults.filter((result) => result.status === "acknowledged")).toHaveLength(4);
    expect(setup.harness.probe()).toMatchObject({
      documentTransactionCount: before.documentTransactionCount + 1,
      persistenceStatus: "verification-required",
    });
  });

  it("R13 keeps one IME request, lets local composition win, and applies unchanged work once", () => {
    const unchanged = createSetup({ markdown: "alpha\n" });
    const beforeComposition = unchanged.harness.probe();
    unchanged.harness.startComposition();
    expect(unchanged.harness.probe()).toMatchObject({
      undoDepth: beforeComposition.undoDepth,
      wysiwygProjection: { compositionGuardRanges: [{ from: 0, to: 0 }] },
    });
    expect(applyExternalEdit(unchanged, "first\n", "ime:first").status).toBe("queued-composition");
    expect(applyExternalEdit(unchanged, "second\n", "ime:second").status).toBe(
      "queued-composition",
    );
    expect(unchanged.cancellations).toEqual([{ status: "cancelled", reason: "superseded" }]);
    unchanged.harness.endComposition();
    expect(unchanged.harness.probe().wysiwygProjection.compositionGuardRanges).toEqual([]);
    expect(unchanged.ready.map((request) => request.operationId)).toEqual(["ime:second"]);
    expect(applyExternalEdit(unchanged, "second\n", "ime:second").status).toBe("applied");
    expect(unchanged.harness.probe()).toMatchObject({
      markdown: "second\n",
      externalEditTransactionCount: 1,
      undoDepth: 1,
    });

    const changed = createSetup({ markdown: "alpha\n" });
    changed.harness.startComposition();
    const request: ExternalEditRequest = {
      operationId: "ime:stale",
      markdown: "external\n",
      expectedGeneration: 1,
      expectedContentRevision: 0,
      selection: "preserve-offset-clamped",
    };
    const reservation = changed.document.reserveExternalEdit(request);
    expect(reservation.status).toBe("reserved");
    if (reservation.status !== "reserved") {
      throw new Error("Expected the IME reservation.");
    }
    expect(changed.harness.renderer.applyReservedExternalEdit(request).status).toBe(
      "queued-composition",
    );
    changed.document.releaseExternalEdit(reservation.reservation, "composition-deferred");
    changed.harness.replaceAsUser("用户输入\n");
    changed.harness.endComposition();
    expect(
      changed.document.reserveExternalEdit(changed.ready[0] as ExternalEditRequest),
    ).toMatchObject({
      status: "stale",
      actualGeneration: 1,
      actualContentRevision: 1,
    });
    expect(changed.harness.probe().markdown).toBe("用户输入\n");
  });

  it("cancels a disabled plugin edit deferred during composition without changing content or history", () => {
    const setup = createSetup({ markdown: "original\n" });
    const abort = new AbortController();
    setup.harness.startComposition();
    expect(applyExternalEdit(setup, "plugin\n", "plugin:queued", "end", abort.signal).status).toBe(
      "queued-composition",
    );
    abort.abort();
    setup.harness.endComposition();
    const deferred = setup.ready[0];
    expect(deferred?.signal).toBe(abort.signal);
    expect(setup.harness.renderer.applyReservedExternalEdit(deferred!)).toEqual({
      status: "cancelled",
      reason: "aborted",
    });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "original\n",
      undoDepth: 0,
      externalEditTransactionCount: 0,
    });
  });

  it("places a plugin template cursor at the end and preserves one undo step", () => {
    const setup = createSetup({ markdown: "original\n" });
    expect(applyExternalEdit(setup, "template\n", "plugin:insert", "end").status).toBe("applied");
    expect(setup.harness.renderer.getSelectionSnapshot().head).toBe("template\n".length);
    expect(setup.harness.probe().undoDepth).toBe(1);
    expect(setup.harness.renderer.undo()).toBe(true);
    expect(setup.document.getSnapshot().markdown).toBe("original\n");
  });

  it("R14 cancels queued composition work on boundary replacement and destruction", () => {
    const replaced = createSetup({ markdown: "alpha\n" });
    replaced.harness.startComposition();
    expect(applyExternalEdit(replaced, "queued\n", "ime:boundary").status).toBe(
      "queued-composition",
    );
    replaced.document.replaceDocument(
      { markdown: "new document\n" },
      { kind: "command", commandId: "file.open" },
    );
    replaced.harness.endComposition();
    expect(replaced.cancellations).toEqual([{ status: "cancelled", reason: "document-replaced" }]);
    expect(replaced.ready).toHaveLength(0);

    const destroyed = createSetup({ markdown: "alpha\n" });
    destroyed.harness.startComposition();
    expect(applyExternalEdit(destroyed, "queued\n", "ime:destroy").status).toBe(
      "queued-composition",
    );
    destroyed.harness.renderer.destroy();
    destroyed.harness.endComposition();
    expect(destroyed.cancellations).toEqual([{ status: "cancelled", reason: "destroyed" }]);
    expect(destroyed.ready).toHaveLength(0);
  });

  it("R21 向宿主暴露组合输入状态，供 iOS 壳子推迟视口重排与桥接上报", () => {
    const setup = createSetup({ markdown: "拼字\n" });

    expect(setup.harness.renderer.isComposing).toBe(false);

    setup.harness.startComposition();
    expect(setup.harness.renderer.isComposing).toBe(true);

    setup.harness.endComposition();
    expect(setup.harness.renderer.isComposing).toBe(false);
  });

  it("R15 normalizes initial, local, and external Markdown to LF", () => {
    const setup = createSetup({ markdown: "one\r\ntwo\rthree\r\n" });
    expect(setup.harness.probe().markdown).toBe("one\ntwo\nthree\n");
    setup.harness.replaceAsUser("local\rchange\r\n");
    expect(setup.changes.at(-1)?.markdown).toBe("local\nchange\n");
    expect(applyExternalEdit(setup, "external\r\nchange\r", "external:r15").status).toBe("applied");
    expect(setup.harness.probe().markdown).toBe("external\nchange\n");
    expect(setup.harness.probe().markdown).not.toContain("\r");
  });

  it("R16 exposes every sync and reconciliation result without implicit state reads", () => {
    const setup = createSetup(
      { markdown: "alpha\n" },
      { wireTransitions: false, commitLocalChanges: false },
    );
    const base = setup.document.getSnapshot();

    expect(
      setup.harness.renderer.sync(
        Object.freeze({
          snapshot: base,
          transition: Object.freeze({ kind: "metadata" as const, fields: ["filePath"] as const }),
        }),
      ),
    ).toEqual({ status: "duplicate", transactionCount: 0 });

    const gap = cloneSnapshot(base, { stateRevision: 2 });
    expect(
      setup.harness.renderer.sync(
        Object.freeze({
          snapshot: gap,
          transition: Object.freeze({ kind: "metadata" as const, fields: ["filePath"] as const }),
        }),
      ),
    ).toEqual({
      status: "reconcile-required",
      expectedStateRevision: 1,
      receivedStateRevision: 2,
    });
    expect(setup.harness.renderer.reconcile(gap)).toEqual({
      status: "reconciled",
      strategy: "revision-only",
    });

    const divergent = cloneSnapshot(gap, {
      markdown: "authoritative\n",
      stateRevision: 3,
      contentRevision: 1,
    });
    expect(setup.harness.renderer.reconcile(divergent)).toEqual({
      status: "reconciled",
      strategy: "isolated-transaction",
    });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "authoritative\n",
      reconciliationTransactionCount: 1,
      stateReplacementCount: 0,
    });

    const newer = cloneSnapshot(divergent, {
      markdown: "next document\n",
      savedMarkdown: "next document\n",
      documentGeneration: 2,
      stateRevision: 4,
      contentRevision: 0,
    });
    expect(setup.harness.renderer.reconcile(newer)).toEqual({
      status: "reconciled",
      strategy: "document-boundary",
    });
    expect(setup.harness.probe().stateReplacementCount).toBe(1);
    expect(setup.harness.renderer.reconcile(divergent)).toEqual({
      status: "stale-generation",
      rendererGeneration: 2,
      eventGeneration: 1,
    });
  });

  it("R16a authorizes authoritative reconciliation across protected default atoms", () => {
    const setup = createSetup(
      { markdown: "[^note]\n" },
      { wireTransitions: false, commitLocalChanges: false },
    );
    const base = setup.document.getSnapshot();
    const authoritative = cloneSnapshot(base, {
      markdown: "authoritative\n",
      stateRevision: base.stateRevision + 1,
      contentRevision: base.contentRevision + 1,
    });

    expect(setup.harness.renderer.reconcile(authoritative)).toEqual({
      status: "reconciled",
      strategy: "isolated-transaction",
    });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "authoritative\n",
      reconciliationTransactionCount: 1,
      documentTransactionCount: 1,
      undoDepth: 0,
    });
  });

  it("R17 explicitly resets boundary selection and scroll after setState", () => {
    const setup = createSetup({ markdown: "line 1\nline 2\nline 3\n" });
    setup.harness.setSelection(10, 15);
    setup.harness.setScrollTop(512);
    const before = setup.harness.probe();

    setup.document.replaceDocument(
      { markdown: "replacement\n", mode: "wysiwyg" },
      { kind: "command", commandId: "file.open" },
    );
    const after = setup.harness.probe();

    expect(after.viewId).toBe(before.viewId);
    expect(after.stateReplacementCount).toBe(before.stateReplacementCount + 1);
    expect(after.selectionAnchor).toBe(0);
    expect(after.selectionHead).toBe(0);
    expect(after.scrollTop).toBe(0);
    expect(after.wysiwyg.fullIndexBuildCount).toBe(before.wysiwyg.fullIndexBuildCount + 1);
    expect(after.wysiwyg.layoutDecorationReplaceCount).toBe(
      before.wysiwyg.layoutDecorationReplaceCount + 1,
    );
    expect(after.wysiwygProjection.rangeIndexVersion).toBe(1);
  });

  it("R17c preserves the viewport for a declared same-document reload of a LONG document", () => {
    // 覆盖后评审 HIGH-1/MED-1，并改为**显式身份声明**（architect 终审驱动项 ①）：
    // 长文档夹具仍保留（>5120 字符），用于证明身份声明与文档长度无关。
    const body = Array.from({ length: 900 }, (_u, i) => "line " + i).join("\n") + "\n";
    expect(body.length, "夹具必须超过 5120 字符才具判别力").toBeGreaterThan(5120);
    const setup = createSetup({ markdown: body, filePath: "/doc.md" });
    setup.harness.setScrollTop(512);
    const before = setup.harness.probe();

    setup.document.replaceDocument(
      { markdown: body + "\n", filePath: "/doc.md", mode: "wysiwyg", replaceIntent: "same" },
      { kind: "command", commandId: "file.save" },
    );
    const after = setup.harness.probe();

    expect(after.stateReplacementCount).toBe(before.stateReplacementCount + 1);
    expect(after.scrollTop, "声明为同一文档的重装载必须保留视口").toBe(512);
  });

  it("R17d 声明的身份是唯一判据：路径不同但声明 same 仍保留视口（渲染层不看路径）", () => {
    // code-reviewer 复审 LOW-2：原 R17d 断言「不同路径 ⇒ 归零」，但渲染层已不再读路径，
    // 该断言退化为与 R17e 相同的 fail-safe 用例、不再有判别力。改为**反证**：
    // 路径不同（/a.md → /b.md）却声明 same ⇒ 视口仍保留 ⇒ 证明身份只来自宿主声明。
    const body = Array.from({ length: 900 }, (_u, i) => "line " + i).join("\n") + "\n";
    const setup = createSetup({ markdown: body, filePath: "/a.md" });
    setup.harness.setScrollTop(512);

    setup.document.replaceDocument(
      { markdown: body, filePath: "/b.md", mode: "wysiwyg", replaceIntent: "same" },
      { kind: "command", commandId: "file.open" },
    );

    expect(setup.harness.probe().scrollTop, "声明为同一文档 ⇒ 保留视口（与路径无关）").toBe(512);
  });

  it("R17g 同一文档重装载连光标一起保留；换文档仍归零", () => {
    // code-reviewer 复审 MEDIUM-3：此前只保留了视口，选区仍被复位到 0
    // ⇒ 光标落在视口之外，下一次按键会把视口拽回顶部（等于没修）。
    const body = Array.from({ length: 900 }, (_u, i) => "line " + i).join("\n") + "\n";
    const setup = createSetup({ markdown: body, filePath: "/doc.md" });
    setup.harness.setSelection(400, 400);

    setup.document.replaceDocument(
      { markdown: body, filePath: "/doc.md", mode: "wysiwyg", replaceIntent: "same" },
      { kind: "command", commandId: "file.save" },
    );
    expect(setup.harness.probe().selectionHead, "同一文档重装载保留光标").toBe(400);

    setup.document.replaceDocument(
      { markdown: "other\n", mode: "wysiwyg" },
      { kind: "command", commandId: "file.open" },
    );
    expect(setup.harness.probe().selectionHead, "换文档仍归零").toBe(0);
  });

  it("R17b preserves the viewport when the SAME document is re-loaded with a trivial difference", () => {
    // S7：同一文档重装载（保存往返/外部改动/快照重发）不得把正在阅读的用户弹回顶部。
    // 判据 = **宿主的显式声明**（本用例故意不传 filePath：证明判据不再依赖路径/内容前缀）。
    const source = `${Array.from({ length: 40 }, (_u, i) => `line ${i}`).join("\n")}\n`;
    const setup = createSetup({ markdown: source });
    setup.harness.setScrollTop(512);
    const before = setup.harness.probe();

    setup.document.replaceDocument(
      { markdown: `${source}\n`, mode: "wysiwyg", replaceIntent: "same" },
      { kind: "command", commandId: "file.save" },
    );
    const after = setup.harness.probe();

    expect(after.stateReplacementCount, "仍是一次完整重装载").toBe(
      before.stateReplacementCount + 1,
    );
    expect(after.scrollTop, "同一文档重装载必须保留视口").toBe(512);
  });

  it("R17e resets the viewport when the host does NOT declare identity (no inference)", () => {
    // architect 终审驱动项 ①：以前「同路径」会被自动判为同一文档（旧式 pathKnown
    // 分支会保留视口，故本用例在改动前为**红**）；现在身份只认宿主声明，
    // 未声明 ⇒ 归零（fail-safe：宁可归零，也不保留错位的阅读位置）。
    const body = Array.from({ length: 900 }, (_u, i) => "line " + i).join("\n") + "\n";
    const setup = createSetup({ markdown: body, filePath: "/doc.md" });
    setup.harness.setScrollTop(512);

    setup.document.replaceDocument(
      { markdown: body + "\n", filePath: "/doc.md", mode: "wysiwyg" },
      { kind: "command", commandId: "file.save" },
    );

    expect(setup.harness.probe().scrollTop, "未声明身份必须归零（不推断）").toBe(0);
  });

  it("R17f resets the viewport when identical content is declared a DIFFERENT document", () => {
    // 旧前缀启发式的漏洞（architect 终审边缘情形）：模板复制出的新文档内容与被替换文档
    // **完全一致** ⇒ 旧式 sharesLongPrefix 会判为同一文档并保留视口（本用例在改动前为**红**）。
    const body = Array.from({ length: 900 }, (_u, i) => "line " + i).join("\n") + "\n";
    const setup = createSetup({ markdown: body });
    setup.harness.setScrollTop(512);

    setup.document.replaceDocument(
      { markdown: body, mode: "wysiwyg", replaceIntent: "different" },
      { kind: "command", commandId: "file.open" },
    );

    expect(setup.harness.probe().scrollTop, "声明为换文档就必须归零").toBe(0);
  });

  it("R20 视图轴（专注/打字机）跨文档边界继承：与文档轴正交，不随换文档重置", () => {
    // S1(b)/MED-4 根因：文档边界重建 EditorState 时，视图轴开关若归默认值，
    // ① 用户的视图偏好会被静默关掉；② 宿主原生菜单镜像（只记「最近一次请求」）会与真实状态发散。
    const setup = createSetup({ markdown: "line 1\nline 2\nline 3\n" });
    expect(setup.harness.renderer.toggleFocusMode(), "开启专注").toBe(true);
    expect(setup.harness.renderer.toggleTypewriterMode(), "叠加打字机（视图轴可叠加）").toBe(true);

    setup.document.replaceDocument(
      { markdown: "另一个文档\n", mode: "wysiwyg", replaceIntent: "different" },
      { kind: "command", commandId: "file.open" },
    );

    expect(setup.harness.renderer.getViewModeState(), "换文档后视图轴必须继承").toEqual({
      focus: true,
      typewriter: true,
    });
  });

  it("R20b 视图轴默认关闭；同一文档重装载同样继承，且文档轴（mode）仍由快照决定", () => {
    const setup = createSetup({ markdown: "line 1\n" });
    expect(setup.harness.renderer.getViewModeState(), "默认两轴均关").toEqual({
      focus: false,
      typewriter: false,
    });

    expect(setup.harness.renderer.toggleFocusMode()).toBe(true);
    setup.document.replaceDocument(
      { markdown: "line 1\n", mode: "wysiwyg", replaceIntent: "same" },
      { kind: "command", commandId: "file.save" },
    );

    expect(setup.harness.renderer.getViewModeState().focus, "同文档重装载也继承视图轴").toBe(true);
    expect(setup.harness.renderer.getViewModeState().typewriter, "未开启的轴不凭空打开").toBe(
      false,
    );
  });

  it("R18 restores focus-owned scroll after a hidden host is revealed", () => {
    const setup = createSetup({ markdown: "line 1\nline 2\nline 3\n" });
    setup.harness.focus();
    setup.harness.setScrollTop(320);
    const before = setup.harness.probe();

    setup.harness.renderer.setHostVisibility(true);
    setup.harness.setScrollTop(640);
    setup.harness.renderer.setHostVisibility(false);

    const after = setup.harness.probe();
    expectStableIdentity(before, after);
    expect(after.focused).toBe(true);
    expect(after.scrollTop).toBe(320);
    expect(after.measureRequestCount).toBe(before.measureRequestCount + 1);

    setup.harness.renderer.setHostVisibility(false);
    expect(setup.harness.probe().measureRequestCount).toBe(after.measureRequestCount);
  });

  it("R19 scrolls to the requested line, positions the cursor at line start, and notifies onCursorLineChange", () => {
    const cursorLines: number[] = [];
    const setup = createSetup(
      { markdown: "# Title\n\nParagraph 1\n\n## Section 2\n\nParagraph 2\n" },
      {
        onCursorLineChange: (line) => cursorLines.push(line),
      },
    );

    // Line 5 is "## Section 2"
    const success = setup.harness.renderer.scrollToLine(5);
    expect(success).toBe(true);

    const probe = setup.harness.probe();
    // Line 1: "# Title\n" (8 chars)
    // Line 2: "\n" (1 char)
    // Line 3: "Paragraph 1\n" (12 chars)
    // Line 4: "\n" (1 char)
    // Line 5 starts at offset 22
    expect(probe.selectionHead).toBe(22);
    expect(probe.selectionAnchor).toBe(22);
    expect(probe.focused).toBe(true);
    expect(cursorLines).toContain(5);

    // Out-of-bounds line is safely clamped to last line (line 7)
    const clampedSuccess = setup.harness.renderer.scrollToLine(999);
    expect(clampedSuccess).toBe(true);
    expect(setup.harness.probe().selectionHead).toBe(48);
  });
});

describe("CodeMirror renderer failure recovery", () => {
  it("rolls a mode transaction back only with its exact receipt", () => {
    const setup = createSetup(
      { markdown: "alpha\n" },
      { wireTransitions: false, commitLocalChanges: false },
    );
    const snapshot = setup.document.getSnapshot();
    const applied = setup.harness.renderer.applyMode({
      operationId: "mode:rollback",
      mode: "source",
      expectedGeneration: snapshot.documentGeneration,
      expectedStateRevision: snapshot.stateRevision,
    });
    expect(applied.status).toBe("applied");
    if (applied.status !== "applied") {
      throw new Error("Expected the mode receipt.");
    }
    setup.harness.renderer.rollbackMode(applied.receipt);
    expect(setup.harness.probe()).toMatchObject({
      mode: "wysiwyg",
      modeTransactionCount: 2,
      pendingModeOperationId: null,
    });
    expect(() => setup.harness.renderer.rollbackMode(applied.receipt)).toThrow(
      "Mode rollback receipt is stale",
    );
  });
});

function prepare(setup: RendererSetup) {
  return prepareImageInsertion(setup.document, setup.harness.renderer, (request) => {
    const reservation = setup.document.reserveExternalEdit(request);
    if (reservation.status !== "reserved") return reservation;
    const result = setup.harness.renderer.applyReservedExternalEdit(request);
    if (result.status === "applied") {
      return {
        status: "applied",
        receipt: setup.document.finalizeExternalEdit(reservation.reservation, result.receipt),
      };
    }
    setup.document.releaseExternalEdit(
      reservation.reservation,
      result.status === "queued-composition" ? "composition-deferred" : "renderer-noop",
    );
    return result;
  });
}

describe("image insertion transactions", () => {
  it("replaces a selection with one undoable transaction and restores it on undo", () => {
    const setup = createSetup({ markdown: "Hello world", mode: "source" });
    setup.harness.setSelection(6, 11);
    const result = prepare(setup)({ src: "a.png", alt: "photo" });
    expect(result.status).toBe("applied");
    expect(setup.harness.probe()).toMatchObject({
      markdown: "Hello ![photo](a.png)",
      selectionAnchor: 21,
      selectionHead: 21,
      externalEditTransactionCount: 1,
    });
    expect(setup.harness.undo()).toBe(true);
    expect(setup.document.getSnapshot().markdown).toBe("Hello world");
    expect(setup.harness.probe()).toMatchObject({ selectionAnchor: 6, selectionHead: 11 });
    setup.harness.renderer.destroy();
  });

  it("defers the caret change with the image during composition", () => {
    const setup = createSetup({ markdown: "abc", mode: "source" });
    setup.harness.setSelection(1);
    const insert = prepare(setup);
    setup.harness.startComposition();
    expect(insert({ src: "a.png", alt: "" }).status).toBe("queued-composition");
    expect(setup.harness.probe()).toMatchObject({ markdown: "abc", selectionAnchor: 1 });
    setup.harness.endComposition();
    const request = setup.ready[0]!;
    expect(
      applyExternalEdit(setup, request.markdown, request.operationId, request.selection).status,
    ).toBe("applied");
    expect(setup.harness.probe()).toMatchObject({
      markdown: "a![](a.png)bc",
      selectionAnchor: 11,
      externalEditTransactionCount: 1,
    });
    setup.harness.renderer.destroy();
  });
});

describe("CodeMirror renderer selection handling", () => {
  it("updates selection ranges across multiple lines via harness", () => {
    const setup = createSetup(
      { markdown: "段落一：测试 CodeMirror drawSelection。\n段落二：跨行选区绘制验证。" },
      { wireTransitions: false, commitLocalChanges: false },
    );

    // 设置跨行多字符选区
    setup.harness.setSelection(0, 30);

    const probe = setup.harness.probe();
    expect(probe.selectionAnchor).toBe(0);
    expect(probe.selectionHead).toBe(30);
    expect(probe.selectionRangeCount).toBe(1);
  });
});

/** 外部核对：代际不变，正文与磁盘基线一起前进（core 侧见 `reconcileExternalContent`）。 */
function reconcileFromDisk(
  setup: RendererSetup,
  markdown: string,
  savedMarkdown: string,
): DocumentStateEvent {
  const before = setup.document.getSnapshot();
  const result = setup.document.reconcileExternalContent(
    {
      markdown,
      savedMarkdown,
      expectedGeneration: before.documentGeneration,
      expectedContentRevision: before.contentRevision,
    },
    { kind: "command", commandId: "file.externalChange" },
  );
  if (result.status !== "applied") {
    throw new Error(`Expected an applied external reconciliation, received ${result.status}.`);
  }
  return result.event;
}

describe("same-document external reconciliation", () => {
  it("R22 applies a disjoint disk edit without ending the generation or the undo stack", () => {
    const setup = createSetup({ markdown: "# Post\n\nalpha\n\nbeta\n" });
    setup.harness.typeAsUser(8, 13, "alpha (draft)");
    setup.harness.setScrollTop(120);
    const before = setup.harness.probe();
    expect(before.undoDepth).toBe(1);

    const merged = "# Post\n\nalpha (draft)\n\nbeta (disk)\n";
    const event = reconcileFromDisk(setup, merged, "# Post\n\nalpha\n\nbeta (disk)\n");

    // 事件被认作「已应用」，且**没有**重建 EditorState（代际/stateEpoch 不变）。
    expect(setup.syncResults.at(-1)).toEqual({ status: "applied", transactionCount: 1 });
    expect(setup.events.at(-1)).toBe(event);
    const after = setup.harness.probe();
    expect(after.markdown).toBe(merged);
    expect(after.documentGeneration).toBe(before.documentGeneration);
    expect(after.stateEpochId).toBe(before.stateEpochId);
    expect(after.stateReplacementCount).toBe(before.stateReplacementCount);
    expect(after.explicitStateCreationCount).toBe(before.explicitStateCreationCount);
    expect(after.undoDepth).toBe(1);
    expect(after.scrollTop).toBe(120);
    // 外部改动不进本地历史。
    expect(after.reconciliationTransactionCount).toBe(1);

    // 撤销只回退用户自己打的字，磁盘改动原样保留。
    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("# Post\n\nalpha\n\nbeta (disk)\n");
    expect(setup.harness.redo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe(merged);
  });

  it("R23 keeps the user edit correct when the disk edit shifts its position", () => {
    const setup = createSetup({ markdown: "alpha\n\nmiddle\n\nbeta\n" });
    setup.harness.typeAsUser(7, 13, "middle (draft)");
    const merged = "alpha\n\ninserted by disk\n\nmiddle (draft)\n\nbeta (disk)\n";

    reconcileFromDisk(setup, merged, "alpha\n\ninserted by disk\n\nmiddle\n\nbeta (disk)\n");

    expect(setup.harness.probe().markdown).toBe(merged);
    // 撤销：局部编辑的位置已被外部插入挤后，撤销仍必须只回退那段编辑。
    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe(
      "alpha\n\ninserted by disk\n\nmiddle\n\nbeta (disk)\n",
    );
    expect(setup.harness.redo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe(merged);
  });

  it("R23a applies several disk hunks as one non-history transaction", () => {
    const base = "one\ntwo\nthree\nfour\n";
    const setup = createSetup({ markdown: base });
    // 局部编辑落在末尾一行：磁盘改动同时动了开头与中间，位置整体后移。
    const at = base.indexOf("four");
    setup.harness.typeAsUser(at, at + "four".length, "four (draft)");
    const merged = "zero\none\ntwo\nthree and a half\nfour (draft)\n";

    reconcileFromDisk(setup, merged, "zero\none\ntwo\nthree and a half\nfour\n");

    const probe = setup.harness.probe();
    expect(probe.markdown).toBe(merged);
    expect(probe.undoDepth).toBe(1);
    expect(probe.documentTransactionCount).toBe(2);
    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("zero\none\ntwo\nthree and a half\nfour\n");
    expect(setup.harness.redo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe(merged);
  });

  it("R24 acknowledges a baseline-only reconciliation without any view transaction", () => {
    const setup = createSetup({ markdown: "value\n", savedMarkdown: "older\n" });
    const before = setup.harness.probe();

    const event = reconcileFromDisk(setup, "value\n", "value\n");

    expect(setup.events.at(-1)).toBe(event);
    expect(setup.syncResults.at(-1)).toEqual({ status: "acknowledged", transactionCount: 0 });
    expect(setup.harness.probe()).toMatchObject({
      markdown: "value\n",
      documentTransactionCount: before.documentTransactionCount,
      undoDepth: before.undoDepth,
      persistenceStatus: "verified",
    });
  });

  it("R25 defers a reconciled change while an IME composition is active", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    setup.harness.typeAsUser(0, 5, "draft");
    setup.harness.startComposition();

    reconcileFromDisk(setup, "draft\nbeta\n", "beta\n");

    // 组合输入中不派发任何事务（会打断上屏）：交给 `synchronizeRendererEvent` 的对齐兜底，
    // 它同样不写历史。
    expect(setup.syncResults.at(-1)).toMatchObject({ status: "reconcile-required" });
    expect(setup.harness.probe().markdown).toBe("draft\n");
    expect(setup.harness.probe().reconciliationTransactionCount).toBe(0);

    setup.harness.renderer.reconcile(setup.document.getSnapshot());
    expect(setup.harness.probe()).toMatchObject({
      markdown: "draft\nbeta\n",
      undoDepth: 1,
      reconciliationTransactionCount: 1,
    });
  });

  it("R26 rejects a reconciliation whose content revision does not match its text", () => {
    const setup = createSetup(
      { markdown: "alpha\n" },
      { wireTransitions: false, commitLocalChanges: false },
    );
    const base = setup.document.getSnapshot();
    const inconsistent = cloneSnapshot(base, {
      markdown: "alpha\nbeta\n",
      stateRevision: base.stateRevision + 1,
      // 文本变了，内容版本却没前进
      contentRevision: base.contentRevision,
      savedMarkdown: "beta\n",
    });

    expect(
      setup.harness.renderer.sync({
        snapshot: inconsistent,
        transition: {
          kind: "external-reconcile",
          origin: { kind: "command", commandId: "file.externalChange" },
        },
      }),
    ).toMatchObject({ status: "reconcile-required" });
    expect(setup.harness.probe().markdown).toBe("alpha\n");
  });
});

describe("same-content local transactions", () => {
  it("treats an in-place replacement with identical text as no document change", () => {
    const setup = createSetup({ markdown: "甲乙\n" });
    setup.harness.setSelection(2, 0);
    const before = setup.harness.probe();

    // 选中原文后原位粘贴逐字相同文本：CM 事务 docChanged=true，但最终文本一致。
    setup.harness.typeAsUser(0, 2, "甲乙");

    const after = setup.harness.probe();
    expect(setup.changes).toHaveLength(0);
    expect(after.markdown).toBe("甲乙\n");
    expect(after.highestPublishedRendererSequence).toBe(before.highestPublishedRendererSequence);
    expect(after.lastAcknowledgedRendererSequence).toBe(before.lastAcknowledgedRendererSequence);
    expect(after.contentRevision).toBe(before.contentRevision);
    expect(after.stateRevision).toBe(before.stateRevision);
    expect(after.documentTransactionCount).toBe(before.documentTransactionCount + 1);
    // CM6 事务仍在历史中（撤销栈真实保留），只是没有向宿主发布无变化的正文。
    expect(after.undoDepth).toBe(before.undoDepth + 1);
    expect(setup.document.getSnapshot()).toMatchObject({
      markdown: "甲乙\n",
      contentRevision: 0,
      isDirty: false,
    });
    // 选区/焦点不被同步层改写；真实撤销栈保留该事务但撤销/重做也不会发布无变化正文。
    expect([after.selectionAnchor, after.selectionHead]).toEqual([
      before.selectionAnchor,
      before.selectionHead,
    ]);
    expect(after.focused).toBe(before.focused);
    expect(setup.harness.undo()).toBe(true);
    expect(setup.changes).toHaveLength(0);
    expect(setup.harness.probe().markdown).toBe("甲乙\n");
    expect(setup.harness.redo()).toBe(true);
    expect(setup.changes).toHaveLength(0);
    expect(setup.harness.probe().markdown).toBe("甲乙\n");
  });

  it("keeps mode switch and real edits working after a same-content replacement", () => {
    const setup = createSetup({ markdown: "甲乙\n" });
    setup.harness.setSelection(2, 0);
    setup.harness.typeAsUser(0, 2, "甲乙");

    const switched = switchEditorModeSafely(setup.document, "source", {
      operationId: "mode:same-content",
      renderer: setup.harness.renderer,
    });
    expect(switched.ok).toBe(true);
    expect(setup.harness.probe().mode).toBe("source");

    // 切回 WYSIWYG 后真实编辑仍必须被发布并提交（相同长度不同文字也不能被屏蔽）。
    expect(
      switchEditorModeSafely(setup.document, "wysiwyg", {
        operationId: "mode:same-content-back",
        renderer: setup.harness.renderer,
      }).ok,
    ).toBe(true);
    setup.harness.setSelection(0, 2);
    setup.harness.typeAsUser(0, 2, "丙丁");
    expect(setup.changes).toHaveLength(1);
    expect(setup.document.getSnapshot()).toMatchObject({
      markdown: "丙丁\n",
      contentRevision: 1,
      isDirty: true,
    });
    const probe = setup.harness.probe();
    expect(probe.highestPublishedRendererSequence).toBe(1);
    expect(probe.lastAcknowledgedRendererSequence).toBe(1);
    expect(probe.lastSyncStatus).toBe("acknowledged");
  });

  it("publishes a real edit that follows a same-content replacement and preserves undo", () => {
    const setup = createSetup({ markdown: "alpha\n" });
    // 原位替换为逐字相同内容
    setup.harness.typeAsUser(0, 5, "alpha");
    expect(setup.changes).toHaveLength(0);
    // 随后的真实输入必须正常发布、提交，并可被撤销
    setup.harness.typeAsUser(5, 5, " beta");
    expect(setup.changes).toHaveLength(1);
    expect(setup.document.getSnapshot().markdown).toBe("alpha beta\n");
    expect(setup.harness.probe().lastSyncStatus).toBe("acknowledged");

    expect(setup.harness.undo()).toBe(true);
    expect(setup.harness.probe().markdown).toBe("alpha\n");
    expect(setup.document.getSnapshot().markdown).toBe("alpha\n");
    expect(setup.harness.probe().lastSyncStatus).toBe("acknowledged");
  });

  it("still applies external edits after a same-content local replacement", () => {
    const setup = createSetup({ markdown: "甲乙\n" });
    setup.harness.setSelection(0, 2);
    setup.harness.typeAsUser(0, 2, "甲乙");
    expect(setup.changes).toHaveLength(0);

    const result = applyExternalEdit(setup, "外部\n", "external:same-content");
    expect(result.status).toBe("applied");
    expect(setup.harness.probe().markdown).toBe("外部\n");
    expect(setup.document.getSnapshot().markdown).toBe("外部\n");
    expect(setup.harness.probe().lastSyncStatus).toBe("acknowledged");
  });
});
