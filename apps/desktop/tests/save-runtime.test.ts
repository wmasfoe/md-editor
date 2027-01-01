import { readFileSync } from "node:fs";
import { describe, expect, it, vi, beforeEach } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => tauri);
vi.mock("../src/desktop/editor-window-generation", () => ({
  getEditorWindowGeneration: async () => 5,
}));

import { createDesktopNativeSaveAdapter } from "../src/desktop/file-adapter";
import { createDesktopRuntimeFileService } from "../src/desktop/file-service";
import { registerDesktopSaveRequest } from "../src/desktop/ordered-save-context";
import { attachSaveRuntime, SaveRuntimeAttachError } from "../src/desktop/save-runtime";
import { MAIN_WINDOW_LABEL } from "../src/desktop/window-labels";

describe("desktop save runtime boundary", () => {
  beforeEach(() => {
    tauri.invoke.mockReset();
    tauri.isTauri.mockReturnValue(true);
  });

  it("attaches through the caller-injected command without sending a spoofable label", async () => {
    tauri.invoke.mockResolvedValue({
      status: "attached",
      epoch: 2,
      id: 7,
      sequenceSeed: 0,
    });

    await expect(attachSaveRuntime()).resolves.toEqual({ epoch: 2, id: 7, sequenceSeed: 0 });
    expect(tauri.invoke).toHaveBeenCalledWith("attach_save_runtime", { generation: 5 });
  });

  it.each([
    [{ status: "rejected", reason: "non-main-webview" }, "REJECTED"],
    [{ status: "indeterminate", errorCode: "join-failed" }, "INDETERMINATE"],
    [{ status: "attached", epoch: 0, id: 1, sequenceSeed: 0 }, "INVALID_PAYLOAD"],
  ] as const)("fails closed for attach payload %#", async (payload, code) => {
    tauri.invoke.mockResolvedValue(payload);

    const error = await captureRejection(attachSaveRuntime());
    expect(error).toBeInstanceOf(SaveRuntimeAttachError);
    expect(error).toMatchObject({ code });
  });

  it("passes the opaque epoch token and exact LF checkpoint to the ordered native command", async () => {
    tauri.invoke.mockResolvedValue({
      status: "committed",
      runtimeSequence: 4,
      filePath: "/chosen/post.md",
      version: "sha256:committed",
      warnings: [],
    });
    const adapter = createDesktopNativeSaveAdapter();
    const unregister = registerDesktopSaveRequest("save-4", {
      batchId: 1,
      documentGeneration: 3,
      sourcePath: "/suggested/post.md",
      protectedPaths: ["/suggested/locked.md"],
      isCurrent: () => true,
      prepare: async () => true,
    });

    try {
      await adapter.saveMarkdownJob({
        jobId: "save-4",
        checkpointSequence: 9,
        documentGeneration: 3,
        markdownLf: "body\n",
        destination: { kind: "prompt", suggestedPath: "/suggested/post.md" },
        orderingToken: { epoch: 2, id: 7, runtimeSequence: 4 },
      });
    } finally {
      unregister();
    }

    expect(tauri.invoke).toHaveBeenCalledWith("save_markdown_document_ordered", {
      orderingToken: { epoch: 2, id: 7, runtimeSequence: 4 },
      markdownLf: "body\n",
      destination: { kind: "prompt", suggestedPath: "/suggested/post.md" },
      context: {
        batchId: 1,
        documentGeneration: 3,
        sourcePath: "/suggested/post.md",
        protectedPaths: ["/suggested/locked.md"],
        previousConfirmedSequence: null,
      },
    });
  });

  it("keeps FileService construction and module evaluation free of native commands", () => {
    const service = createDesktopRuntimeFileService({ epoch: 1, id: 1, sequenceSeed: 0 });

    expect(typeof service.enqueueSaveJob).toBe("function");
    expect("saveDocument" in service).toBe(false);
    expect("saveDocumentAs" in service).toBe(false);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it("waits for draft protection in FIFO order while preserving both checkpoints", async () => {
    const held = Promise.withResolvers<boolean>();
    const firstReady = vi.fn(() => held.promise);
    const secondReady = vi.fn(async () => true);
    tauri.invoke.mockImplementation(async (_command, args) =>
      nativeCommit(args.orderingToken.runtimeSequence),
    );
    const service = createDesktopRuntimeFileService({ epoch: 2, id: 7, sequenceSeed: 0 });
    const dispose = [firstReady, secondReady].map((prepare, index) =>
      registerDesktopSaveRequest(`queued-${index}`, {
        batchId: 1,
        documentGeneration: 3,
        sourcePath: "/doc.md",
        protectedPaths: [],
        isCurrent: () => true,
        prepare,
      }),
    );
    try {
      const jobs = ["first\n", "second\n"].map((markdownLf, index) =>
        service.enqueueSaveJob({
          jobId: `queued-${index}`,
          checkpointSequence: index + 1,
          documentGeneration: 3,
          markdownLf,
          destination: { kind: "current-path", path: "/doc.md" },
        }),
      );
      await vi.waitFor(() => expect(firstReady).toHaveBeenCalledOnce());
      expect(secondReady).not.toHaveBeenCalled();
      expect(tauri.invoke).not.toHaveBeenCalled();
      held.resolve(true);
      expect((await Promise.all(jobs)).map((outcome) => outcome.status)).toEqual([
        "succeeded",
        "succeeded",
      ]);
      expect(tauri.invoke.mock.calls.map(([, args]) => args.markdownLf)).toEqual([
        "first\n",
        "second\n",
      ]);
    } finally {
      for (const unregister of dispose) unregister();
    }
  });

  it.each(["denied", "no longer registered"] as const)(
    "does not start a native write after asynchronous protection is %s",
    async (failure) => {
      const held = Promise.withResolvers<boolean>();
      const prepare = vi.fn(() => held.promise);
      const unregister = registerDesktopSaveRequest("pending-protection", {
        batchId: 1,
        documentGeneration: 3,
        sourcePath: "/doc.md",
        protectedPaths: [],
        isCurrent: () => true,
        prepare,
      });
      const pending = createDesktopNativeSaveAdapter().saveMarkdownJob({
        jobId: "pending-protection",
        checkpointSequence: 1,
        documentGeneration: 3,
        markdownLf: "draft\n",
        destination: { kind: "current-path", path: "/doc.md" },
        orderingToken: { epoch: 2, id: 7, runtimeSequence: 1 },
      });
      try {
        expect(prepare).toHaveBeenCalledOnce();
        if (failure === "no longer registered") unregister();
        held.resolve(failure === "no longer registered");
        await expect(pending).resolves.toMatchObject({
          status: "not-committed",
          errorCode:
            failure === "denied" ? "save-draft-protection-failed" : "save-document-changed",
        });
        expect(tauri.invoke).not.toHaveBeenCalled();
      } finally {
        unregister();
      }
    },
  );

  it("does not use a late acknowledgement from an expired request to rebase a queued save", async () => {
    const late = Promise.withResolvers<ReturnType<typeof nativeCommit>>();
    tauri.invoke.mockReturnValueOnce(late.promise).mockResolvedValueOnce(nativeCommit(2));
    const adapter = createDesktopNativeSaveAdapter();
    function dispatch(runtimeSequence: number) {
      const jobId = `late-${runtimeSequence}`;
      const unregister = registerDesktopSaveRequest(jobId, {
        batchId: 1,
        documentGeneration: 3,
        sourcePath: "/doc.md",
        protectedPaths: [],
        isCurrent: () => true,
        prepare: async () => true,
      });
      const response = adapter.saveMarkdownJob({
        jobId,
        checkpointSequence: runtimeSequence,
        documentGeneration: 3,
        markdownLf: "draft\n",
        destination: { kind: "current-path", path: "/doc.md" },
        orderingToken: { epoch: 2, id: 7, runtimeSequence },
      });
      return { unregister, response };
    }
    const first = dispatch(1);
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledOnce());
    first.unregister();
    late.resolve(nativeCommit(1));
    await first.response;
    const second = dispatch(2);
    try {
      await second.response;
      expect(tauri.invoke.mock.lastCall?.[1].context.previousConfirmedSequence).toBeNull();
    } finally {
      second.unregister();
    }
  });

  it.each([
    { middle: "cancel", continued: true },
    { middle: "confirmed failure", continued: true },
    { middle: "different target", continued: false },
    { middle: "ambiguous result", continued: false },
    { middle: "mismatched sequence", continued: false },
  ] as const)(
    "only carries the last confirmed sequence across an eligible $middle",
    async ({ middle, continued }) => {
      const failure = {
        status: "not-committed",
        disposition: "failed",
        phase: "rename",
        runtimeSequence: 2,
        errorCode: "injected failure",
      };
      const results = {
        cancel: {
          status: "not-committed",
          disposition: "cancelled",
          phase: "dialog",
          runtimeSequence: 2,
        },
        "confirmed failure": failure,
        "different target": { ...nativeCommit(2), filePath: "/different.md" },
        "ambiguous result": { status: "indeterminate", runtimeSequence: 2, errorCode: "unknown" },
        "mismatched sequence": { ...failure, runtimeSequence: 1 },
      } as const;
      tauri.invoke
        .mockResolvedValueOnce(nativeCommit(1))
        .mockResolvedValueOnce(results[middle])
        .mockResolvedValueOnce(nativeCommit(3));
      const adapter = createDesktopNativeSaveAdapter();
      for (const sequence of [1, 2, 3]) {
        const jobId = `bridge-${sequence}`;
        const unregister = registerDesktopSaveRequest(jobId, {
          batchId: 1,
          documentGeneration: 7,
          sourcePath: "/doc.md",
          protectedPaths: [],
          isCurrent: () => true,
          prepare: async () => true,
        });
        try {
          await adapter.saveMarkdownJob({
            jobId,
            documentGeneration: 7,
            checkpointSequence: sequence,
            markdownLf: "checkpoint\n",
            destination:
              sequence === 2 && (middle === "cancel" || middle === "different target")
                ? { kind: "prompt", suggestedPath: "/doc.md" }
                : { kind: "current-path", path: "/doc.md", expectedVersion: "sha256:v0" },
            orderingToken: { epoch: 2, id: 7, runtimeSequence: sequence },
          });
        } finally {
          unregister();
        }
      }
      expect(
        tauri.invoke.mock.calls.map(([, args]) => args.context.previousConfirmedSequence),
      ).toEqual([null, 1, continued ? 1 : null]);
    },
  );

  it("sends predecessor proof only after a matching native commit and rejects stale queued requests", async () => {
    const adapter = createDesktopNativeSaveAdapter();
    tauri.invoke
      .mockResolvedValueOnce(nativeCommit(1))
      .mockRejectedValueOnce(new Error("lost native response"))
      .mockResolvedValueOnce(nativeCommit(3))
      .mockResolvedValueOnce(nativeCommit(5));
    async function call(sequence: number, batchId: number, isCurrent = true) {
      const jobId = `request-${sequence}`;
      const unregister = registerDesktopSaveRequest(jobId, {
        batchId,
        documentGeneration: 7,
        sourcePath: "/doc.md",
        protectedPaths: [],
        isCurrent: () => isCurrent,
        prepare: async () => true,
      });
      try {
        return await adapter.saveMarkdownJob({
          jobId,
          documentGeneration: 7,
          checkpointSequence: sequence,
          markdownLf: "checkpoint\n",
          destination: { kind: "current-path", path: "/doc.md", expectedVersion: "sha256:v0" },
          orderingToken: { epoch: 2, id: 7, runtimeSequence: sequence },
        });
      } finally {
        unregister();
      }
    }
    await call(1, 1);
    await expect(call(2, 1)).rejects.toThrow("lost native response");
    await call(3, 1);
    await expect(call(4, 1, false)).resolves.toMatchObject({
      status: "not-committed",
      errorCode: "save-document-changed",
    });
    await call(5, 2);
    expect(
      tauri.invoke.mock.calls.map(([, args]) => args.context.previousConfirmedSequence),
    ).toEqual([null, 1, null, null]);
  });

  it("keeps the TypeScript and Rust main-window labels identical", () => {
    const rustContract = readFileSync(
      new URL("../src-tauri/src/platform_contract.rs", import.meta.url),
      "utf8",
    );

    expect(MAIN_WINDOW_LABEL).toBe("main");
    expect(rustContract).toContain(`MAIN_WINDOW_LABEL: &str = "${MAIN_WINDOW_LABEL}"`);
  });
});

function nativeCommit(runtimeSequence: number) {
  return {
    status: "committed",
    runtimeSequence,
    filePath: "/doc.md",
    version: `sha256:${runtimeSequence}`,
    warnings: [],
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected promise to reject.");
}
