/**
 * @file link-update-store.test.ts
 * @description
 * S1–S9：移动/改名后的链接修复计划队列（触发、等待索引、提示、放弃、清空）。
 *
 * 除 S1d 用真实索引 store + 真实文件树跑整条接线外，其余用假索引 store 精确控制
 * 「扫描中 / ready / 整轮失败」的时序——真实扫描的时长不该决定这些断言的成败。
 */
import { dirname, type FileService, type MarkdownFileTreeNode } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import { create } from "zustand";
import {
  extractReferenceSource,
  referenceRetryDigest,
} from "../../../src/app/references/reference-extraction";
import type { ReferenceIndexDocument } from "../../../src/app/references/reference-index";
import {
  buildLinkUpdatePlan,
  type PathMoveMapping,
} from "../../../src/app/references/link-update-plan";
import { linkUpdateEditKey } from "../../../src/app/references/link-update-edit-key";
import type { ReferenceScannerPorts } from "../../../src/app/references/reference-scanner";
import { documentEditLock, runtime } from "../../../src/app/runtime/editor-runtime";
import * as workspaceOperations from "../../../src/app/runtime/workspace-operations";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import {
  captureRetryRemoval,
  captureScanGeneration,
  publishLinkWorkspaceSession,
  scheduleLinkUpdateAfterPathChange,
  connectLinkUpdate,
  disconnectLinkUpdate,
  loadLinkUpdateRuntime,
  useLinkUpdateStore,
  type LinkUpdateIndexPort,
  type LinkUpdateIndexSnapshot,
  type WorkspacePathsExistChecker,
} from "../../../src/app/stores/link-update-store";
import type { ReferenceIndexStatus } from "../../../src/app/stores/reference-index-store";
import { createReferenceIndexStore } from "../../../src/app/stores/reference-index-store";
import { useToastStore } from "../../../src/app/stores/toast-store";
import type { WorkspaceTextEditPayload, WorkspaceTextEditResult } from "../../../src/types";

const ROOT = "/ws";

const MOVE_B_TO_C: PathMoveMapping = {
  kind: "file",
  from: `${ROOT}/docs/b.md`,
  to: `${ROOT}/docs/c.md`,
};
const MOVE_B_TO_X: PathMoveMapping = {
  kind: "file",
  from: `${ROOT}/docs/b.md`,
  to: `${ROOT}/docs/x.md`,
};
const MOVE_C_TO_Y: PathMoveMapping = {
  kind: "file",
  from: `${ROOT}/docs/c.md`,
  to: `${ROOT}/docs/y.md`,
};

/** 用真实抽取器建文档：引用、行号与 occurrence 必须与索引同源。 */
function document(path: string, markdown: string): ReferenceIndexDocument {
  const extraction = extractReferenceSource(markdown);
  return {
    path,
    markdown,
    references: extraction.references,
    referenceLines: extraction.lines,
    referenceOccurrences: extraction.occurrences,
    ...(extraction.references.length ? { retrySourceDigest: referenceRetryDigest(markdown) } : {}),
    source: "disk",
  };
}

/** 移动 `b.md → c.md` 之后的索引文档：a.md 仍引用旧的裸文件名 `b.md`。 */
function renamedDocuments(): ReferenceIndexDocument[] {
  return [document(`${ROOT}/docs/a.md`, "见 [b](b.md)\n"), document(`${ROOT}/docs/c.md`, "# C\n")];
}

/** 只认给定路径的批量存在性端口。 */
function existingPaths(...paths: string[]): WorkspacePathsExistChecker {
  const allowed = new Set(paths);
  return async (_rootPath, candidates) => candidates.map((path) => allowed.has(path));
}

/**
 * 假索引 store：只实现链接更新用到的端口。
 *
 * `beginScan()` / `completeScan()` 手工推进「扫描中 → ready」，`scanned: false` 模拟
 * 从未打开过关系视图的冷启动；`start()` 复刻真实 store 的「幂等起第一轮扫描并等它完成」。
 */
function createFakeIndexStore(options: {
  readonly workspaceRoot: string | null;
  readonly documents?: readonly ReferenceIndexDocument[];
  readonly scanned?: boolean;
}) {
  const baseDocuments = options.documents ?? [];
  let finishScan: (() => void) | null = null;

  const store = create<LinkUpdateIndexSnapshot>()((set, get) => ({
    status: options.scanned === false ? "empty" : "ready",
    scanGeneration: options.scanned === false ? 0 : 1,
    treeRevision: 0,
    scanTreeRevision: 0,
    workspaceRoot: options.workspaceRoot,
    documents: options.scanned === false ? [] : baseDocuments,
    start: async () => {
      if (get().status !== "empty") return;
      beginScan();
      await new Promise<void>((resolve) => {
        finishScan = resolve;
      });
    },
    waitForReadyAfter: (afterGeneration, timeoutMs = 5000, afterTreeRevision = 0) =>
      waitForGeneration(
        () => store.getState(),
        (listener) => store.subscribe(() => listener()),
        afterGeneration,
        timeoutMs,
        afterTreeRevision,
      ),
  }));

  function beginScan(): void {
    // 与真实 store 同语义：扫描启动时记录「这一轮读的是哪一版树」。
    store.setState({
      status: "scanning",
      scanGeneration: store.getState().scanGeneration + 1,
      scanTreeRevision: store.getState().treeRevision,
    });
  }

  /** 模拟一次树刷新（移动/重命名后的 `set({folder})`）：修订号前进。 */
  function bumpTreeRevision(): void {
    store.setState({ treeRevision: store.getState().treeRevision + 1 });
  }

  function completeScan(documents: readonly ReferenceIndexDocument[] = baseDocuments): void {
    store.setState({ status: "ready", documents, workspaceRoot: options.workspaceRoot });
    const finish = finishScan;
    finishScan = null;
    finish?.();
  }

  const port: LinkUpdateIndexPort = {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(() => listener(store.getState())),
  };

  return {
    port,
    store,
    beginScan,
    bumpTreeRevision,
    completeScan,
    setWorkspaceRoot: (root: string | null) => store.setState({ workspaceRoot: root }),
  };
}

/** 与索引 store 同语义的最小等待实现（代次更大 + 树足够新 + ready；超时为 false）。 */
function waitForGeneration(
  snapshot: () => LinkUpdateIndexSnapshot,
  subscribe: (listener: () => void) => () => void,
  afterGeneration: number,
  timeoutMs: number,
  afterTreeRevision: number,
): Promise<boolean> {
  const satisfied = (): boolean => {
    const state = snapshot();
    return (
      state.status === "ready" &&
      state.scanGeneration > afterGeneration &&
      state.scanTreeRevision >= afterTreeRevision
    );
  };
  if (satisfied()) return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | null = null;
    const settle = (value: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
      resolve(value);
    };
    unsubscribe = subscribe(() => {
      if (satisfied()) settle(true);
    });
    timer = setTimeout(() => settle(false), timeoutMs);
  });
}

function connect(
  index: ReturnType<typeof createFakeIndexStore>,
  checkWorkspacePathsExist: WorkspacePathsExistChecker,
): void {
  connectLinkUpdate({
    indexStore: index.port,
    fileService: {} as unknown as FileService,
    getWorkspaceRoot: () => ROOT,
    checkWorkspacePathsExist,
  });
}

/** 排一次移动并让假索引走完一轮扫描。 */
async function runMove(
  index: ReturnType<typeof createFakeIndexStore>,
  mapping: PathMoveMapping,
  baselineScanGeneration: number,
  documents: readonly ReferenceIndexDocument[] = renamedDocuments(),
): Promise<void> {
  index.beginScan();
  scheduleLinkUpdateAfterPathChange({ baselineScanGeneration, mapping, workspaceRoot: ROOT });
  index.completeScan(documents);
}

function pendingPlans() {
  return useLinkUpdateStore.getState().pendingPlans;
}

/** 静默路径的诊断日志钩子（S9）：每次都拦下，既断言存在也不污染测试输出。 */
let debugSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  attachMainWindowWorkspaceSession();
  await loadLinkUpdateRuntime();
});

beforeEach(() => {
  disconnectLinkUpdate();
  useToastStore.getState().showToast(null);
  debugSpy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

afterEach(() => {
  disconnectLinkUpdate();
  useToastStore.getState().showToast(null);
  useFileTreeStore.setState({ folder: null });
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "link-update-store.test.reset" },
  );
  vi.restoreAllMocks();
});

