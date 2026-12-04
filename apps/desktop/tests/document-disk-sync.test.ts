import { beforeEach, describe, expect, it } from "vitest";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import {
  adoptCommittedSave,
  adoptOpenedDocument,
  beginDocumentSave,
  clearDocumentDiskBaseline,
  documentDiskBaseline,
  endDocumentSave,
  expectedVersionFor,
  followDocumentPath,
  isDocumentSaveInFlight,
  loadDiskVersion,
  openRejectedSaveReview,
  reconcileExternalDiskChange,
  resetDocumentDiskSyncState,
  type DocumentDiskSyncPorts,
  type ExternalConflictReview,
} from "../src/app/controller/document-disk-sync";
import { useExternalConflictStore } from "../src/app/stores/external-conflict-store";
import type { DocumentDiskSnapshot } from "../src/types";

const FILE = "/notes/post.md";
const BASELINE = "# Post\n\nalpha\n\nbeta\n";
const DISK_VERSION = "sha256:disk";

interface Harness {
  readonly document: DocumentState;
  readonly ports: DocumentDiskSyncPorts;
  readonly reviews: ExternalConflictReview[];
  readonly readPaths: string[];
}

/**
 * 构造一个可控的磁盘：`disk` 为当前磁盘内容，`null` 表示文件不存在。
 */
function harness(
  disk: DocumentDiskSnapshot | null,
  options: { markdown?: string; savedMarkdown?: string } = {},
): Harness {
  const document = createDocumentState({
    markdown: options.markdown ?? BASELINE,
    savedMarkdown: options.savedMarkdown ?? BASELINE,
    filePath: FILE,
  });
  const reviews: ExternalConflictReview[] = [];
  const readPaths: string[] = [];
  return {
    document,
    reviews,
    readPaths,
    ports: {
      document,
      readDisk: async (filePath) => {
        readPaths.push(filePath);
        return disk;
      },
      isSaveInFlight: isDocumentSaveInFlight,
      // 与生产端口一致：审阅的开关落在真实 store 上，去重读的是「窗口此刻是否真的开着」。
      openConflictReview: (review) => {
        reviews.push(review);
        useExternalConflictStore.getState().openReview(review);
      },
      closeConflictReview: () => useExternalConflictStore.getState().closeReview(),
      currentConflictReview: () => useExternalConflictStore.getState().review,
    },
  };
}

function diskSnapshot(markdown: string, version = DISK_VERSION): DocumentDiskSnapshot {
  return { filePath: FILE, markdown, version };
}

/**
 * 「载入磁盘版本」的目标身份 = 发起这份审阅的那篇文档（生产控制器把审阅原样传进来）。
 *
 * 必须在切换文档**之前**取样：动作绑定的是用户看到的那份审阅，不是派发那一刻的前台文档。
 */
function loadTarget(document: DocumentState, filePath = FILE) {
  return { filePath, documentGeneration: document.getSnapshot().documentGeneration };
}

beforeEach(() => {
  resetDocumentDiskSyncState();
  useExternalConflictStore.getState().closeReview();
});

describe("document disk baseline", () => {
  it("hands the opened version to a save only while it still describes the same path", () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    expect(expectedVersionFor(FILE)).toBe("sha256:open");
    expect(expectedVersionFor("/notes/other.md")).toBeUndefined();

    followDocumentPath("/notes/renamed.md");
    expect(expectedVersionFor("/notes/renamed.md")).toBe("sha256:open");
    expect(documentDiskBaseline()).toMatchObject({ markdown: BASELINE });
  });

  it("drops the baseline when the document no longer maps to a disk file", () => {
    adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: "sha256:saved" });
    followDocumentPath(null);
    expect(documentDiskBaseline()).toBeNull();
    expect(expectedVersionFor(FILE)).toBeUndefined();

    adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: "sha256:saved" });
    clearDocumentDiskBaseline();
    expect(expectedVersionFor(FILE)).toBeUndefined();
  });
});

