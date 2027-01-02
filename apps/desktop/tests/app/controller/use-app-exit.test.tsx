// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Request = { id: string; phase: "freeze" | "prepare" | "thaw" };

const mocks = vi.hoisted(() => ({
  handler: undefined as undefined | ((request: Request) => void),
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  settleDocumentInput: vi.fn(async () => true),
  settleDocumentInputNow: vi.fn(() => true),
  setLocked: vi.fn(() => true),
  tryFreeze: vi.fn((): (() => void) | null => vi.fn()),
  hasPendingConfirmation: vi.fn(() => false),
  awaitDraftRetirement: vi.fn(async () => undefined),
  verifyDraftReceipt: vi.fn(async () => true),
  refreshDocumentEditPolicy: vi.fn(),
  snapshot: {
    documentGeneration: 1,
    contentRevision: 2,
    stateRevision: 2,
    filePath: "/notes/a.md",
    markdown: "current",
    persistenceStatus: { kind: "verified" as const },
  },
  editSignalAborted: false,
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: mocks.invoke,
}));
vi.mock("@md-editor/i18n", () => ({ t: (key: string) => key }));
vi.mock("../../../src/desktop/editor-window-exit-events", () => ({
  bindEditorExitHandler: (handler: (request: Request) => void) => {
    mocks.handler = handler;
    return () => {
      if (mocks.handler === handler) mocks.handler = undefined;
    };
  },
}));
vi.mock("../../../src/app/runtime/editor-runtime", () => ({
  runtime: {
    document: {
      getSnapshot: () => mocks.snapshot,
      getEditSignal: () => ({ aborted: mocks.editSignalAborted }),
    },
  },
  documentEditLock: {
    setLocked: mocks.setLocked,
  },
}));
vi.mock("../../../src/app/runtime/workspace-operations", () => ({
  windowOperations: {
    tryFreeze: mocks.tryFreeze,
  },
}));
vi.mock("../../../src/app/stores/confirmation-store", () => ({
  useConfirmationStore: {
    getState: () => ({ hasPendingConfirmation: mocks.hasPendingConfirmation }),
  },
}));
vi.mock("../../../src/app/controller/settle-document-input", () => ({
  settleDocumentInput: mocks.settleDocumentInput,
  settleDocumentInputNow: mocks.settleDocumentInputNow,
}));
vi.mock("../../../src/app/controller/document-recovery", () => ({
  awaitDraftRetirement: mocks.awaitDraftRetirement,
  verifyDraftReceipt: mocks.verifyDraftReceipt,
}));

import { useAppExit } from "../../../src/app/controller/use-app-exit";

const roots: Root[] = [];
const renderer = {
  getRendererPorts: () => ({
    status: "available" as const,
    ports: { refreshDocumentEditPolicy: mocks.refreshDocumentEditPolicy },
  }),
};

async function flush() {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

async function mount(
  decideDiscard = vi.fn(async () => ({ kind: "clean" as const, document: mocks.snapshot })),
) {
  function Probe() {
    useAppExit(renderer.getRendererPorts as never, decideDiscard as never);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(createElement(Probe)));
  return { root, decideDiscard };
}

async function send(request: Request) {
  await act(async () => {
    mocks.handler?.(request);
    await flush();
  });
}

function replies() {
  return mocks.invoke.mock.calls
    .filter(([command]) => command === "reply_app_exit")
    .map(([, args]) => args as Record<string, unknown>);
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.handler = undefined;
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.settleDocumentInput.mockReset().mockResolvedValue(true);
  mocks.settleDocumentInputNow.mockReset().mockReturnValue(true);
  mocks.setLocked.mockReset().mockReturnValue(true);
  mocks.tryFreeze.mockReset().mockImplementation(() => vi.fn());
  mocks.hasPendingConfirmation.mockReset().mockReturnValue(false);
  mocks.awaitDraftRetirement.mockReset().mockResolvedValue(undefined);
  mocks.verifyDraftReceipt.mockReset().mockResolvedValue(true);
  mocks.refreshDocumentEditPolicy.mockReset();
  mocks.editSignalAborted = false;
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
});