describe("link update store 触发", () => {
  it("未连接时调度与取样都是 no-op", () => {
    expect(captureScanGeneration()).toBe(0);

    scheduleLinkUpdateAfterPathChange({
      baselineScanGeneration: 0,
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
    });

    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().status).toBe("idle");
  });

  it("S1 索引 scanning 时不计算，本轮 ready 后只算一次", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    // 树变化已经让索引进入新一轮（代次 2），移动前的基线是 1。
    index.beginScan();
    scheduleLinkUpdateAfterPathChange({
      baselineScanGeneration: 1,
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
    });

    expect(useLinkUpdateStore.getState().status).toBe("waiting");
    expect(pendingPlans()).toEqual([]);
    expect(useToastStore.getState().toast).toBeNull();

    index.completeScan(documents);

    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
    expect(pendingPlans()[0]!.edits.map((edit) => edit.newRawTarget)).toEqual(["c.md"]);
    expect(useLinkUpdateStore.getState().status).toBe("ready");
    expect(useToastStore.getState().toast?.message).toBe("1 个文档的 1 处链接可修复");
  });

  it("S1b 从未打开过关系视图时移动 → 启动索引并等新扫描完成", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents, scanned: false });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    scheduleLinkUpdateAfterPathChange({
      baselineScanGeneration: 0,
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
    });

    // 冷启动：调度自己把第一轮扫描拉起来。
    expect(index.store.getState().status).toBe("scanning");
    expect(index.store.getState().scanGeneration).toBe(1);
    expect(pendingPlans()).toEqual([]);

    index.completeScan(documents);

    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
    expect(pendingPlans()[0]!.mapping).toEqual(MOVE_B_TO_C);
  });

  it("S1c 旧 ready 的代次没有前进时继续等待，不提前计算", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    scheduleLinkUpdateAfterPathChange({
      baselineScanGeneration: 1,
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
    });

    await Promise.resolve();
    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().status).toBe("waiting");

    index.beginScan();
    index.completeScan(documents);

    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
  });

  it("S2 等索引超时先静默丢弃，索引稍后 ready 时自动重算（不需要用户手动做任何事）", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      await vi.advanceTimersByTimeAsync(5000);

      // 超时只是「还没算完」：不弹「没算出来」的提示，只留诊断日志。
      expect(pendingPlans()).toEqual([]);
      expect(useLinkUpdateStore.getState().status).toBe("idle");
      expect(useToastStore.getState().toast).toBeNull();
      expect(debugSpy).toHaveBeenCalled();

      // 这一轮扫描终于 ready：条目自动重新入队，用户照常收到修复提示。
      index.completeScan(documents);
      await vi.advanceTimersByTimeAsync(0);

      expect(pendingPlans()).toHaveLength(1);
      expect(useToastStore.getState().toast?.message).toBe("1 个文档的 1 处链接可修复");
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2b 索引整轮失败时提示一次，提示里的重试能拿回计划", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      index.store.setState({ status: "error" as ReferenceIndexStatus });
      await vi.advanceTimersByTimeAsync(5000);

      // 真失败不能静默：告诉用户有一次修复没算出来，并给一个重试入口。
      expect(pendingPlans()).toEqual([]);
      const notice = useToastStore.getState().toast;
      expect(notice?.message).toBe(t("linksRepair.indexUnavailable"));
      expect(notice?.action?.label).toBe(t("linksRepair.retry"));

      notice!.action!.run();
      await vi.advanceTimersByTimeAsync(0);
      // 索引仍然是 error：重新入队后继续等，不会凭空给出不完整的计划。
      expect(pendingPlans()).toEqual([]);
      expect(useLinkUpdateStore.getState().status).toBe("waiting");

      index.completeScan(documents);
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingPlans()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2c 计划计算抛错只留手动重试，索引 ready 不会自发重算（避免同一份索引无限失败）", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    let fail = true;
    connect(index, async (_rootPath, paths) => {
      if (fail) throw new Error("boom");
      return paths.map(() => true);
    });

    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(useLinkUpdateStore.getState().status).toBe("idle"));
    expect(pendingPlans()).toEqual([]);

    // 索引再来一轮 ready：这次就算能算成功，自动重算也不该被触发（`cause === "plan"`）。
    fail = false;
    index.beginScan();
    index.completeScan(documents);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pendingPlans()).toEqual([]);

    // 手动重试才重新入队，且这一轮能算出计划。
    useLinkUpdateStore.getState().retry();
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
  });

  it("S2d 自动重算有次数上限：连续超时后停止空转，改弹手动重试提示", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });

      // 忙碌工作区：每一轮扫描都超过 5s 等待窗口。条目超时后进 retryable，
      // 扫描一 ready 就被自动重新入队，但下一轮扫描又立刻开始 → 再超时。
      // 前两次超时后自动重入队（第 2、3 次尝试），不弹提示。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        expect(pendingPlans()).toEqual([]);
        expect(useToastStore.getState().toast).toBeNull();
        index.completeScan(documents); // ready → 自动重入队（异步）
        index.beginScan(); // 下一轮扫描已经开始：重入队的等待继续挂着
        await vi.advanceTimersByTimeAsync(0);
      }

      // 第三次超时：次数用尽，不再自动重算，改弹带重试入口的提示。
      await vi.advanceTimersByTimeAsync(5000);
      expect(pendingPlans()).toEqual([]);
      expect(useLinkUpdateStore.getState().status).toBe("idle");
      const notice = useToastStore.getState().toast;
      expect(notice?.message).toBe(t("linksRepair.indexTooSlow"));
      expect(notice?.action?.label).toBe(t("linksRepair.retry"));

      // 索引稍后 ready 也不会自动重算（条目已是 exhausted）。
      index.completeScan(documents);
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingPlans()).toEqual([]);

      // 手动重试重置计数：这一轮能算出计划。
      notice!.action!.run();
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingPlans()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2e 移动进行中启动的旧树扫描不产出旧路径计划（等读到移动后的树）", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    // 一轮扫描在移动**之前**就启动了（保存/外部变更触发）：它读的还是旧树。
    index.beginScan();
    const oldScanTreeRevision = index.store.getState().scanTreeRevision;

    // 移动完成：树刷新（修订号前进），随后入队。
    index.bumpTreeRevision();
    scheduleLinkUpdateAfterPathChange({
      baselineScanGeneration: 1,
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
    });

    // 旧扫描完成：代次更新，但读的是移动前的树——不能据此产出计划。
    index.completeScan(documents);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(oldScanTreeRevision).toBeLessThan(index.store.getState().treeRevision);
    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().status).toBe("waiting");

    // 移动后的新一轮扫描（读到新树）ready：计划照常产出。
    index.beginScan();
    index.completeScan(documents);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pendingPlans()).toHaveLength(1);
    expect(pendingPlans()[0]!.edits.map((edit) => edit.newRawTarget)).toEqual(["c.md"]);
  });

  it("S2f M1 用尽次数时队列里还有 M2：提示先被吞掉，M2 排空后补弹重试入口", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`, `${ROOT}/docs/y.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        index.completeScan(documents);
        index.beginScan();
        await vi.advanceTimersByTimeAsync(0);
      }

      // M2 晚 2s 入队：M1 第三次超时的那一刻，M2 还在队列里等索引。
      await vi.advanceTimersByTimeAsync(2000);
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 2,
        mapping: MOVE_C_TO_Y,
        workspaceRoot: ROOT,
      });
      await vi.advanceTimersByTimeAsync(3000);

      // M1 已用尽次数，但屏幕上还有修复入口在展示：不能顶掉它，也不能静默消失。
      expect(useToastStore.getState().toast).toBeNull();
      expect(useLinkUpdateStore.getState().status).toBe("waiting");

      // M2 这一轮算出空计划 → 队列排空 → M1 的重试入口必须补弹。
      index.completeScan([
        document(`${ROOT}/docs/a.md`, "# A\n"),
        document(`${ROOT}/docs/y.md`, "# Y\n"),
      ]);
      await vi.advanceTimersByTimeAsync(0);

      expect(useLinkUpdateStore.getState().status).toBe("idle");
      const notice = useToastStore.getState().toast;
      expect(notice?.message).toBe(t("linksRepair.indexTooSlow"));
      expect(notice?.action?.label).toBe(t("linksRepair.retry"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2g 清单打开时用尽次数的提示被吞掉，收起清单后补弹", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        index.completeScan(documents);
        index.beginScan();
        await vi.advanceTimersByTimeAsync(0);
      }

      useLinkUpdateStore.getState().openDialog();
      await vi.advanceTimersByTimeAsync(5000);

      // 清单开着：顶掉它会被当成「用户放弃队列」，所以先不提示。
      expect(useToastStore.getState().toast).toBeNull();

      useLinkUpdateStore.getState().dismissDialog();
      expect(useToastStore.getState().toast?.message).toBe(t("linksRepair.indexTooSlow"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2h 第 3 次尝试撞上整轮扫描失败时提示「刷新失败」而不是「刷新太慢」", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        index.completeScan(documents);
        index.beginScan();
        await vi.advanceTimersByTimeAsync(0);
      }

      // 第三次尝试期间整轮扫描失败（权限 / 读目录错误）：文案不能说成「太慢」。
      index.store.setState({ status: "error" as ReferenceIndexStatus });
      await vi.advanceTimersByTimeAsync(5000);

      const notice = useToastStore.getState().toast;
      expect(notice?.message).toBe(t("linksRepair.indexUnavailable"));
      expect(notice?.action?.label).toBe(t("linksRepair.retry"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("S2i 读旧树的 ready 不重新入队（不白烧尝试次数）", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      // 一轮读旧树的扫描在移动前启动，移动后的树让修订号前进。
      index.beginScan();
      index.bumpTreeRevision();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(useLinkUpdateStore.getState().status).toBe("idle");

      // 旧树 ready 反复出现：一次都不该重新入队，否则这次移动的尝试机会就白烧了。
      for (let round = 0; round < 3; round += 1) {
        index.completeScan(documents);
        await vi.advanceTimersByTimeAsync(0);
        expect(useLinkUpdateStore.getState().status).toBe("idle");
        expect(pendingPlans()).toEqual([]);
      }

      // 读到新树的那一轮才重新入队（attempts=2），之后仍需两次超时才用尽次数。
      index.beginScan();
      index.completeScan(documents);
      index.beginScan();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(useToastStore.getState().toast).toBeNull();

      index.completeScan(documents);
      index.beginScan();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(useToastStore.getState().toast?.message).toBe(t("linksRepair.indexTooSlow"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("S3 计划为空时不弹提示，只留诊断日志", async () => {
    const documents = [
      document(`${ROOT}/docs/a.md`, "# A\n"),
      document(`${ROOT}/docs/c.md`, "# C\n"),
    ];
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    await runMove(index, MOVE_B_TO_C, 1, documents);

    await vi.waitFor(() => expect(useLinkUpdateStore.getState().status).toBe("idle"));
    expect(pendingPlans()).toEqual([]);
    expect(useToastStore.getState().toast).toBeNull();
    expect(debugSpy.mock.calls.flat().join(" ")).toContain("没有可安全修复的链接");
  });
});

describe("link update store 提示与放弃", () => {
  it("S4 提示动作打开对话框；关闭对话框清空队列", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));

    const toast = useToastStore.getState().toast;
    expect(toast?.action?.label).toBe("查看并修复链接");
    toast!.action!.run();
    expect(useLinkUpdateStore.getState().dialogOpen).toBe(true);
    expect(pendingPlans()).toHaveLength(1);

    useLinkUpdateStore.getState().closeDialog();
    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().mergedPlan).toBeNull();
  });

  it("S10 修复提示超时后自动放弃队列（编辑器本地隐藏不回写 store）", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      await runMove(index, MOVE_B_TO_C, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingPlans()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(12_500);
      expect(pendingPlans()).toEqual([]);
      expect(useLinkUpdateStore.getState().mergedPlan).toBeNull();
      expect(useToastStore.getState().toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("S4 忽略提示（showToast(null)）同样清空整个队列", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));

    useToastStore.getState().showToast(null);

    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().status).toBe("idle");
  });

  it("S5 根目录切换清空队列", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));

    index.setWorkspaceRoot("/other");

    await vi.waitFor(() => expect(pendingPlans()).toEqual([]));
    expect(useLinkUpdateStore.getState().status).toBe("idle");
    expect(useToastStore.getState().toast).toBeNull();
  });

  it("S4b dismissDialog 只收起窗口，不丢弃队列（应用成功后使用）", async () => {
    const documents = renamedDocuments();
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/c.md`));

    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));

    useLinkUpdateStore.getState().openDialog();
    useLinkUpdateStore.getState().dismissDialog();

    expect(useLinkUpdateStore.getState().dialogOpen).toBe(false);
    // 与 `closeDialog` 的区别正在这里：计划还在，撤销/重试都还能继续。
    expect(pendingPlans()).toHaveLength(1);
    expect(useLinkUpdateStore.getState().mergedPlan).not.toBeNull();
  });
});

describe("link update store 队列", () => {
  it("S6 连续两次移动保留两个计划，提示计数取并集", async () => {
    const documents = [
      document(`${ROOT}/docs/a.md`, "[b](b.md) [c](c.md)\n"),
      document(`${ROOT}/docs/x.md`, "# X\n"),
      document(`${ROOT}/docs/y.md`, "# Y\n"),
    ];
    const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
    connect(index, existingPaths(`${ROOT}/docs/x.md`, `${ROOT}/docs/y.md`));

    await runMove(index, MOVE_B_TO_X, 1, documents);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));

    await runMove(index, MOVE_C_TO_Y, 2, documents);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(2));

    const merged = useLinkUpdateStore.getState().mergedPlan!;
    expect(merged.edits.map((edit) => edit.newRawTarget)).toEqual(["x.md", "y.md"]);
    expect(merged.documentCount).toBe(1);
    expect(useToastStore.getState().toast?.message).toBe("1 个文档的 2 处链接可修复");
  });

  it("S9 超时后手动 retry 会重新等索引，并在本轮 ready 后算出计划", async () => {
    vi.useFakeTimers();
    try {
      const documents = renamedDocuments();
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      connect(index, existingPaths(`${ROOT}/docs/c.md`));

      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_C,
        workspaceRoot: ROOT,
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(pendingPlans()).toEqual([]);

      // 索引仍未 ready 时手动重试：重新入队并继续等，不靠上一轮的 ready 蒙过去。
      useLinkUpdateStore.getState().retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingPlans()).toEqual([]);
      expect(useLinkUpdateStore.getState().status).toBe("waiting");

      index.completeScan(documents);
      await vi.advanceTimersByTimeAsync(0);

      expect(pendingPlans()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("真实接线（S1d / S12）", () => {
  /** 内存工作区：文件内容 + 目录树，两个 store 都读同一份事实。 */
  function createWorkspace(files: ReadonlyMap<string, string>) {
    const contents = new Map(files);
    const nodes = (): MarkdownFileTreeNode[] =>
      [...contents.entries()].map(([path, markdown]) => ({
        name: path.split("/").pop() ?? path,
        path,
        kind: "markdown" as const,
        mtimeMs: 1_000,
        size: markdown.length,
      }));

    const showFolder = (): void => {
      useFileTreeStore.setState({
        folder: {
          rootPath: ROOT,
          rootName: "ws",
          tree: { kind: "directory", name: "ws", path: ROOT, children: nodes() },
        },
      });
    };

    const fileService = {
      async renameTreeItem(input: { readonly path: string; readonly name: string }) {
        const nextPath = `${dirname(input.path)}/${input.name}`;
        const markdown = contents.get(input.path);
        if (markdown !== undefined) {
          contents.delete(input.path);
          contents.set(nextPath, markdown);
        }
        showFolder();
        return { folder: useFileTreeStore.getState().folder!, affectedPath: nextPath };
      },
    } as unknown as FileService;

    const ports: ReferenceScannerPorts = {
      async listMarkdownPaths(rootPath) {
        const folder = useFileTreeStore.getState().folder;
        if (!folder || folder.rootPath !== rootPath) return [];
        return (folder.tree.children ?? []).map((node) => ({
          path: node.path,
          mtimeMs: node.mtimeMs,
          size: node.size,
        }));
      },
      async readMarkdownFile(path) {
        const markdown = contents.get(path);
        if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
        return { markdown, version: `v:${path}` };
      },
      async checkPathExists() {
        return false;
      },
    };

    return { fileService, ports, showFolder };
  }

  it("文件树在 set({folder}) 之前取样基线，重命名后的计划在新一轮 ready 时出现", async () => {
    const workspace = createWorkspace(
      new Map([
        [`${ROOT}/docs/a.md`, "见 [b](b.md)\n"],
        [`${ROOT}/docs/b.md`, "# B\n"],
      ]),
    );
    workspace.showFolder();

    const indexStore = createReferenceIndexStore({ ports: workspace.ports });
    connectLinkUpdate({
      indexStore,
      fileService: workspace.fileService,
      getWorkspaceRoot: () => useFileTreeStore.getState().folder?.rootPath ?? null,
      checkWorkspacePathsExist: existingPaths(`${ROOT}/docs/c.md`),
    });

    try {
      // 索引先跑完一轮（代次 1），此时移动前的基线就是 1。
      await indexStore.getState().start();
      expect(captureScanGeneration()).toBe(1);

      const node = { name: "b.md", path: `${ROOT}/docs/b.md`, kind: "markdown" as const };
      await useFileTreeStore.getState().renameTreeItem(workspace.fileService, node, "c.md");

      // 树变化让索引进入代次 2；计划必须等它 ready（基线若取错就会一直等不到）。
      expect(indexStore.getState().scanGeneration).toBe(2);

      await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
      expect(pendingPlans()[0]!.edits.map((edit) => edit.newRawTarget)).toEqual(["c.md"]);
      expect(useToastStore.getState().toast?.message).toBe("1 个文档的 1 处链接可修复");
    } finally {
      indexStore.getState().dispose();
    }
  });
});

/**
 * 应用/撤销用的内存宿主端口。
 *
 * 与原生同语义：版本不匹配即整批拒绝；这里只关心 store 的队列与提示，不重复验证原生回滚。
 */
function createApplyPorts(files: Readonly<Record<string, string>>) {
  const contents = new Map(Object.entries(files));
  const writeBatches: WorkspaceTextEditPayload[][] = [];
  const changed: string[][] = [];
  // 可切换的写入失败开关：模拟「读取之后、写入之前」原生复验失败（TOCTOU 窗口）。
  const state = { failWrites: false };

  return {
    contents,
    writeBatches,
    changed,
    state,
    ports: {
      // 测试不挂载编辑器：打开文档一律不可写（apply 会跳过并计数）。
      getRendererPorts: () => ({ status: "unavailable", reason: "editor-not-mounted" }) as const,
      readClosedDocument: async (path: string) => {
        const markdown = contents.get(path);
        if (markdown === undefined) throw new Error(`ENOENT: ${path}`);
        return { path, markdown, version: `v:${markdown}` };
      },
      writeClosedDocuments: async (edits: readonly WorkspaceTextEditPayload[]) => {
        writeBatches.push(edits.map((edit) => ({ ...edit })));
        const applied = [];
        for (const edit of edits) {
          const before = contents.get(edit.path);
          if (state.failWrites || before === undefined || `v:${before}` !== edit.expectedVersion) {
            return {
              applied: [],
              failure: { path: edit.path, phase: "conflict", code: "target-changed" },
              rollback: { restored: [], failed: [] },
            };
          }
          contents.set(edit.path, edit.markdown);
          applied.push({ path: edit.path, version: `v:${edit.markdown}` });
        }
        return { applied, failure: null, rollback: null };
      },
      markDocumentsChanged: (paths: readonly string[]) => {
        changed.push([...paths]);
      },
    },
  };
}

describe("link update store 应用与撤销", () => {
  /** 排一次移动（计划：a.md 的 `b.md` → `c.md`）并让假索引走完一轮扫描。 */
  async function queueOnePlan(custom: Partial<Parameters<typeof connectLinkUpdate>[0]> = {}) {
    const index = createFakeIndexStore({
      workspaceRoot: ROOT,
      documents: renamedDocuments(),
    });
    const host = createApplyPorts({ [`${ROOT}/docs/a.md`]: "见 [b](b.md)\n" });
    connectLinkUpdate({
      indexStore: index.port,
      fileService: {} as unknown as FileService,
      getWorkspaceRoot: () => ROOT,
      checkWorkspacePathsExist: existingPaths(`${ROOT}/docs/c.md`),
      ...host.ports,
      ...custom,
    });
    await runMove(index, MOVE_B_TO_C, 1);
    await vi.waitFor(() => expect(pendingPlans()).toHaveLength(1));
    return { ...host, index };
  }

  it("retains an all-locked plan for explicit retry without leaving an undo action", async () => {
    const host = await queueOnePlan();
    const source = { filePath: `${ROOT}/docs/a.md`, documentGeneration: 1 };
    documentEditLock.setLocked(source, true);
    try {
      expect(await useLinkUpdateStore.getState().applyPlan()).toMatchObject({
        fixed: 0,
        lockedDocuments: 1,
      });
      expect(host.writeBatches).toEqual([]);
      expect(useLinkUpdateStore.getState().lockedPlan?.edits).toHaveLength(1);
      expect(useLinkUpdateStore.getState().canUndo).toBe(false);
      expect(useToastStore.getState().toast?.action?.label).not.toBe("撤销");
      documentEditLock.setLocked(source, false);
      expect(host.writeBatches).toEqual([]);
      useLinkUpdateStore.getState().openLockedPlan();
      const lockedPlan = useLinkUpdateStore.getState().lockedPlan;
      const unbound = vi
        .spyOn(workspaceOperations, "getWorkspaceSession")
        .mockReturnValue(undefined);
      try {
        expect(await useLinkUpdateStore.getState().applyPlan()).toBeNull();
        expect(useLinkUpdateStore.getState().lockedPlan).toBe(lockedPlan);
        expect(useLinkUpdateStore.getState().canUndo).toBe(false);
        expect(host.writeBatches).toEqual([]);
      } finally {
        unbound.mockRestore();
      }
      expect(await useLinkUpdateStore.getState().applyPlan()).toMatchObject({ fixed: 1 });
      expect(useLinkUpdateStore.getState().lockedPlan).toBeNull();
      expect(useLinkUpdateStore.getState().canUndo).toBe(true);
      expect(host.writeBatches).toHaveLength(1);
    } finally {
      documentEditLock.setLocked(source, false);
    }
  });

  it("fences a locked retry across a subsequent lock and unlock during target validation", async () => {
    let block = false;
    let complete: ((value: boolean[]) => void) | undefined;
    const host = await queueOnePlan({
      checkWorkspacePathsExist: async (_root, paths) =>
        block
          ? new Promise<boolean[]>((resolve) => {
              complete = resolve;
            })
          : paths.map(() => true),
    });
    const source = { filePath: `${ROOT}/docs/a.md`, documentGeneration: 1 };
    documentEditLock.setLocked(source, true);
    try {
      await useLinkUpdateStore.getState().applyPlan();
      documentEditLock.setLocked(source, false);
      useLinkUpdateStore.getState().openLockedPlan();
      block = true;
      const pending = useLinkUpdateStore.getState().applyPlan();
      expect(complete).toBeTypeOf("function");
      documentEditLock.setLocked(source, true);
      documentEditLock.setLocked(source, false);
      complete?.([true]);
      expect(await pending).toMatchObject({ fixed: 0, lockedDocuments: 1 });
      expect(host.writeBatches).toHaveLength(0);
      expect(useLinkUpdateStore.getState().lockedPlan?.edits).toHaveLength(1);
      block = false;
      expect(await useLinkUpdateStore.getState().applyPlan()).toMatchObject({ fixed: 1 });
    } finally {
      documentEditLock.setLocked(source, false);
    }
  });

  it("follows a second rename of the retained destination and keeps the original selection ID", async () => {
    const host = await queueOnePlan({
      checkWorkspacePathsExist: async (_root, paths) => paths.map(() => true),
    });
    const source = { filePath: `${ROOT}/docs/a.md`, documentGeneration: 1 };
    documentEditLock.setLocked(source, true);
    try {
      await useLinkUpdateStore.getState().applyPlan();
      const first = useLinkUpdateStore.getState().lockedPlan!.edits[0]!;
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: captureScanGeneration(),
        workspaceRoot: ROOT,
        mapping: MOVE_C_TO_Y,
      });
      const next = useLinkUpdateStore.getState().lockedPlan!.edits[0]!;
      expect(linkUpdateEditKey(next)).toBe(linkUpdateEditKey(first));
      expect(next.newRawTarget).toBe("y.md");
      documentEditLock.setLocked(source, false);
      useLinkUpdateStore.getState().openLockedPlan();
      expect(
        await useLinkUpdateStore.getState().applyPlan([linkUpdateEditKey(first)]),
      ).toMatchObject({ fixed: 1 });
      expect(host.contents.get(source.filePath)).toContain("(y.md)");
    } finally {
      documentEditLock.setLocked(source, false);
    }
  });

  it("rejects workspace publication through index invalidation after a successful native write", async () => {
    const commitDocument = vi.fn();
    const host = await queueOnePlan({
      markDocumentsChanged: () => {
        expect(
          useFileTreeStore.getState().showOpenedFolder(
            {
              rootPath: "/next",
              rootName: "next",
              tree: { kind: "directory", name: "next", path: "/next", children: [] },
            },
            commitDocument,
          ),
        ).toBe(false);
      },
    });
    expect(await useLinkUpdateStore.getState().applyPlan()).toMatchObject({ fixed: 1 });
    expect(commitDocument).not.toHaveBeenCalled();
    expect(useLinkUpdateStore.getState().canUndo).toBe(true);
    expect(host.writeBatches).toHaveLength(1);
  });

  it("retires a verified manual repair exactly once, without a write or undo record", async () => {
    const host = await queueOnePlan();
    const source = { filePath: `${ROOT}/docs/a.md`, documentGeneration: 1 };
    documentEditLock.setLocked(source, true);
    try {
      await useLinkUpdateStore.getState().applyPlan();
      documentEditLock.setLocked(source, false);
      useLinkUpdateStore.getState().openLockedPlan();
      host.contents.set(source.filePath, "见 [b](./c.md)\n");
      expect(await useLinkUpdateStore.getState().applyPlan()).toMatchObject({
        fixed: 0,
        alreadyCompliant: 1,
      });
      expect(useLinkUpdateStore.getState().lockedPlan).toBeNull();
      expect(await useLinkUpdateStore.getState().applyPlan()).toBeNull();
      expect(host.writeBatches).toHaveLength(0);
      expect(host.changed).toHaveLength(0);
      expect(useLinkUpdateStore.getState().canUndo).toBe(false);
    } finally {
      documentEditLock.setLocked(source, false);
    }
  });

  it("removes only confirmed row receipts, retains a changed selection, and ignores newly queued rows", async () => {
    const host = await queueOnePlan();
    const source = { filePath: `${ROOT}/docs/a.md`, documentGeneration: 1 };
    documentEditLock.setLocked(source, true);
    try {
      await useLinkUpdateStore.getState().applyPlan();
      useLinkUpdateStore.getState().openLockedPlan();
      const initial = useLinkUpdateStore.getState().lockedPlan!;
      const edit = initial.edits[0]!;
      const remove = captureRetryRemoval();
      const key = linkUpdateEditKey(edit);
      const selection = new Map([[key, edit]]);
      const newItem = { ...edit, retainedId: "arrived-while-reviewing" };
      useLinkUpdateStore.setState({ lockedPlan: { ...initial, edits: [edit, newItem] } });
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: captureScanGeneration(),
        workspaceRoot: ROOT,
        mapping: MOVE_C_TO_Y,
      });
      expect(remove(selection)).toEqual({ removed: 0, rejected: [key] });
      const changed = useLinkUpdateStore.getState().lockedPlan!.edits[0]!;
      expect(remove(new Map([[key, changed]]))).toEqual({ removed: 1, rejected: [] });
      expect(useLinkUpdateStore.getState().lockedPlan?.edits.map(linkUpdateEditKey)).toEqual([
        "arrived-while-reviewing",
      ]);
      expect(host.writeBatches).toEqual([]);
      expect(host.changed).toEqual([]);
      expect(useLinkUpdateStore.getState().canUndo).toBe(false);
    } finally {
      documentEditLock.setLocked(source, false);
    }
  });

  it("drops the undo stack and invalidates an old toast even if the queue is already empty", async () => {
    const host = await queueOnePlan();
    await useLinkUpdateStore.getState().applyPlan();
    const oldUndo = useToastStore.getState().toast!.action!;
    expect(pendingPlans()).toHaveLength(0);
    host.index.setWorkspaceRoot("/another-workspace");
    expect(useLinkUpdateStore.getState().canUndo).toBe(false);
    oldUndo.run();
    expect(await useLinkUpdateStore.getState().undoLast()).toBeNull();
    expect(host.writeBatches).toHaveLength(1);
  });

  it("applyPlan 只清理已应用的队列项：未提示过的失败记录保留，收起清单后补弹重试入口", async () => {
    vi.useFakeTimers();
    try {
      const documents = [
        document(`${ROOT}/docs/a.md`, "[b](b.md) [c](c.md)\n"),
        document(`${ROOT}/docs/c.md`, "# C\n"),
        document(`${ROOT}/docs/y.md`, "# Y\n"),
      ];
      const index = createFakeIndexStore({ workspaceRoot: ROOT, documents });
      const host = createApplyPorts({ [`${ROOT}/docs/a.md`]: "[b](b.md) [c](c.md)\n" });
      connectLinkUpdate({
        indexStore: index.port,
        fileService: {} as unknown as FileService,
        getWorkspaceRoot: () => ROOT,
        checkWorkspacePathsExist: existingPaths(`${ROOT}/docs/y.md`),
        ...host.ports,
      });

      // M1（B → X）三次超时用尽；M2（C → Y）晚 2s 入队，M1 用尽时它还在队列里。
      index.beginScan();
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 1,
        mapping: MOVE_B_TO_X,
        workspaceRoot: ROOT,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        index.completeScan(documents);
        index.beginScan();
        await vi.advanceTimersByTimeAsync(0);
      }
      await vi.advanceTimersByTimeAsync(2000);
      scheduleLinkUpdateAfterPathChange({
        baselineScanGeneration: 2,
        mapping: MOVE_C_TO_Y,
        workspaceRoot: ROOT,
      });
      await vi.advanceTimersByTimeAsync(3000);
      expect(useToastStore.getState().toast).toBeNull();

      // M2 算出非空计划：清单里只有它那一行，用户应用它。
      index.completeScan(documents);
      await vi.advanceTimersByTimeAsync(10);
      expect(pendingPlans()).toHaveLength(1);

      useLinkUpdateStore.getState().openDialog();
      const stats = await useLinkUpdateStore.getState().applyPlan();

      expect(stats).toMatchObject({ fixed: 1, rolledBack: false });
      expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("[b](b.md) [c](y.md)\n");
      expect(pendingPlans()).toEqual([]);
      // 应用结果提示还在（清单开着，M1 的重试入口不顶掉它）。
      expect(useToastStore.getState().toast?.message).toBe("已修复 1 处链接");

      // 收起清单：M1 从未被提示过，必须在这里补弹重试入口，而不是被应用静默清掉。
      useLinkUpdateStore.getState().dismissDialog();
      const notice = useToastStore.getState().toast;
      expect(notice?.message).toBe(t("linksRepair.indexTooSlow"));
      expect(notice?.action?.label).toBe(t("linksRepair.retry"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("applyPlan 成功后清空队列、保持对话框，并给出带撤销动作的结果提示", async () => {
    const host = await queueOnePlan();
    useLinkUpdateStore.getState().openDialog();

    const stats = await useLinkUpdateStore.getState().applyPlan();

    expect(stats).toMatchObject({ fixed: 1, dropped: 0, rolledBack: false });
    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](c.md)\n");
    expect(host.writeBatches[0]![0]!.expectedVersion).toBe("v:见 [b](b.md)\n");
    // 队列清空但对话框仍在：关闭时机由 UI 决定。
    expect(pendingPlans()).toEqual([]);
    expect(useLinkUpdateStore.getState().mergedPlan).toBeNull();
    expect(useLinkUpdateStore.getState().dialogOpen).toBe(true);
    // apply 后显式通知索引重读被改文档，不依赖文件监听。
    expect(host.changed).toEqual([[`${ROOT}/docs/a.md`]]);

    const toast = useToastStore.getState().toast;
    expect(toast?.message).toBe("已修复 1 处链接");
    expect(toast?.action?.label).toBe("撤销");
  });

  it("applyPlan 只应用勾选项", async () => {
    const host = await queueOnePlan();
    const plan = useLinkUpdateStore.getState().mergedPlan!;

    const stats = await useLinkUpdateStore
      .getState()
      .applyPlan([linkUpdateEditKey(plan.edits[0]!)]);

    expect(stats?.fixed).toBe(1);
    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](c.md)\n");
  });

  it("applyPlan 未勾选任何项时不写文件、不清空队列", async () => {
    const host = await queueOnePlan();

    const stats = await useLinkUpdateStore.getState().applyPlan([]);

    // 一项都没勾选：不读取、不写入、不计数，也不清空队列。
    expect(stats).toBeNull();
    expect(host.writeBatches).toEqual([]);
    expect(pendingPlans()).toHaveLength(1);
  });

  it("applyPlan 磁盘失败时保留队列并提示错误", async () => {
    const host = await queueOnePlan();
    // 读取之后、rename 之前被外部改动：原生复验拒绝整批并回滚。
    host.state.failWrites = true;

    const stats = await useLinkUpdateStore.getState().applyPlan();

    expect(stats?.rolledBack).toBe(true);
    expect(pendingPlans()).toHaveLength(1);
    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](b.md)\n");
    expect(useToastStore.getState().toast?.message).toContain("保存失败");
    expect(useToastStore.getState().toast?.action).toBeUndefined();
  });

  it("结果提示的「撤销」动作恢复磁盘内容", async () => {
    const host = await queueOnePlan();
    await useLinkUpdateStore.getState().applyPlan();

    // 动作是 fire-and-forget：等提示关闭（撤销链路的最后一个同步副作用）再断言磁盘。
    useToastStore.getState().toast!.action!.run();
    await vi.waitFor(() => expect(useToastStore.getState().toast).toBeNull());

    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](b.md)\n");
  });

  it("撤销遇到外部改动时跳过该文件并报告冲突数量", async () => {
    const host = await queueOnePlan();
    await useLinkUpdateStore.getState().applyPlan();
    // apply 之后用户在别处改了同一个文件：撤销不能覆盖它。
    host.contents.set(`${ROOT}/docs/a.md`, "见 [b](c.md) 又改了\n");

    const result = await useLinkUpdateStore.getState().undoLast();

    expect(result).toMatchObject({ restored: [], conflicts: [`${ROOT}/docs/a.md`] });
    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](c.md) 又改了\n");
    expect(useToastStore.getState().toast?.message).toBe("1 个文档已被修改，未撤销");
  });

  it("重复撤销是无操作", async () => {
    const host = await queueOnePlan();
    await useLinkUpdateStore.getState().applyPlan();

    await useLinkUpdateStore.getState().undoLast();
    const second = await useLinkUpdateStore.getState().undoLast();

    expect(second).toBeNull();
    expect(host.contents.get(`${ROOT}/docs/a.md`)).toBe("见 [b](b.md)\n");
  });
});

describe("retained link receipts", () => {
  const a = `${ROOT}/docs/a.md`;
  const z = `${ROOT}/docs/z.md`;
  const target = `${ROOT}/docs/longer.md`;
  const old = "[same](b.md)\n";
  const fixed = "[same](longer.md)\n";
  const mapping = { ...MOVE_B_TO_C, to: target };
  const current = useLinkUpdateStore.getState;

  function fixture(files: Record<string, string>) {
    const host = createApplyPorts(files);
    const read = vi.fn(host.ports.readClosedDocument);
    const check = vi.fn(existingPaths(target));
    const write = vi.fn<
      (edits: readonly WorkspaceTextEditPayload[]) => Promise<WorkspaceTextEditResult>
    >(host.ports.writeClosedDocuments);
    const documents = Object.entries(files).map(([path, markdown]) => document(path, markdown));
    const plan = buildLinkUpdatePlan({
      mapping,
      workspaceRoot: ROOT,
      documents,
      existingMappedPaths: new Set([target]),
    });
    connectLinkUpdate({
      ...host.ports,
      indexStore: createFakeIndexStore({ workspaceRoot: ROOT, documents }).port,
      fileService: {} as FileService,
      getWorkspaceRoot: () => ROOT,
      readClosedDocument: read,
      writeClosedDocuments: write,
      checkWorkspacePathsExist: check,
    });
    useLinkUpdateStore.setState({ lockedPlan: plan });
    current().openLockedPlan();
    return { ...host, read, write, check, plan };
  }

  it("rebases the exact duplicate range after a length change, and restores it on undo", async () => {
    const host = fixture({ [a]: old + old, [z]: old });
    const [first, second, other] = host.plan.edits;
    const keys = [first!, second!, other!].map(linkUpdateEditKey);
    const retry = (index: number) => current().applyPlan([keys[index]!]);
    expect(await retry(0)).toMatchObject({ fixed: 1 });
    expect(host.contents.get(a)).toBe(fixed + old);
    expect(host.contents.get(z)).toBe(old);
    const remaining = current().lockedPlan!.edits;
    expect(remaining.map(linkUpdateEditKey)).toEqual(keys.slice(1));
    expect(remaining[0]!.targetRange.from).toBe(
      second!.targetRange.from + fixed.length - old.length,
    );
    expect(remaining[1]).toBe(other);

    expect(await current().undoLast()).toMatchObject({ restored: [a] });
    expect(host.contents.get(a)).toBe(old + old);
    expect(current().lockedPlan!.edits[0]!.targetRange).toEqual(second!.targetRange);
    expect(await retry(1)).toMatchObject({ fixed: 1 });
    expect(host.contents.get(a)).toBe(old + fixed);
    expect(await retry(2)).toMatchObject({ fixed: 1 });
    expect(host.writeBatches.map((batch) => batch.map(({ path }) => path))).toEqual([
      [a],
      [a],
      [a],
      [z],
    ]);
  });

  it("keeps a drifted duplicate even when it retains the old ordinal", async () => {
    const host = fixture({ [a]: old + old });
    host.contents.set(a, "Outside edit\n" + old + old);
    expect(await current().applyPlan([linkUpdateEditKey(host.plan.edits[1]!)])).toMatchObject({
      fixed: 0,
    });
    expect(current().lockedPlan!.edits).toHaveLength(2);
    expect(host.write).not.toHaveBeenCalled();
    expect(current().canUndo).toBe(false);
  });

  it("retires the uniquely hand-fixed second link without a second write or undo entry", async () => {
    const host = fixture({ [a]: old + "[other](b.md?q=1#part)\n" });
    const [first, second] = host.plan.edits.map(linkUpdateEditKey);
    expect(await current().applyPlan([first!])).toMatchObject({ fixed: 1 });
    const compliant = fixed + "[other](./longer.md?q=1#part)\n";
    host.contents.set(a, compliant);
    expect(await current().applyPlan([second!])).toMatchObject({ fixed: 0, alreadyCompliant: 1 });
    expect(current().lockedPlan).toBeNull();
    expect(host.write).toHaveBeenCalledTimes(1);
    expect(await current().undoLast()).toMatchObject({ conflicts: [a], restored: [] });
    expect(await current().undoLast()).toBeNull();
    expect(host.contents.get(a)).toBe(compliant);
  });

  it("keeps the pending write when the destination disappears during source preparation", async () => {
    const host = fixture({ [a]: old });
    host.check.mockResolvedValueOnce([true]).mockResolvedValueOnce([false]);
    expect(await current().applyPlan()).toMatchObject({ fixed: 0 });
    expect(current().lockedPlan!.edits).toHaveLength(1);
    expect(host.write).not.toHaveBeenCalled();
    expect(host.read).toHaveBeenCalledTimes(2);
  });

  it("retains an entire destination probe with no reliable result pairing", async () => {
    const host = fixture({ [a]: old });
    host.contents.set(a, fixed);
    host.check.mockResolvedValueOnce([true]).mockResolvedValueOnce([]);
    expect((await current().applyPlan())?.alreadyCompliant).toBeUndefined();
    expect(current().lockedPlan!.edits).toHaveLength(1);
    expect(host.write).not.toHaveBeenCalled();
  });

  it("keeps a newer target plan if the old target is renamed during the last probe", async () => {
    const host = fixture({ [a]: old });
    host.contents.set(a, fixed);
    host.check.mockResolvedValueOnce([true]).mockImplementationOnce(async (_root, paths) => {
      scheduleLinkUpdateAfterPathChange({
        workspaceRoot: ROOT,
        baselineScanGeneration: 1,
        mapping: { kind: "file", from: target, to: `${ROOT}/docs/latest.md` },
      });
      return paths.map(() => true);
    });
    expect((await current().applyPlan())?.alreadyCompliant).toBeUndefined();
    expect(current().lockedPlan!.edits[0]!.newRawTarget).toBe("latest.md");
    expect(host.write).not.toHaveBeenCalled();
  });

  it("keeps one real write and one no-write retirement in a single undo batch", async () => {
    const host = fixture({ [a]: old, [z]: old });
    host.contents.set(z, fixed);
    expect(await current().applyPlan()).toMatchObject({ fixed: 1, alreadyCompliant: 1 });
    expect(current().lockedPlan).toBeNull();
    expect(host.write).toHaveBeenCalledTimes(1);
    expect(await current().undoLast()).toMatchObject({ entries: 1, restored: [a] });
    expect(host.contents.get(z)).toBe(fixed);
    expect(await current().undoLast()).toBeNull();
  });

  it("keeps a source opened after its disk confirmation", async () => {
    const host = fixture({ [a]: old });
    host.contents.set(a, fixed);
    host.check.mockResolvedValueOnce([true]).mockImplementationOnce(async () => {
      runtime.document.replaceDocument(
        { filePath: a, markdown: old, savedMarkdown: fixed },
        { kind: "command", commandId: "test.open-during-confirmation" },
      );
      return [true];
    });
    expect((await current().applyPlan())?.alreadyCompliant).toBeUndefined();
    expect(current().lockedPlan!.edits).toHaveLength(1);
    expect(host.write).not.toHaveBeenCalled();
  });

  it("keeps the losing destination when two retained rows share a definition", async () => {
    const markdown = "[use][id]\n\n[id]: b.md\n";
    const host = fixture({ [a]: markdown });
    const definition = host.plan.edits[0]!;
    const extraction = extractReferenceSource(markdown);
    const use = extraction.references.findIndex(({ kind }) => kind === "reference-use");
    const winner = {
      ...definition,
      kind: "reference-use" as const,
      occurrence: extraction.occurrences[use]!,
      newRawTarget: "latest.md",
      newAbsolute: `${ROOT}/docs/latest.md`,
    };
    useLinkUpdateStore.setState({ lockedPlan: { ...host.plan, edits: [definition, winner] } });
    host.check.mockImplementation(async (_root, paths) => paths.map(() => true));
    expect(await current().applyPlan()).toMatchObject({ fixed: 1 });
    expect(host.contents.get(a)).toBe("[use][id]\n\n[id]: latest.md\n");
    expect(current().lockedPlan!.edits).toEqual([definition]);
    expect(host.write).toHaveBeenCalledTimes(1);
  });

  it("does not count or rebase using a native receipt from a different path", async () => {
    const host = fixture({ [a]: old + old });
    host.write.mockResolvedValueOnce({
      applied: [{ path: z, version: "other" }],
      failure: null,
      rollback: null,
    });
    expect(await current().applyPlan([linkUpdateEditKey(host.plan.edits[0]!)])).toMatchObject({
      fixed: 0,
    });
    expect(current().lockedPlan!.edits).toEqual(host.plan.edits);
    expect(current().canUndo).toBe(false);
    expect(host.write).toHaveBeenCalledTimes(1);
    expect(host.writeBatches).toHaveLength(0);
  });

  it("counts only exactly paired writes that survived partial rollback", async () => {
    const host = fixture({ [a]: old + "[other](b.md)\n", [z]: old });
    const [first, second, other] = host.plan.edits.map(linkUpdateEditKey);
    host.write.mockImplementationOnce(async (edits) => {
      const committed = edits.find(({ path }) => path === a)!;
      host.contents.set(a, committed.markdown);
      return {
        applied: [{ path: a, version: `v:${committed.markdown}` }],
        failure: { path: z, phase: "write", code: "fixture" },
        rollback: { restored: [z], failed: [a] },
      };
    });
    expect(await current().applyPlan([first!, other!])).toMatchObject({
      fixed: 1,
      rolledBack: true,
    });
    expect(current().lockedPlan!.edits.map(linkUpdateEditKey)).toEqual([second, other]);
    expect(host.contents.get(z)).toBe(old);
    expect(await current().applyPlan([second!])).toMatchObject({ fixed: 1 });
    expect(host.contents.get(a)).toBe(fixed + "[other](longer.md)\n");
    expect(host.write).toHaveBeenCalledTimes(2);
    expect(await current().undoLast()).toMatchObject({ entries: 1, restored: [a] });
    expect(await current().undoLast()).toMatchObject({ entries: 1, restored: [a] });
  });

  it("freezes unrecovered ordinary-failure sources so resubmitting the old checklist cannot rewrite an unchecked duplicate link", async () => {
    const duplicate = "[x](b.md)\n[x](b.md)\n";
    const otherDoc = "[x](b.md)\n";
    const files = new Map([
      [a, { identity: "orig-a", markdown: duplicate }],
      [z, { identity: "orig-z", markdown: otherDoc }],
    ]);
    const changed: string[][] = [];
    const write = vi.fn<
      (edits: readonly WorkspaceTextEditPayload[]) => Promise<WorkspaceTextEditResult>
    >(async (edits) => {
      const editA = edits.find(({ path }) => path === a)!;
      files.set(a, { identity: "unrecovered-a", markdown: editA.markdown });
      return {
        applied: [{ path: a, version: `v:${editA.markdown}`, identity: "unrecovered-a" }],
        failure: { path: z, phase: "rename", code: "injected-failure" },
        rollback: { restored: [], failed: [a], restoredEdits: [] },
      };
    });
    const docs = [document(a, duplicate), document(z, otherDoc)];
    const plan = buildLinkUpdatePlan({
      mapping: MOVE_B_TO_C,
      workspaceRoot: ROOT,
      documents: docs,
      existingMappedPaths: new Set([`${ROOT}/docs/c.md`]),
    });
    connectLinkUpdate({
      indexStore: createFakeIndexStore({ workspaceRoot: ROOT, documents: docs }).port,
      fileService: {} as FileService,
      getWorkspaceRoot: () => ROOT,
      checkWorkspacePathsExist: existingPaths(`${ROOT}/docs/c.md`),
      readClosedDocument: async (path) => {
        const file = files.get(path)!;
        return {
          path,
          identity: file.identity,
          markdown: file.markdown,
          version: `v:${file.markdown}`,
        };
      },
      writeClosedDocuments: write,
      markDocumentsChanged: (paths) => changed.push([...paths]),
    });
    useLinkUpdateStore.setState({ pendingPlans: [plan], mergedPlan: plan, dialogOpen: true });

    const [firstA, secondA, onlyZ] = plan.edits.map(linkUpdateEditKey);
    expect(secondA).toBeTruthy();
    // User selects ONLY line 1 of a.md + z.md (line 2 of a.md is unchecked).
    const firstStats = await current().applyPlan([firstA!, onlyZ!]);
    expect(firstStats).toMatchObject({ fixed: 0, rolledBack: true });
    expect(files.get(a)?.markdown).toBe("[x](c.md)\n[x](b.md)\n");
    expect(files.get(z)?.markdown).toBe(otherDoc);
    expect(current().canUndo).toBe(false);
    expect(current().pendingPlans).toHaveLength(1);
    expect(changed).toEqual([[a]]);
    expect(current().frozenSourcePaths.size).toBeGreaterThan(0);
    expect(useToastStore.getState().toast?.message).toContain(
      t("linksRepair.unrecoveredDiskChanges", { documents: 1 }),
    );

    // Resubmitting the exact old checklist MUST NOT match the unchecked 2nd [x](b.md) by ordinal.
    const secondStats = await current().applyPlan([firstA!, onlyZ!]);
    expect(secondStats).toMatchObject({ fixed: 0, rolledBack: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(files.get(a)?.markdown).toBe("[x](c.md)\n[x](b.md)\n");
    expect(files.get(z)?.markdown).toBe(otherDoc);
    expect(current().canUndo).toBe(false);
    expect(useToastStore.getState().toast?.message).toBe(t("linksRepair.reconfirmUnrecovered"));
  });

  it("tracks native identities across staged length-changing retries on the same source and sequential undos", async () => {
    let seq = 0;
    const files = new Map([[a, { identity: "id-0", markdown: old + old }]]);
    const write = vi.fn<
      (edits: readonly WorkspaceTextEditPayload[]) => Promise<WorkspaceTextEditResult>
    >(async (edits) => {
      for (const edit of edits) {
        const file = files.get(edit.path);
        if (
          !file ||
          file.identity !== edit.expectedIdentity ||
          `v:${file.markdown}` !== edit.expectedVersion
        ) {
          return {
            applied: [],
            failure: { path: edit.path, phase: "conflict", code: "target-changed" },
            rollback: null,
          };
        }
      }
      const applied = edits.map((edit) => {
        const identity = `id-${++seq}`;
        files.set(edit.path, { identity, markdown: edit.markdown });
        return { path: edit.path, version: `v:${edit.markdown}`, identity };
      });
      return { applied, failure: null, rollback: null };
    });
    const docs = [document(a, old + old)];
    const plan = buildLinkUpdatePlan({
      mapping,
      workspaceRoot: ROOT,
      documents: docs,
      existingMappedPaths: new Set([target]),
    });
    connectLinkUpdate({
      indexStore: createFakeIndexStore({ workspaceRoot: ROOT, documents: docs }).port,
      fileService: {} as FileService,
      getWorkspaceRoot: () => ROOT,
      checkWorkspacePathsExist: existingPaths(target),
      readClosedDocument: async (path) => {
        const file = files.get(path)!;
        return {
          path,
          identity: file.identity,
          markdown: file.markdown,
          version: `v:${file.markdown}`,
        };
      },
      writeClosedDocuments: write,
    });
    useLinkUpdateStore.setState({ lockedPlan: plan });
    current().openLockedPlan();

    const [first, second] = plan.edits.map(linkUpdateEditKey);
    expect(await current().applyPlan([first!])).toMatchObject({ fixed: 1 });
    expect(files.get(a)).toEqual({ identity: "id-1", markdown: fixed + old });
    expect(await current().applyPlan([second!])).toMatchObject({ fixed: 1 });
    expect(files.get(a)).toEqual({ identity: "id-2", markdown: fixed + fixed });
    expect(current().lockedPlan).toBeNull();

    // Sequential undos rebase batch 1's afterIdentity to the identity produced by undoing batch 2.
    expect(await current().undoLast()).toMatchObject({ restored: [a], conflicts: [], failed: [] });
    expect(files.get(a)).toEqual({ identity: "id-3", markdown: fixed + old });
    expect(await current().undoLast()).toMatchObject({ restored: [a], conflicts: [], failed: [] });
    expect(files.get(a)).toEqual({ identity: "id-4", markdown: old + old });
    expect(current().canUndo).toBe(false);
  });

  it("ignores late receipts after same-root reopen and releases write leases on exceptions", async () => {
    const host = fixture({ [a]: old });
    let finishWrite!: (result: WorkspaceTextEditResult) => void;
    const changed: string[][] = [];
    connectLinkUpdate({
      ...host.ports,
      indexStore: createFakeIndexStore({ workspaceRoot: ROOT, documents: [document(a, old)] }).port,
      fileService: {} as FileService,
      getWorkspaceRoot: () => ROOT,
      readClosedDocument: host.read,
      writeClosedDocuments: () =>
        new Promise<WorkspaceTextEditResult>((resolve) => {
          finishWrite = resolve;
        }),
      checkWorkspacePathsExist: host.check,
      markDocumentsChanged: (paths) => changed.push([...paths]),
    });
    useLinkUpdateStore.setState({ lockedPlan: host.plan });
    current().openLockedPlan();

    const pending = current().applyPlan();
    await vi.waitFor(() => expect(finishWrite).toBeTypeOf("function"));
    // Same-root reopen replaces workspace session while write is in flight.
    publishLinkWorkspaceSession(true);
    finishWrite({
      applied: [{ path: a, version: `v:${fixed}` }],
      failure: null,
      rollback: null,
    });
    expect(await pending).toBeNull();
    // Late receipt did not consume the retained row, create undo history, or rescan the new session.
    expect(current().lockedPlan?.edits).toHaveLength(1);
    expect(current().canUndo).toBe(false);
    expect(changed).toEqual([]);
    // Write lease was released in finally so locking succeeds immediately.
    const targetDoc = { filePath: a, documentGeneration: 1 };
    expect(documentEditLock.setLocked(targetDoc, true)).toBe(true);
    documentEditLock.setLocked(targetDoc, false);

    // Throwing write also releases leases and settlement guard cleanly.
    const host2 = fixture({ [a]: old });
    host2.write.mockRejectedValueOnce(new Error("native-crash"));
    expect(await current().applyPlan()).toMatchObject({ fixed: 0, rolledBack: true });
    expect(documentEditLock.setLocked(targetDoc, true)).toBe(true);
    documentEditLock.setLocked(targetDoc, false);

    // Session 0 is a valid bound session; undefined session is rejected for undo as well.
    const zeroSession = vi.spyOn(workspaceOperations, "getWorkspaceSession").mockReturnValue(0);
    try {
      expect(await current().applyPlan()).toMatchObject({ fixed: 1 });
      zeroSession.mockReturnValue(undefined);
      expect(await current().undoLast()).toBeNull();
      expect(current().canUndo).toBe(true);
      zeroSession.mockReturnValue(0);
      expect(await current().undoLast()).toMatchObject({
        restored: [a],
        conflicts: [],
        failed: [],
      });
      expect(current().canUndo).toBe(false);
    } finally {
      zeroSession.mockRestore();
    }
  });

  it("blocks link-update apply and undo while queued saves are active, then allows them after all saves settle", async () => {
    const host = fixture({ [a]: old });
    const firstSave = workspaceOperations.windowOperations.tryAcquireSave(1)!;
    const secondSave = workspaceOperations.windowOperations.tryAcquireSave(1)!;
    expect(secondSave.batchId).toBe(firstSave.batchId);
    try {
      expect(await current().applyPlan()).toBeNull();
      expect(host.write).not.toHaveBeenCalled();
      expect(useToastStore.getState().toast?.message).toBe(t("documentEditLock.operationBusy"));
      expect(current().lockedPlan?.edits).toHaveLength(1);

      firstSave.release();
      expect(await current().applyPlan()).toBeNull();
      expect(host.write).not.toHaveBeenCalled();
    } finally {
      firstSave.release();
      secondSave.release();
    }

    expect(await current().applyPlan()).toMatchObject({ fixed: 1 });
    expect(current().canUndo).toBe(true);

    const thirdSave = workspaceOperations.windowOperations.tryAcquireSave(1)!;
    try {
      expect(await current().undoLast()).toBeNull();
      expect(useToastStore.getState().toast?.message).toBe(t("documentEditLock.operationBusy"));
      expect(current().canUndo).toBe(true);
    } finally {
      thirdSave.release();
    }

    expect(await current().undoLast()).toMatchObject({
      restored: [a],
      conflicts: [],
      failed: [],
    });
    expect(current().canUndo).toBe(false);
  });

  it("blocks queued saves, navigation, and new locks on canonical and alias paths while a bulk link write lease is held", async () => {
    const alias = `${ROOT}/docs/alias-a.md`;
    const docs = [document(alias, old)];
    const aliasPlan = buildLinkUpdatePlan({
      mapping,
      workspaceRoot: ROOT,
      documents: docs,
      existingMappedPaths: new Set([target]),
    });
    let finishWrite!: (result: WorkspaceTextEditResult) => void;
    connectLinkUpdate({
      indexStore: createFakeIndexStore({ workspaceRoot: ROOT, documents: docs }).port,
      fileService: {} as FileService,
      getWorkspaceRoot: () => ROOT,
      checkWorkspacePathsExist: existingPaths(target),
      readClosedDocument: async () => ({
        path: a,
        identity: "id-a-0",
        markdown: old,
        version: `v:${old}`,
      }),
      writeClosedDocuments: () =>
        new Promise<WorkspaceTextEditResult>((resolve) => {
          finishWrite = resolve;
        }),
    });
    useLinkUpdateStore.setState({ lockedPlan: aliasPlan });
    current().openLockedPlan();

    const pending = current().applyPlan();
    await vi.waitFor(() => expect(finishWrite).toBeTypeOf("function"));
    const session = workspaceOperations.getWorkspaceSession()!;
    expect(workspaceOperations.windowOperations.tryAcquireSave(1)).toBeNull();
    expect(workspaceOperations.windowOperations.tryAcquireNavigationCommit(session)).toBeNull();
    expect(documentEditLock.setLocked({ filePath: a, documentGeneration: 1 }, true)).toBe(false);
    expect(documentEditLock.setLocked({ filePath: alias, documentGeneration: 1 }, true)).toBe(
      false,
    );

    finishWrite({
      applied: [{ path: a, version: `v:${fixed}`, identity: "id-a-1" }],
      failure: null,
      rollback: null,
    });
    expect(await pending).toMatchObject({ fixed: 1 });
    expect(current().canUndo).toBe(true);

    const postSave = workspaceOperations.windowOperations.tryAcquireSave(1);
    expect(postSave).not.toBeNull();
    postSave?.release();
    const canonicalDoc = { filePath: a, documentGeneration: 1 };
    expect(documentEditLock.setLocked(canonicalDoc, true)).toBe(true);
    documentEditLock.setLocked(canonicalDoc, false);
  });
});