describe("external disk change reconciliation", () => {
  it("refreshes a clean document from disk without ending the document generation", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n\nbeta\n"));
    const before = test.document.getSnapshot();

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "refreshed", filePath: FILE });
    const snapshot = test.document.getSnapshot();
    expect(snapshot.markdown).toBe("# Post\n\nalpha (disk)\n\nbeta\n");
    expect(snapshot.savedMarkdown).toBe("# Post\n\nalpha (disk)\n\nbeta\n");
    expect(snapshot.isDirty).toBe(false);
    // 同一篇文档：代际不变，渲染层据此保留选区/视口/**撤销栈**（见 document-disk-sync-undo.test.ts）。
    expect(snapshot.documentGeneration).toBe(before.documentGeneration);
    // 正文变了：内容版本前进，基于内容版本的 AI/MCP 依据随之失效。
    expect(snapshot.contentRevision).toBe(before.contentRevision + 1);
    expect(documentDiskBaseline()).toMatchObject({ version: DISK_VERSION });
  });

  it("merges independent edits and advances the disk baseline while keeping the draft", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha\n\nbeta (disk)\n"), {
      markdown: "# Post (draft)\n\nalpha\n\nbeta\n",
    });

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "merged", filePath: FILE });
    const snapshot = test.document.getSnapshot();
    expect(snapshot.markdown).toBe("# Post (draft)\n\nalpha\n\nbeta (disk)\n");
    expect(snapshot.savedMarkdown).toBe("# Post\n\nalpha\n\nbeta (disk)\n");
    expect(snapshot.isDirty).toBe(true);
    expect(documentDiskBaseline()).toMatchObject({ markdown: snapshot.savedMarkdown });
  });

  it("clears the dirty flag when the draft already equals the disk version", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha\n\nbeta (disk)\n"), {
      markdown: "# Post\n\nalpha\n\nbeta (disk)\n",
    });

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "merged", filePath: FILE });
    const snapshot = test.document.getSnapshot();
    expect(snapshot.isDirty).toBe(false);
    expect(snapshot.markdown).toBe("# Post\n\nalpha\n\nbeta (disk)\n");
  });

  it("opens a localized conflict review without touching buffer or disk baseline", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "value = 1\n", version: "sha256:open" });
    const test = harness(diskSnapshot("value = 2\n"), {
      markdown: "value = 3\n",
      savedMarkdown: "value = 1\n",
    });

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "conflict", filePath: FILE, reason: "overlapping-edits" });
    expect(test.reviews).toHaveLength(1);
    expect(test.reviews[0]).toMatchObject({
      filePath: FILE,
      reason: "overlapping-edits",
      draftMarkdown: "value = 3\n",
      disk: { markdown: "value = 2\n" },
    });
    const snapshot = test.document.getSnapshot();
    expect(snapshot.markdown).toBe("value = 3\n");
    expect(snapshot.savedMarkdown).toBe("value = 1\n");
    // 基线不前进：下一次保存仍然会被原生层拦住，绝不静默覆盖磁盘文件。
    expect(documentDiskBaseline()).toMatchObject({ version: "sha256:open" });
  });

  it("does not re-open the same conflict review for repeated watcher events", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "value = 1\n", version: "sha256:open" });
    const test = harness(diskSnapshot("value = 2\n"), {
      markdown: "value = 3\n",
      savedMarkdown: "value = 1\n",
    });

    await reconcileExternalDiskChange(test.ports);
    await reconcileExternalDiskChange(test.ports);

    expect(test.reviews).toHaveLength(1);
  });

  it("keeps the draft when the file genuinely disappeared", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(null);

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "conflict", filePath: FILE, reason: "disk-missing" });
    expect(test.document.getSnapshot().markdown).toBe(BASELINE);
    expect(test.reviews[0]).toMatchObject({ disk: null });
  });

  it("ignores a self-save watcher event once the baseline already holds the committed version", async () => {
    adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: DISK_VERSION });
    const test = harness(diskSnapshot(BASELINE));

    const result = await reconcileExternalDiskChange(test.ports);

    expect(result).toEqual({ kind: "unchanged" });
    expect(test.document.getSnapshot().documentGeneration).toBe(1);
  });

  it("discards a read that raced with an in-flight save and keeps the newer edits", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    let savesInFlight = true;
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      isSaveInFlight: () => savesInFlight,
    };

    expect(await reconcileExternalDiskChange(ports)).toEqual({
      kind: "skipped",
      reason: "save-in-flight",
    });
    expect(test.document.getSnapshot().markdown).toBe(BASELINE);

    savesInFlight = false;
    expect(await reconcileExternalDiskChange(ports)).toEqual({
      kind: "refreshed",
      filePath: FILE,
    });
  });

  it("merges a delayed read with edits typed while it was in flight", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        // 模拟读取期间用户继续输入（含输入法提交后的编辑）。
        test.document.applyEditorChange(`${BASELINE}typed while reading\n`, {
          kind: "renderer",
          clientId: "disk-sync-test",
          sequence: 1,
        });
        return diskSnapshot("# Post\n\nalpha (disk)\n");
      },
    };

    const result = await reconcileExternalDiskChange(ports);

    expect(result).toEqual({ kind: "merged", filePath: FILE });
    const snapshot = test.document.getSnapshot();
    // 读取期间敲下的内容必须留在缓冲区里，同时磁盘改动也要安全落地。
    expect(snapshot.markdown).toContain("typed while reading");
    expect(snapshot.markdown).toContain("alpha (disk)");
    expect(snapshot.isDirty).toBe(true);
    expect(documentDiskBaseline()).toMatchObject({ version: DISK_VERSION });
  });

  it("abandons a delayed read when a save advanced the baseline meanwhile", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: "sha256:saved" });
        return diskSnapshot("# Post\n\nalpha (disk)\n");
      },
    };

    expect(await reconcileExternalDiskChange(ports)).toEqual({
      kind: "skipped",
      reason: "stale-read",
    });
    expect(documentDiskBaseline()).toMatchObject({ version: "sha256:saved" });
  });

  it("lets a late watcher event for the previous document go", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    test.document.replaceDocument(
      { markdown: "", savedMarkdown: "", filePath: "/notes/next.md" },
      { kind: "command", commandId: "file.open" },
    );

    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "skipped",
      reason: "no-baseline",
    });
    expect(test.readPaths).toHaveLength(0);
  });

  it("skips untitled documents and unreadable disks without changing state", async () => {
    const untitled = createDocumentState({ markdown: "draft\n" });
    expect(
      await reconcileExternalDiskChange({
        document: untitled,
        readDisk: async () => null,
        isSaveInFlight: () => false,
        openConflictReview: () => {},
        closeConflictReview: () => {},
        currentConflictReview: () => null,
      }),
    ).toEqual({ kind: "skipped", reason: "untitled" });

    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const failing = harness(diskSnapshot(BASELINE));
    expect(
      await reconcileExternalDiskChange({
        ...failing.ports,
        readDisk: async () => {
          throw new Error("native read failed");
        },
      }),
    ).toEqual({ kind: "skipped", reason: "read-failed" });
    expect(failing.document.getSnapshot().markdown).toBe(BASELINE);
  });

  it("re-runs once when a watcher event arrives while a decision is in flight", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    let pendingRead = 0;
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        pendingRead += 1;
        return diskSnapshot("# Post\n\nalpha (disk)\n");
      },
    };

    const first = reconcileExternalDiskChange(ports);
    const overlapping = await reconcileExternalDiskChange(ports);
    expect(overlapping).toEqual({ kind: "skipped", reason: "reconciling" });
    // 第一轮的结果必须被保留：重跑只是确认，不能把「已刷新」改写成「无变化」。
    expect(await first).toEqual({ kind: "refreshed", filePath: FILE });
    expect(pendingRead).toBe(2);
  });
});

