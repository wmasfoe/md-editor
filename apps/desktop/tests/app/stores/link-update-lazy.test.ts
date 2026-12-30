import type { FileService } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { LinkUpdatePlan } from "../../../src/app/references/link-update-plan";
import type * as LinkUpdateStore from "../../../src/app/stores/link-update-store";
import type { LinkUpdateIndexSnapshot } from "../../../src/app/stores/link-update-store";
import type * as ToastStore from "../../../src/app/stores/toast-store";

const workspaceRoot = "/notes";
const mapping = { kind: "file", from: "/notes/a.md", to: "/notes/b.md" } as const;
const plan: LinkUpdatePlan = { mapping, documentCount: 0, edits: [] };

function mockRuntime() {
  return {
    connectLinkUpdate: vi.fn(),
    disconnectLinkUpdate: vi.fn(),
    scheduleLinkUpdateAfterPathChange: vi.fn(),
    applyPendingPlan: vi.fn().mockResolvedValue({ fixed: 1 }),
    undoLastRepair: vi.fn().mockResolvedValue({ restored: [mapping.from] }),
    retryDroppedUpdates: vi.fn(),
  };
}

let bridge: ReturnType<typeof mockRuntime>;
let release: ReturnType<typeof Promise.withResolvers<void>>;
let load: Mock<() => Promise<{ linkUpdateRuntime: ReturnType<typeof mockRuntime> }>>;
let store: typeof LinkUpdateStore;
let toast: typeof ToastStore;
let index: Pick<LinkUpdateIndexSnapshot, "scanGeneration" | "treeRevision">;
let root: string;

beforeEach(async () => {
  vi.resetModules();
  bridge = mockRuntime();
  release = Promise.withResolvers<void>();
  load = vi.fn(async () => {
    await release.promise;
    return { linkUpdateRuntime: bridge };
  });
  vi.doMock("../../../src/app/stores/link-update-runtime", load);
  store = await import("../../../src/app/stores/link-update-store");
  toast = await import("../../../src/app/stores/toast-store");
  index = { scanGeneration: 3, treeRevision: 7 };
  root = workspaceRoot;
  connect();
});

afterEach(async () => {
  release.resolve();
  await vi.dynamicImportSettled();
  store.disconnectLinkUpdate();
  vi.doUnmock("../../../src/app/stores/link-update-runtime");
});

function connect() {
  store.connectLinkUpdate({
    indexStore: {
      getState: () => index as LinkUpdateIndexSnapshot,
      subscribe: () => () => {},
    },
    fileService: {} as FileService,
    getWorkspaceRoot: () => root,
  });
}

function move(baselineScanGeneration = store.captureScanGeneration()) {
  store.scheduleLinkUpdateAfterPathChange({ baselineScanGeneration, mapping, workspaceRoot });
}

it("preserves the first move’s scan baselines and drops queued moves from an earlier session", async () => {
  expect(load).not.toHaveBeenCalled();
  expect(store.captureScanGeneration()).toBe(3);
  move();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));

  // Reopening the same root still expires the earlier workspace session.
  store.publishLinkWorkspaceSession(true);
  index = { scanGeneration: 4, treeRevision: 8 };
  move();
  index = { scanGeneration: 5, treeRevision: 9 };
  release.resolve();
  await vi.dynamicImportSettled();

  expect(bridge.connectLinkUpdate).toHaveBeenCalledTimes(1);
  expect(bridge.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
    baselineScanGeneration: 4,
    baselineTreeRevision: 8,
    mapping,
    workspaceRoot,
  });
});

it("shares a single cold connection across apply, undo and retry, then dispatches in call order", async () => {
  const { applyPlan, undoLast, retry } = store.useLinkUpdateStore.getState();
  const undo = undoLast();
  store.useLinkUpdateStore.setState({ mergedPlan: plan, pendingPlans: [plan], dialogOpen: true });
  const apply = applyPlan(["chosen"]);
  retry();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect(bridge.connectLinkUpdate).not.toHaveBeenCalled();
  expect(bridge.applyPendingPlan).not.toHaveBeenCalled();
  release.resolve();

  await expect(undo).resolves.toEqual({ restored: [mapping.from] });
  await expect(apply).resolves.toEqual({ fixed: 1 });
  expect(bridge.connectLinkUpdate).toHaveBeenCalledTimes(1);
  expect(bridge.applyPendingPlan).toHaveBeenCalledWith(["chosen"]);
  expect(bridge.undoLastRepair.mock.invocationCallOrder[0]).toBeLessThan(
    bridge.applyPendingPlan.mock.invocationCallOrder[0]!,
  );
  expect(bridge.applyPendingPlan.mock.invocationCallOrder[0]).toBeLessThan(
    bridge.retryDroppedUpdates.mock.invocationCallOrder[0]!,
  );
  expect(store.useLinkUpdateStore.getState().mergedPlan).toBe(plan);
});

