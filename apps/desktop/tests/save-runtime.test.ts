import { readFileSync } from "node:fs";
import { describe, expect, it, vi, beforeEach } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => tauri);

import { createDesktopNativeSaveAdapter } from "../src/desktop/file-adapter";
import { createDesktopRuntimeFileService } from "../src/desktop/file-service";
import { registerDesktopSaveRequest } from "../src/desktop/ordered-save-context";
import {
  attachSaveRuntime,
  MAIN_WINDOW_LABEL,
  SaveRuntimeAttachError,
} from "../src/desktop/save-runtime";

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
    expect(tauri.invoke).toHaveBeenCalledWith("attach_save_runtime");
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