describe("loading the disk version after a conflict", () => {
  it("adopts the disk text and baseline when the user asks for the disk version", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "value = 1\n", version: "sha256:open" });
    const test = harness(diskSnapshot("value = 2\n"), {
      markdown: "value = 3\n",
      savedMarkdown: "value = 1\n",
    });
    await reconcileExternalDiskChange(test.ports);
    // 用户点「载入磁盘版本」：控制器先关窗，再执行载入。
    useExternalConflictStore.getState().closeReview();

    const result = await loadDiskVersion(test.ports, loadTarget(test.document));

    expect(result).toEqual({ kind: "refreshed", filePath: FILE });
    expect(test.document.getSnapshot()).toMatchObject({
      markdown: "value = 2\n",
      savedMarkdown: "value = 2\n",
      isDirty: false,
    });
    expect(documentDiskBaseline()).toMatchObject({ version: DISK_VERSION });
  });

  it("keeps the draft when the disk disappeared before the load", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(null, { markdown: "draft\n" });

    expect(await loadDiskVersion(test.ports, loadTarget(test.document))).toEqual({
      kind: "conflict",
      filePath: FILE,
      reason: "disk-missing",
    });
    expect(test.document.getSnapshot().markdown).toBe("draft\n");
  });

  it("never applies a delayed disk read to a document the user switched to", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("disk from the previous file\n"), { markdown: "draft\n" });
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        test.document.replaceDocument(
          { markdown: "other file\n", savedMarkdown: "other file\n", filePath: "/notes/other.md" },
          { kind: "command", commandId: "file.open" },
        );
        return diskSnapshot("disk from the previous file\n");
      },
    };

    expect(await loadDiskVersion(ports, loadTarget(test.document))).toEqual({
      kind: "skipped",
      reason: "stale-read",
    });
    expect(test.document.getSnapshot().markdown).toBe("other file\n");
  });

  it("refuses to load for a review that belongs to another document session", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("disk\n"));
    const staleTarget = loadTarget(test.document);
    // 同一路径重新打开：路径一样，代际不同 —— 旧审阅已经不属于这篇文档。
    test.document.replaceDocument(
      { markdown: "reopened\n", savedMarkdown: "reopened\n", filePath: FILE },
      { kind: "command", commandId: "file.open" },
    );

    expect(await loadDiskVersion(test.ports, staleTarget)).toEqual({
      kind: "skipped",
      reason: "stale-review",
    });
    expect(test.document.getSnapshot().markdown).toBe("reopened\n");
    // 连读盘都不必发生：身份不符在任何副作用之前就整轮作废。
    expect(test.readPaths).toHaveLength(0);
  });

  it("refuses to load while a save is in flight", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("disk\n"));
    beginDocumentSave();
    try {
      expect(await loadDiskVersion(test.ports, loadTarget(test.document))).toEqual({
        kind: "skipped",
        reason: "save-in-flight",
      });
    } finally {
      endDocumentSave();
    }
  });
});