it.each(["same-root publication", "root change", "host replacement"])(
  "invalidates cold actions on %s",
  async (invalidation) => {
    const { applyPlan, undoLast, retry } = store.useLinkUpdateStore.getState();
    store.useLinkUpdateStore.setState({ mergedPlan: plan, pendingPlans: [plan], dialogOpen: true });
    const apply = applyPlan(["stale"]);
    const undo = undoLast();
    retry();
    if (invalidation === "same-root publication") store.publishLinkWorkspaceSession(true);
    else if (invalidation === "root change") root = "/other";
    else connect();
    const nextPlan = { ...plan };
    store.useLinkUpdateStore.setState({ mergedPlan: nextPlan });
    const next = applyPlan(["current"]);
    release.resolve();

    await expect(apply).resolves.toBeNull();
    await expect(undo).resolves.toBeNull();
    await expect(next).resolves.toEqual({ fixed: 1 });
    expect(bridge.connectLinkUpdate).toHaveBeenCalledTimes(1);
    expect(bridge.applyPendingPlan).toHaveBeenCalledWith(["current"]);
    expect(bridge.undoLastRepair).not.toHaveBeenCalled();
    expect(bridge.retryDroppedUpdates).not.toHaveBeenCalled();
  },
);

it.each(["clear", "closeDialog"] as const)(
  "%s discards cold plans and queued move receipts",
  async (action) => {
    const { applyPlan } = store.useLinkUpdateStore.getState();
    store.useLinkUpdateStore.setState({
      mergedPlan: plan,
      pendingPlans: [plan],
      dialogOpen: true,
      status: "ready",
    });
    const apply = applyPlan();
    move();
    store.useLinkUpdateStore.getState()[action]();
    expect(store.useLinkUpdateStore.getState()).toMatchObject({
      pendingPlans: [],
      mergedPlan: null,
      status: "idle",
    });
    // A later move still reaches the same runtime.
    move(4);
    release.resolve();
    await expect(apply).resolves.toBeNull();
    expect(bridge.applyPendingPlan).not.toHaveBeenCalled();
    expect(bridge.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
      baselineScanGeneration: 4,
      baselineTreeRevision: 7,
      mapping,
      workspaceRoot,
    });
  },
);

it.each(["closeDialog", "dismissDialog"] as const)(
  "%s cancels a cold locked apply and preserves its plan",
  async (action) => {
    store.useLinkUpdateStore.setState({
      lockedPlan: plan,
      reviewingLocked: true,
      dialogOpen: true,
    });
    const { applyPlan, openLockedPlan } = store.useLinkUpdateStore.getState();
    const apply = applyPlan();
    store.useLinkUpdateStore.getState()[action]();
    expect(store.useLinkUpdateStore.getState().dialogOpen).toBe(false);
    openLockedPlan();
    release.resolve();

    await expect(apply).resolves.toBeNull();
    expect(store.useLinkUpdateStore.getState().lockedPlan).toBe(plan);
    expect(bridge.applyPendingPlan).not.toHaveBeenCalled();
  },
);

it("keeps the checklist and original move receipts available after a load failure", async () => {
  store.useLinkUpdateStore.setState({ mergedPlan: plan, pendingPlans: [plan], dialogOpen: true });
  const apply = store.useLinkUpdateStore.getState().applyPlan();
  move();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  release.reject(new Error("Failed to load file:///private/notes/runtime.js"));
  await expect(apply).resolves.toBeNull();
  expect(store.useLinkUpdateStore.getState().mergedPlan).toBe(plan);
  const failure = toast.useToastStore.getState().toast;
  expect(failure?.message).toBe(t("common.loadFailed"));
  expect(failure?.action?.label).toBe(t("linksRepair.retry"));
  expect(bridge.connectLinkUpdate).not.toHaveBeenCalled();

  release = Promise.withResolvers<void>();
  release.resolve();
  failure?.action?.run();
  await vi.dynamicImportSettled();
  expect(load).toHaveBeenCalledTimes(2);
  expect(bridge.connectLinkUpdate).toHaveBeenCalledTimes(1);
  expect(bridge.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
    baselineScanGeneration: 3,
    baselineTreeRevision: 7,
    mapping,
    workspaceRoot,
  });
  await expect(store.useLinkUpdateStore.getState().applyPlan()).resolves.toEqual({ fixed: 1 });
});

it("explicitly rejects a removal captured without a runtime and does not load the chunk", () => {
  const commit = store.captureRetryRemoval();
  const edit = {} as LinkUpdatePlan["edits"][number];
  expect(
    commit(
      new Map([
        ["first", edit],
        ["second", edit],
      ]),
    ),
  ).toEqual({
    removed: 0,
    rejected: ["first", "second"],
  });
  expect(load).not.toHaveBeenCalled();
});
