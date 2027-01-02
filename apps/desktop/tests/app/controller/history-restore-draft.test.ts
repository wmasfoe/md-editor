// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { RecoveryDraft, RecoveryStorage } from "../../../src/desktop/session-adapter";

const storage = vi.hoisted(() => ({ checkpoint: vi.fn(), verify: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock(import("../../../src/desktop/session-adapter"), async (original) => {
  const adapters = await original();
  return {
    ...adapters,
    createDesktopRecoveryStorage() {
      const real = adapters.createDesktopRecoveryStorage();
      return {
        ...real,
        checkpoint: (...args) => storage.checkpoint(real, ...args),
        verify: (...args) => storage.verify(real, ...args),
      } satisfies RecoveryStorage;
    },
  };
});

import {
  checkpointDraft,
  confirmDraftRevision,
  draftInstance,
  listRecoverableDrafts,
  trackDraftProtection,
} from "../../../src/app/controller/document-recovery";
import {
  historyStore,
  recordDocumentHistory,
  revertToHistorySnapshot,
} from "../../../src/app/controller/session-controller";
import { runtime } from "../../../src/app/runtime/editor-runtime";

const doc = runtime.document;
let sequence = 0;

function open(path: string, markdown: string) {
  doc.replaceDocument(
    { filePath: path, markdown, savedMarkdown: markdown, replaceIntent: "different" },
    { kind: "command", commandId: "history-restore-test.open" },
  );
}

function edit(markdown: string) {
  doc.applyEditorChange(markdown, {
    kind: "renderer",
    clientId: "history-test",
    sequence: ++sequence,
  });
}

function renderer() {
  const applyExternalEdit = vi.fn<CodeMirrorEditorPorts["applyExternalEdit"]>((request) => {
    expect(request.expectedGeneration).toBe(doc.getSnapshot().documentGeneration);
    expect(request.expectedContentRevision).toBe(doc.getSnapshot().contentRevision);
    edit(request.markdown);
    return { status: "applied", operationId: request.operationId } as ReturnType<
      CodeMirrorEditorPorts["applyExternalEdit"]
    >;
  });
  const settlePendingEdits = vi.fn(() => true);
  const ports = {
    applyExternalEdit,
    settlePendingEdits,
    isComposing: () => false,
    getSelectionSnapshot: () => ({ head: 0 }),
  } as unknown as CodeMirrorEditorPorts;
  const getRenderer = () => ({ status: "available", ports }) as const;
  return { applyExternalEdit, settlePendingEdits, getRenderer };
}

async function prepare(path: string) {
  await recordDocumentHistory(path, "historic disk bytes");
  const [history] = await historyStore.listSnapshots(path);
  open(path, "newer disk bytes");
  const editor = renderer();
  const restore = (signal = new AbortController().signal) =>
    revertToHistorySnapshot(path, history.id, editor.getRenderer, signal);
  return { ...editor, restore };
}

async function historyText(path: string) {
  const entries = await historyStore.listSnapshots(path);
  return Promise.all(entries.map((entry) => historyStore.loadSnapshotContent(path, entry.id)));
}

let unsubscribe: (() => void) | undefined;
beforeEach(() => {
  storage.checkpoint
    .mockReset()
    .mockImplementation((real: RecoveryStorage, ...args) =>
      real.checkpoint(...(args as Parameters<RecoveryStorage["checkpoint"]>)),
    );
  storage.verify
    .mockReset()
    .mockImplementation((real: RecoveryStorage, ...args) =>
      real.verify(...(args as Parameters<RecoveryStorage["verify"]>)),
    );
  let previous = doc.getSnapshot();
  unsubscribe = doc.subscribeTransitions(({ snapshot }) => {
    trackDraftProtection(snapshot, previous);
    previous = snapshot;
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  unsubscribe?.();
  vi.restoreAllMocks();
});

it("settles widget input and retains the empty pre-restore draft after save and reopen", async () => {
  const path = "/history-empty-draft.md";
  const { restore, settlePendingEdits } = await prepare(path);
  settlePendingEdits.mockImplementationOnce(() => {
    edit("");
    return true;
  });
  expect(await restore()).toEqual({ status: "restored", keptDraft: true });
  const restored = doc.getSnapshot();
  expect(restored.markdown).toBe("historic disk bytes");
  expect(await historyText(path)).toEqual(["historic disk bytes", "newer disk bytes"]);

  const active = draftInstance(restored);
  await checkpointDraft(restored, 0, true);
  const save = doc.beginSave({ kind: "current-path", path });
  doc.settleSave(save, {
    status: "succeeded",
    commit: "committed",
    filePath: path,
    version: "verified-save",
    warnings: [],
  });
  await confirmDraftRevision(active, restored.stateRevision);
  open(path, "historic disk bytes");
  const { drafts } = await listRecoverableDrafts(doc.getSnapshot());
  const backup = drafts.find((draft) => draft.filePath === path);
  expect(backup).toMatchObject({
    source: "before-history-restore",
    markdown: "",
    baselineVersion: null,
    cursorOffset: 0,
  });
  expect(backup?.documentId).not.toBe(active.id);
});

it.each(["write", "verify"] as const)(
  "refuses to replace dirty text on %s failure and retries the same backup identity",
  async (fault) => {
    const path = `/history-${fault}-failure.md`;
    const { restore, applyExternalEdit } = await prepare(path);
    edit("unsaved draft");
    if (fault === "write") storage.checkpoint.mockRejectedValueOnce(new Error("disk error"));
    else storage.verify.mockResolvedValueOnce(false);

    expect(await restore()).toEqual({ status: "draft-unconfirmed" });
    expect(doc.getSnapshot().markdown).toBe("unsaved draft");
    expect(applyExternalEdit).not.toHaveBeenCalled();
    expect(await historyText(path)).toEqual(["historic disk bytes"]);
    expect(await restore()).toEqual({ status: "restored", keptDraft: true });
    const subjects = storage.checkpoint.mock.calls.map((call) => call[1] as RecoveryDraft);
    expect(subjects).toHaveLength(2);
    expect(subjects[0]).toEqual(subjects[1]);
    const { drafts } = await listRecoverableDrafts(doc.getSnapshot());
    expect(drafts.filter((draft) => draft.filePath === path)).toHaveLength(1);
  },
);

it.each(["edit", "navigation"] as const)(
  "ignores a pre-restore acknowledgement arriving after %s",
  async (mutation) => {
    const path = `/history-${mutation}-race.md`;
    const { restore, applyExternalEdit } = await prepare(path);
    edit("draft before race");
    const proof = Promise.withResolvers<void>();
    storage.verify.mockImplementationOnce(async (real: RecoveryStorage, ...args) => {
      await proof.promise;
      return real.verify(...(args as Parameters<RecoveryStorage["verify"]>));
    });
    const pending = restore();
    await vi.waitFor(() => expect(storage.verify).toHaveBeenCalledOnce());
    if (mutation === "edit") edit("new edit");
    else open("/another-file.md", "other document");
    proof.resolve();
    expect(await pending).toEqual({ status: "changed" });
    expect(doc.getSnapshot().markdown).toBe(mutation === "edit" ? "new edit" : "other document");
    expect(applyExternalEdit).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      const { drafts } = await listRecoverableDrafts(doc.getSnapshot());
      expect(drafts.find((draft) => draft.filePath === path)).toMatchObject({
        source: "before-history-restore",
        markdown: "draft before race",
      });
    });
  },
);

it("cancels a pending restore without replacing text and reuses the backup on retry", async () => {
  const path = "/history-cancelled.md";
  const { restore, applyExternalEdit } = await prepare(path);
  edit("another unsaved draft");
  const request = new AbortController();
  const proof = Promise.withResolvers<void>();
  storage.verify.mockImplementationOnce(async (real: RecoveryStorage, ...args) => {
    await proof.promise;
    return real.verify(...(args as Parameters<RecoveryStorage["verify"]>));
  });
  const pending = restore(request.signal);
  await vi.waitFor(() => expect(storage.verify).toHaveBeenCalledOnce());
  request.abort();
  proof.resolve();
  expect(await pending).toEqual({ status: "changed" });
  expect(applyExternalEdit).not.toHaveBeenCalled();
  expect(doc.getSnapshot().markdown).toBe("another unsaved draft");
  expect(await restore()).toEqual({ status: "restored", keptDraft: true });
  expect(storage.checkpoint.mock.calls).toHaveLength(2);
  expect(storage.checkpoint.mock.calls[0]?.[1]).toEqual(storage.checkpoint.mock.calls[1]?.[1]);
});