describe("rejected saves and dropped watcher events", () => {
  it("turns a rejected save into an actionable review when the disk cannot be read", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("disk\n"), { markdown: "draft\n" });
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        throw new Error("permission denied");
      },
    };

    const sync = await reconcileExternalDiskChange(ports);

    expect(sync).toEqual({ kind: "skipped", reason: "read-failed" });
    expect(test.reviews).toHaveLength(0);
    // 原生守卫已经拒绝了这次写入：读不到磁盘也必须给一个可操作的出口，
    // 否则 Cmd+S 就是一次零反馈的空操作。
    expect(openRejectedSaveReview(ports, sync, FILE)).toBe(true);
    expect(test.reviews).toEqual([
      {
        filePath: FILE,
        reason: "disk-unknown",
        disk: null,
        draftMarkdown: "draft\n",
        documentGeneration: test.document.getSnapshot().documentGeneration,
      },
    ]);
  });

  it("does not stack a second review when the decision already showed one", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "value = 1\n", version: "sha256:open" });
    const test = harness(diskSnapshot("value = 2\n"), {
      markdown: "value = 3\n",
      savedMarkdown: "value = 1\n",
    });

    const sync = await reconcileExternalDiskChange(test.ports);

    expect(sync.kind).toBe("conflict");
    expect(openRejectedSaveReview(test.ports, sync, FILE)).toBe(false);
    expect(test.reviews).toHaveLength(1);
    expect(test.reviews[0]).toMatchObject({ reason: "overlapping-edits" });
  });

  it("leaves a rejected save for another document alone", () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("disk\n"));
    test.document.replaceDocument(
      { markdown: "next\n", savedMarkdown: "next\n", filePath: "/notes/next.md" },
      { kind: "command", commandId: "file.open" },
    );

    // 审阅窗口里的三个动作都作用在当前文档上，前台已经换成另一篇时不能弹这篇的审阅。
    expect(
      openRejectedSaveReview(test.ports, { kind: "skipped", reason: "read-failed" }, FILE),
    ).toBe(false);
    expect(test.reviews).toHaveLength(0);
  });

  it("re-checks the disk after a save settles when an event was dropped meanwhile", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));

    beginDocumentSave();
    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "skipped",
      reason: "save-in-flight",
    });
    // 保存结算：基线推进到刚写下的版本，并报告「有一份外部变更被丢弃」。
    adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: "sha256:saved" });
    expect(endDocumentSave()).toBe(true);

    // 结算后的补判把被丢弃的那次外部变更真正落下来。
    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "refreshed",
      filePath: FILE,
    });
    expect(test.document.getSnapshot().markdown).toBe("# Post\n\nalpha (disk)\n");
  });

  it("reports nothing to re-check when no event was dropped during the save", () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    beginDocumentSave();
    expect(endDocumentSave()).toBe(false);
  });

  it("gives way when a save starts during the awaited disk read", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    const ports: DocumentDiskSyncPorts = {
      ...test.ports,
      readDisk: async () => {
        // 读取在途时用户按下 Cmd+S：磁盘马上会被这次提交改写，读到的旧内容不能落地。
        beginDocumentSave();
        return diskSnapshot("# Post\n\nalpha (disk)\n");
      },
    };

    expect(await reconcileExternalDiskChange(ports)).toEqual({
      kind: "skipped",
      reason: "save-in-flight",
    });
    // 内容一个字符都没动，且事件被记成「待补判」。
    expect(test.document.getSnapshot().markdown).toBe(BASELINE);
    adoptCommittedSave({ filePath: FILE, markdown: BASELINE, version: "sha256:saved" });
    expect(endDocumentSave()).toBe(true);
  });

  it("does not call a settlement-deferred skip an unknown disk state", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    beginDocumentSave();
    try {
      const deferred = await reconcileExternalDiskChange(test.ports);
      expect(deferred).toEqual({ kind: "skipped", reason: "save-in-flight" });
      // 保存结算后就会自动补判一次（endDocumentSave），此刻开「磁盘状态未知」审阅
      // 会把一次正常的让路说成未知状态。
      expect(openRejectedSaveReview(test.ports, deferred, FILE)).toBe(false);
      expect(test.reviews).toHaveLength(0);
    } finally {
      endDocumentSave();
    }
  });

  it("leaves a rejected write to the reconciliation already in flight", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));

    const inFlight = reconcileExternalDiskChange(test.ports);
    expect(await reconcileExternalDiskChange(test.ports)).toEqual({
      kind: "skipped",
      reason: "reconciling",
    });
    expect(
      openRejectedSaveReview(test.ports, { kind: "skipped", reason: "reconciling" }, FILE),
    ).toBe(false);
    expect(test.reviews).toHaveLength(0);
    // 在途那一轮会给出真答案（这里是一次刷新），不需要额外审阅。
    expect(await inFlight).toEqual({ kind: "refreshed", filePath: FILE });
  });

  it("keeps the re-check pending while another save is still in flight", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: BASELINE, version: "sha256:open" });
    const test = harness(diskSnapshot("# Post\n\nalpha (disk)\n"));
    beginDocumentSave();
    beginDocumentSave();
    await reconcileExternalDiskChange(test.ports);

    // 还有一个保存没结算：基线可能再次被改写，此刻不能提前重判。
    expect(endDocumentSave()).toBe(false);
    expect(endDocumentSave()).toBe(true);
  });
});