describe("useAppExit behavior", () => {
  it("rejects a freeze while a confirmation or buffered input is pending and recovers after thaw", async () => {
    await mount();
    mocks.hasPendingConfirmation.mockReturnValueOnce(true);
    await send({ id: "quit-1", phase: "freeze" });
    expect(replies()).toEqual([
      expect.objectContaining({
        id: "quit-1",
        phase: "freeze",
        ready: false,
        error: "draftRecovery.inputPending",
      }),
    ]);
    expect(mocks.tryFreeze).not.toHaveBeenCalled();
    expect(mocks.setLocked).not.toHaveBeenCalled();

    await send({ id: "quit-1", phase: "thaw" });
    mocks.hasPendingConfirmation.mockReturnValue(false);
    await send({ id: "quit-2", phase: "freeze" });
    expect(mocks.tryFreeze).toHaveBeenCalledTimes(1);
    expect(mocks.setLocked).toHaveBeenCalledWith(mocks.snapshot, true);
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "quit-2", phase: "freeze", ready: true }),
    );
  });

  it("rejects buffered input settlement failure without touching freeze state", async () => {
    await mount();
    mocks.settleDocumentInput.mockResolvedValueOnce(false);
    await send({ id: "input", phase: "freeze" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({
        id: "input",
        phase: "freeze",
        ready: false,
        error: "draftRecovery.inputPending",
      }),
    );
    expect(mocks.tryFreeze).not.toHaveBeenCalled();
    expect(mocks.setLocked).not.toHaveBeenCalled();
    await send({ id: "input", phase: "thaw" });
    await send({ id: "next", phase: "freeze" });
    expect(mocks.tryFreeze).toHaveBeenCalledTimes(1);
  });

  it("rejects a second freeze while frozen and releases only the matching thaw", async () => {
    await mount();
    await send({ id: "quit-1", phase: "freeze" });
    await send({ id: "quit-2", phase: "freeze" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({
        id: "quit-2",
        phase: "freeze",
        ready: false,
        error: "draftRecovery.currentDocumentBusy",
      }),
    );
    const release = mocks.tryFreeze.mock.results[0]!.value as () => void;
    expect(release).not.toHaveBeenCalled();
    await send({ id: "other", phase: "thaw" });
    expect(release).not.toHaveBeenCalled();
    await send({ id: "quit-1", phase: "thaw" });
    expect(release).toHaveBeenCalledOnce();
    expect(mocks.setLocked).toHaveBeenLastCalledWith(mocks.snapshot, false);
    expect(mocks.refreshDocumentEditPolicy).toHaveBeenCalledTimes(2);
  });

  it("cleans up when tryFreeze or edit-lock admission fails", async () => {
    await mount();
    mocks.tryFreeze.mockReturnValueOnce(null);
    await send({ id: "busy", phase: "freeze" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({
        id: "busy",
        ready: false,
        error: "draftRecovery.currentDocumentBusy",
      }),
    );
    expect(mocks.setLocked).not.toHaveBeenCalled();
    await send({ id: "busy", phase: "thaw" });

    const release = vi.fn();
    mocks.tryFreeze.mockReturnValueOnce(release);
    mocks.setLocked.mockReturnValueOnce(false);
    await send({ id: "locked", phase: "freeze" });
    expect(release).toHaveBeenCalledOnce();
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({
        id: "locked",
        ready: false,
        error: "draftRecovery.currentDocumentBusy",
      }),
    );
    await send({ id: "locked", phase: "thaw" });
  });

  it("keeps a pre-existing edit lock on thaw and unlocks a transient freeze", async () => {
    await mount();
    mocks.editSignalAborted = true;
    await send({ id: "quit-1", phase: "freeze" });
    expect(mocks.setLocked).not.toHaveBeenCalled();
    await send({ id: "quit-1", phase: "thaw" });
    expect(mocks.setLocked).not.toHaveBeenCalled();
    expect(mocks.refreshDocumentEditPolicy).toHaveBeenCalledTimes(2);
  });

  it("prepares for exit with an exit save, draft verification and frozen identity", async () => {
    const decideDiscard = vi.fn(async () => ({
      kind: "discarded" as const,
      document: mocks.snapshot,
      draftReceipt: { documentId: "draft-1", revision: 2 },
    }));
    await mount(decideDiscard);
    await send({ id: "quit-1", phase: "freeze" });
    await send({ id: "quit-1", phase: "prepare" });
    expect(decideDiscard).toHaveBeenCalledWith(undefined, expect.any(Function), true);
    expect(mocks.awaitDraftRetirement).toHaveBeenCalledWith(mocks.snapshot);
    expect(mocks.verifyDraftReceipt).toHaveBeenCalledWith(
      { documentId: "draft-1", revision: 2 },
      "current",
    );
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "quit-1", phase: "prepare", ready: true }),
    );
  });

  it("reports draft and verification failures without claiming readiness", async () => {
    const decideDiscard = vi
      .fn()
      .mockResolvedValueOnce({ kind: "failed" as const })
      .mockResolvedValueOnce({
        kind: "discarded" as const,
        document: mocks.snapshot,
        draftReceipt: { documentId: "draft-1", revision: 2 },
      });
    await mount(decideDiscard);
    mocks.verifyDraftReceipt.mockResolvedValueOnce(false);
    await send({ id: "quit-1", phase: "freeze" });
    await send({ id: "quit-1", phase: "prepare" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "quit-1", phase: "prepare", ready: false }),
    );
    await send({ id: "quit-1", phase: "prepare" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "quit-1", phase: "prepare", ready: false }),
    );
  });

  it("releases the transaction when a thaw arrives after prepare or installation failure", async () => {
    await mount();
    const release = vi.fn();
    mocks.tryFreeze.mockReturnValueOnce(release);
    await send({ id: "update-1", phase: "freeze" });
    await send({ id: "update-1", phase: "prepare" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "update-1", phase: "prepare", ready: true }),
    );
    await send({ id: "update-1", phase: "thaw" });
    expect(release).toHaveBeenCalledOnce();
    expect(mocks.setLocked).toHaveBeenLastCalledWith(mocks.snapshot, false);
    await send({ id: "update-1", phase: "prepare" });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "update-1", phase: "prepare", ready: false }),
    );
  });

  it("cancels an in-flight prepare when a window reload/destroy thaw arrives and releases on unmount", async () => {
    const pending = Promise.withResolvers<{ kind: "clean"; document: typeof mocks.snapshot }>();
    const decideDiscard = vi.fn(() => pending.promise);
    const { root } = await mount(decideDiscard as never);
    const release = vi.fn();
    mocks.tryFreeze.mockReturnValueOnce(release);
    await send({ id: "quit-1", phase: "freeze" });
    await send({ id: "quit-1", phase: "prepare" });
    await send({ id: "quit-1", phase: "thaw" });
    expect(release).toHaveBeenCalledOnce();
    pending.resolve({ kind: "clean", document: mocks.snapshot });
    await act(async () => {
      await flush();
    });
    expect(replies().at(-1)).toEqual(
      expect.objectContaining({ id: "quit-1", phase: "prepare", ready: false }),
    );

    const releaseSecond = vi.fn();
    mocks.tryFreeze.mockReturnValueOnce(releaseSecond);
    await send({ id: "quit-2", phase: "freeze" });
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(releaseSecond).toHaveBeenCalledOnce();
    expect(mocks.setLocked).toHaveBeenLastCalledWith(mocks.snapshot, false);
  });
});
