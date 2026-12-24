import { createDocumentState } from "@md-editor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../src/bridge";

type ApplyRequest = { operationId: string; markdown: string };

const rendererMock = vi.hoisted(() => {
  const calls: unknown[] = [];
  const control = {
    composing: false,
    composingQueue: [] as boolean[],
    apply: (_request: ApplyRequest): unknown => ({ status: "noop" }),
    reconcileCalls: [] as unknown[],
  };
  const createCodeMirrorRenderer = vi.fn((options: unknown) => {
    calls.push(options);
    return {
      clientId: "renderer:test",
      get isComposing() {
        return control.composingQueue.length > 0
          ? control.composingQueue.shift()!
          : control.composing;
      },
      sync: vi.fn(() => ({ status: "applied" as const })),
      reconcile: vi.fn((snapshot: unknown) => {
        control.reconcileCalls.push(snapshot);
        return { status: "reconciled" as const };
      }),
      applyReservedExternalEdit: vi.fn((request: ApplyRequest) => control.apply(request)),
      applyMode: vi.fn(),
      rollbackMode: vi.fn(),
      destroy: vi.fn(),
      focus: vi.fn(),
      flushPendingEdits: vi.fn(() => true),
    };
  });
  return { calls, control, createCodeMirrorRenderer };
});

vi.mock("../src/renderer", () => ({
  createCodeMirrorRenderer: rendererMock.createCodeMirrorRenderer,
  configureRendererMdxMode: vi.fn(),
}));

function queued(request: ApplyRequest) {
  return { status: "queued-composition" as const, operationId: request.operationId };
}

function applied(request: ApplyRequest) {
  return {
    status: "applied" as const,
    receipt: {
      operationId: request.operationId,
      markdown: request.markdown,
      viewId: "view:test",
      stateEpochId: "epoch:test",
      transactionSequence: 1,
    },
    transactionCount: 1 as const,
  };
}

function setup(markdown = "before") {
  const document = createDocumentState({ markdown });
  const onQueuedExternalEditResult = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    parent: {} as HTMLElement,
    document,
    onSyncError: vi.fn(),
    onQueuedExternalEditResult,
  });
  const rendererOptions = rendererMock.calls.at(-1) as {
    onQueuedExternalEditReady: (request: {
      operationId: string;
      markdown: string;
      expectedGeneration: number;
      expectedContentRevision: number;
      selection: "end";
    }) => void;
  };
  const request = (operationId: string, next = "after") => {
    const { documentGeneration, contentRevision } = document.getSnapshot();
    return {
      operationId,
      markdown: next,
      expectedGeneration: documentGeneration,
      expectedContentRevision: contentRevision,
      selection: "end" as const,
    };
  };
  return { bridge, document, onQueuedExternalEditResult, rendererOptions, request };
}

beforeEach(() => {
  rendererMock.calls.length = 0;
  rendererMock.control.composing = false;
  rendererMock.control.composingQueue = [];
  rendererMock.control.apply = () => ({ status: "noop" });
  rendererMock.control.reconcileCalls = [];
});

describe("external edit defensive recovery", () => {
  it("recovers to reconcile-required when composition admission unexpectedly applies", () => {
    const { bridge, document, onQueuedExternalEditResult, request } = setup();
    rendererMock.control.composing = true;
    rendererMock.control.apply = (req) => applied(req);

    const result = bridge.ports.applyExternalEdit(request("admission", "after"));

    expect(result).toEqual({ status: "reconcile-required", operationId: "admission" });
    expect(rendererMock.control.reconcileCalls).toHaveLength(1);
    expect((rendererMock.control.reconcileCalls[0] as { markdown: string }).markdown).toBe(
      "before",
    );
    expect(document.getSnapshot().markdown).toBe("before");
    expect(onQueuedExternalEditResult).not.toHaveBeenCalled();
    bridge.destroy();
  });

  it("settles a queued operation as reconcile-required if admission later applies", async () => {
    const { bridge, document, onQueuedExternalEditResult, rendererOptions, request } = setup();
    const edit = request("queued", "after");
    rendererMock.control.composing = true;
    rendererMock.control.apply = (req) => queued(req);

    const result = bridge.ports.applyExternalEdit(edit);
    expect(result.status).toBe("queued-composition");
    if (result.status !== "queued-composition") throw new Error("Expected a queued edit");

    rendererMock.control.apply = (req) => applied(req);
    expect(() => rendererOptions.onQueuedExternalEditReady(edit)).not.toThrow();

    await expect(result.settled).resolves.toEqual({
      status: "reconcile-required",
      operationId: "queued",
    });
    expect(onQueuedExternalEditResult).toHaveBeenCalledWith({
      status: "reconcile-required",
      operationId: "queued",
    });
    expect(rendererMock.control.reconcileCalls).toHaveLength(1);
    expect(document.getSnapshot().markdown).toBe("before");
    bridge.destroy();
  });

  it("registers a settlement when composition begins between the entry guard and admission", async () => {
    const { bridge, document, onQueuedExternalEditResult, rendererOptions, request } = setup();
    const edit = request("racing", "after");
    rendererMock.control.composing = true;
    rendererMock.control.composingQueue = [false, true];
    rendererMock.control.apply = (req) => queued(req);

    const result = bridge.ports.applyExternalEdit(edit);
    expect(result.status).toBe("queued-composition");
    if (result.status !== "queued-composition") throw new Error("Expected a queued edit");
    expect(result.settled).toBeInstanceOf(Promise);

    rendererMock.control.composingQueue = [];
    rendererMock.control.composing = false;
    rendererMock.control.apply = (req) => applied(req);
    expect(() => rendererOptions.onQueuedExternalEditReady(edit)).not.toThrow();

    await expect(result.settled).resolves.toMatchObject({
      status: "applied",
      operationId: "racing",
    });
    expect(onQueuedExternalEditResult).toHaveBeenCalledTimes(1);
    expect(document.getSnapshot().markdown).toBe("after");
    bridge.destroy();
  });

  it("settles a queued operation as destroyed when the bridge tears down", async () => {
    const { bridge, onQueuedExternalEditResult, request } = setup();
    rendererMock.control.composing = true;
    rendererMock.control.apply = (req) => queued(req);

    const result = bridge.ports.applyExternalEdit(request("teardown", "after"));
    if (result.status !== "queued-composition") throw new Error("Expected a queued edit");

    bridge.destroy();

    await expect(result.settled).resolves.toEqual({
      status: "cancelled",
      operationId: "teardown",
      reason: "destroyed",
    });
    expect(onQueuedExternalEditResult).toHaveBeenCalledWith({
      status: "cancelled",
      operationId: "teardown",
      reason: "destroyed",
    });
  });
});
