import { expect, it, vi } from "vitest";
import type { FileService } from "@md-editor/file-system";
import {
  captureScanGeneration,
  connectLinkUpdate,
  disconnectLinkUpdate,
  publishLinkWorkspaceSession,
  scheduleLinkUpdateAfterPathChange,
  type LinkUpdateIndexSnapshot,
} from "../../../src/app/stores/link-update-store";

const deferred = vi.hoisted(() => ({
  request: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
  connectLinkUpdate: vi.fn(),
  disconnectLinkUpdate: vi.fn(),
  scheduleLinkUpdateAfterPathChange: vi.fn(),
}));

vi.mock("../../../src/app/stores/link-update-runtime", async () => {
  deferred.request.resolve();
  await deferred.release.promise;
  return { linkUpdateRuntime: deferred };
});

it("preserves the first move’s scan baselines and drops queued moves from an earlier session", async () => {
  const workspaceRoot = "/notes";
  let scanGeneration = 3;
  let treeRevision = 7;
  connectLinkUpdate({
    indexStore: {
      getState: () => ({ scanGeneration, treeRevision }) as LinkUpdateIndexSnapshot,
      subscribe: () => () => {},
    },
    fileService: {} as FileService,
    getWorkspaceRoot: () => workspaceRoot,
  });

  try {
    const first = { kind: "file", from: "/notes/old.md", to: "/notes/earlier.md" } as const;
    const current = { kind: "file", from: "/notes/a.md", to: "/notes/b.md" } as const;
    expect(captureScanGeneration()).toBe(3);
    scheduleLinkUpdateAfterPathChange({ baselineScanGeneration: 3, mapping: first, workspaceRoot });
    await deferred.request.promise;

    // Reopening the same root still expires the earlier workspace session.
    publishLinkWorkspaceSession(true);
    scanGeneration = 4;
    const baselineScanGeneration = captureScanGeneration();
    treeRevision = 8;
    scheduleLinkUpdateAfterPathChange({ baselineScanGeneration, mapping: current, workspaceRoot });
    treeRevision = 9;
    deferred.release.resolve();
    await vi.dynamicImportSettled();

    expect(deferred.connectLinkUpdate).toHaveBeenCalledTimes(1);
    expect(deferred.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledTimes(1);
    expect(deferred.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
      baselineScanGeneration: 4,
      baselineTreeRevision: 8,
      mapping: current,
      workspaceRoot,
    });
  } finally {
    deferred.release.resolve();
    disconnectLinkUpdate();
  }
});
