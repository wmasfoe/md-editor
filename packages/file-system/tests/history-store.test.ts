import { describe, expect, it } from "vitest";
import {
  HistoryCommitConflictError,
  HistoryCommitOutcomeUnknownError,
  calculateContentHash,
  createHistoryStore,
  createMemoryHistoryStorageAdapter,
  type DocumentHistoryEntry,
  type DocumentHistoryIndex,
  type HistoryStorageAdapter,
} from "../src/history/index.ts";

type CasFailure = "conflict" | "throw-before" | "throw-after";
type PersistentFaultMode = "passthrough" | "always-false" | "always-throw-before";

/**
 * 可注入条件提交/持久化故障的测试适配器，底层复用内存适配器。
 */
function createFaultInjectingAdapter() {
  const inner = createMemoryHistoryStorageAdapter();
  let casCalls = 0;
  let saveSnapshotCalls = 0;
  let failNextSaveSnapshot = false;
  let nextCasFailure: CasFailure | null = null;
  let nextBeforeCasHook: (() => Promise<void>) | null = null;
  let nextAfterCommitHook: (() => Promise<void>) | null = null;
  let persistentMode: PersistentFaultMode = "passthrough";
  const savedSnapshotIds: string[] = [];
  const deletedSnapshotIds: string[] = [];

  const adapter: HistoryStorageAdapter = {
    loadIndex: (documentPath) => inner.loadIndex(documentPath),
    saveIndex: (index) => inner.saveIndex(index),
    loadIndexVersioned: (documentPath) => inner.loadIndexVersioned!(documentPath),
    compareAndSwapIndex: async (documentPath, expectedVersion, nextIndex) => {
      casCalls += 1;
      if (persistentMode === "always-false") return false;
      if (persistentMode === "always-throw-before") {
        throw new Error("simulated unknown commit failure");
      }

      const injected = nextCasFailure;
      const beforeCas = nextBeforeCasHook;
      const afterCommit = nextAfterCommitHook;
      nextCasFailure = null;
      nextBeforeCasHook = null;
      nextAfterCommitHook = null;
      if (beforeCas) await beforeCas();
      if (injected === "conflict") return false;
      if (injected === "throw-before") throw new Error("simulated commit failure before write");

      const committed = await inner.compareAndSwapIndex!(documentPath, expectedVersion, nextIndex);
      if (injected === "throw-after" && committed) {
        if (afterCommit) await afterCommit();
        throw new Error("simulated commit response lost after write");
      }
      return committed;
    },
    loadSnapshot: (documentPath, snapshotId) => inner.loadSnapshot(documentPath, snapshotId),
    saveSnapshot: async (documentPath, snapshotId, content) => {
      saveSnapshotCalls += 1;
      if (failNextSaveSnapshot) {
        failNextSaveSnapshot = false;
        throw new Error("simulated snapshot write failure");
      }
      savedSnapshotIds.push(snapshotId);
      await inner.saveSnapshot(documentPath, snapshotId, content);
    },
    deleteSnapshot: async (documentPath, snapshotId) => {
      deletedSnapshotIds.push(snapshotId);
      await inner.deleteSnapshot(documentPath, snapshotId);
    },
    clearHistory: (documentPath) => inner.clearHistory(documentPath),
  };

  return {
    adapter,
    savedSnapshotIds,
    deletedSnapshotIds,
    get casCalls() {
      return casCalls;
    },
    get saveSnapshotCalls() {
      return saveSnapshotCalls;
    },
    failNextSnapshotSave() {
      failNextSaveSnapshot = true;
    },
    queueCasFailure(failure: CasFailure, afterCommit?: () => Promise<void>) {
      nextCasFailure = failure;
      nextAfterCommitHook = afterCommit ?? null;
    },
    queueBeforeCas(hook: () => Promise<void>) {
      nextBeforeCasHook = hook;
    },
    setPersistentMode(mode: PersistentFaultMode) {
      persistentMode = mode;
    },
  };
}

function createLegacyAdapter(inner: HistoryStorageAdapter): HistoryStorageAdapter {
  return {
    loadIndex: (documentPath) => inner.loadIndex(documentPath),
    saveIndex: (index) => inner.saveIndex(index),
    loadSnapshot: (documentPath, snapshotId) => inner.loadSnapshot(documentPath, snapshotId),
    saveSnapshot: (documentPath, snapshotId, content) =>
      inner.saveSnapshot(documentPath, snapshotId, content),
    deleteSnapshot: (documentPath, snapshotId) => inner.deleteSnapshot(documentPath, snapshotId),
    clearHistory: (documentPath) => inner.clearHistory(documentPath),
  };
}

function cloneIndex(index: DocumentHistoryIndex): DocumentHistoryIndex {
  return {
    documentPath: index.documentPath,
    entries: index.entries.map((entry) => ({ ...entry })),
  };
}

function snapshotKey(documentPath: string, snapshotId: string): string {
  return `${documentPath}::${snapshotId}`;
}

interface PersistentBacking {
  readonly indexes: Map<string, DocumentHistoryIndex>;
  readonly snapshots: Map<string, string>;
  readonly versions: Map<string, number>;
}

function createPersistentBacking(): PersistentBacking {
  return { indexes: new Map(), snapshots: new Map(), versions: new Map() };
}

/** 模拟跨进程文件存储：每次创建的新适配器实例共享持久化 backing，版本与数据跨重启保留 */
function createAdapterOverBacking(backing: PersistentBacking): HistoryStorageAdapter {
  const getVersion = (documentPath: string): string =>
    String(backing.versions.get(documentPath) ?? 0);
  const advanceVersion = (documentPath: string): void => {
    backing.versions.set(documentPath, (backing.versions.get(documentPath) ?? 0) + 1);
  };

  return {
    async loadIndex(documentPath) {
      const index = backing.indexes.get(documentPath);
      return index ? cloneIndex(index) : null;
    },
    async saveIndex(index) {
      backing.indexes.set(index.documentPath, cloneIndex(index));
      advanceVersion(index.documentPath);
    },
    async loadIndexVersioned(documentPath) {
      const index = backing.indexes.get(documentPath);
      return {
        index: index ? cloneIndex(index) : null,
        version: getVersion(documentPath),
      };
    },
    async compareAndSwapIndex(documentPath, expectedVersion, nextIndex) {
      if (getVersion(documentPath) !== expectedVersion) return false;
      backing.indexes.set(documentPath, cloneIndex(nextIndex));
      advanceVersion(documentPath);
      return true;
    },
    async loadSnapshot(documentPath, snapshotId) {
      return backing.snapshots.get(snapshotKey(documentPath, snapshotId)) ?? null;
    },
    async saveSnapshot(documentPath, snapshotId, content) {
      backing.snapshots.set(snapshotKey(documentPath, snapshotId), content);
    },
    async deleteSnapshot(documentPath, snapshotId) {
      backing.snapshots.delete(snapshotKey(documentPath, snapshotId));
    },
    async clearHistory(documentPath) {
      backing.indexes.delete(documentPath);
      for (const key of backing.snapshots.keys()) {
        if (key.startsWith(`${documentPath}::`)) {
          backing.snapshots.delete(key);
        }
      }
      advanceVersion(documentPath);
    },
  };
}

describe("HistoryStore (文档历史版本快照管理)", () => {
  it("calculateContentHash 能产生确定性指纹，内容微调产生不同散列", () => {
    const textA = "# Document Title\n\nSome body text.";
    const textB = "# Document Title\n\nSome body text.";
    const textC = "# Document Title\n\nSome body text.!";

    expect(calculateContentHash(textA)).toBe(calculateContentHash(textB));
    expect(calculateContentHash(textA)).not.toBe(calculateContentHash(textC));
  });

  it("记录快照并读取，相同内容自动去重（不重复记录）", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const store = createHistoryStore(adapter);

    const docPath = "/projects/my-doc.md";
    const v1 = "# First Version";
    const v2 = "# Second Version";

    const entry1 = await store.recordSnapshot(docPath, v1, "manual-save");
    expect(entry1).not.toBeNull();
    expect(entry1?.charCount).toBe(v1.length);
    expect(entry1?.lineCount).toBe(1);

    // 相同内容再次尝试记录 -> 返回 null (去重)
    const duplicate = await store.recordSnapshot(docPath, v1, "manual-save");
    expect(duplicate).toBeNull();

    // 内容改变后记录
    const entry2 = await store.recordSnapshot(docPath, v2, "auto-idle");
    expect(entry2).not.toBeNull();

    const list = await store.listSnapshots(docPath);
    expect(list.length).toBe(2);
    expect(list[0].id).toBe(entry1?.id);
    expect(list[1].id).toBe(entry2?.id);

    // 能读出对应的完整快照内容
    const content1 = await store.loadSnapshotContent(docPath, entry1!.id);
    const content2 = await store.loadSnapshotContent(docPath, entry2!.id);
    expect(content1).toBe(v1);
    expect(content2).toBe(v2);
  });

  it("能单独删除单条快照或清空文档全部历史", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const store = createHistoryStore(adapter);

    const docPath = "/doc.md";
    const entry1 = await store.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await store.recordSnapshot(docPath, "v2", "manual-save");

    expect((await store.listSnapshots(docPath)).length).toBe(2);

    await store.deleteSnapshot(docPath, entry1!.id);
    const listAfterDelete = await store.listSnapshots(docPath);
    expect(listAfterDelete.length).toBe(1);
    expect(listAfterDelete[0].id).toBe(entry2!.id);

    await store.clearHistory(docPath);
    expect((await store.listSnapshots(docPath)).length).toBe(0);
  });

  it("超过上限时自动淘汰最老快照", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const store = createHistoryStore(adapter, { maxEntries: 3 });

    const docPath = "/doc.md";
    await store.recordSnapshot(docPath, "v1", "manual-save");
    await store.recordSnapshot(docPath, "v2", "manual-save");
    await store.recordSnapshot(docPath, "v3", "manual-save");
    await store.recordSnapshot(docPath, "v4", "manual-save");

    const list = await store.listSnapshots(docPath);
    expect(list.length).toBe(3);
    expect(list.map((e) => e.charCount)).toEqual([2, 2, 2]);
  });

  it("双客户端并发记录不同内容不丢索引，顺序与正文完整", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter);
    const clientB = createHistoryStore(adapter);
    const docPath = "/concurrent-record.md";

    const [entryA, entryB] = await Promise.all([
      clientA.recordSnapshot(docPath, "content A", "manual-save"),
      clientB.recordSnapshot(docPath, "content B", "auto-idle"),
    ]);

    expect(entryA).not.toBeNull();
    expect(entryB).not.toBeNull();
    const list = await clientA.listSnapshots(docPath);
    expect(list.map((entry) => entry.id).toSorted()).toEqual([entryA!.id, entryB!.id].toSorted());
    expect(await clientA.loadSnapshotContent(docPath, entryA!.id)).toBe("content A");
    expect(await clientB.loadSnapshotContent(docPath, entryB!.id)).toBe("content B");
  });

  it("双客户端并发记录相同内容只保留一条，去重语义保持", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter);
    const clientB = createHistoryStore(adapter);
    const docPath = "/concurrent-dedup.md";

    const [entryA, entryB] = await Promise.all([
      clientA.recordSnapshot(docPath, "same content", "manual-save"),
      clientB.recordSnapshot(docPath, "same content", "manual-save"),
    ]);

    expect([entryA, entryB].filter((entry) => entry !== null)).toHaveLength(1);
    const list = await clientA.listSnapshots(docPath);
    expect(list).toHaveLength(1);
    expect(await clientA.loadSnapshotContent(docPath, list[0].id)).toBe("same content");
  });

  it("双客户端并发新增与删除不复活被删除条目", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter);
    const clientB = createHistoryStore(adapter);
    const docPath = "/concurrent-add-delete.md";

    const entry1 = await clientA.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await clientA.recordSnapshot(docPath, "v2", "manual-save");
    const entry3 = await clientA.recordSnapshot(docPath, "v3", "manual-save");

    const [entry4] = await Promise.all([
      clientA.recordSnapshot(docPath, "v4", "manual-save"),
      clientB.deleteSnapshot(docPath, entry2!.id),
    ]);

    const list = await clientB.listSnapshots(docPath);
    expect(list.map((entry) => entry.id)).toEqual([entry1!.id, entry3!.id, entry4!.id]);
    expect(await clientA.loadSnapshotContent(docPath, entry2!.id)).toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, entry1!.id)).toBe("v1");
    expect(await clientA.loadSnapshotContent(docPath, entry3!.id)).toBe("v3");
    expect(await clientA.loadSnapshotContent(docPath, entry4!.id)).toBe("v4");
  });

  it("双客户端并发写入触发裁剪时容量、日首保护与清理保持一致", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter, { maxEntries: 3 });
    const clientB = createHistoryStore(adapter, { maxEntries: 3 });
    const docPath = "/concurrent-prune.md";

    const entry1 = await clientA.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await clientA.recordSnapshot(docPath, "v2", "manual-save");
    const entry3 = await clientA.recordSnapshot(docPath, "v3", "manual-save");

    const [entry4, entry5] = await Promise.all([
      clientA.recordSnapshot(docPath, "v4", "manual-save"),
      clientB.recordSnapshot(docPath, "v5", "manual-save"),
    ]);

    const allEntries = [entry1!, entry2!, entry3!, entry4!, entry5!];
    const contentById = new Map([
      [entry1!.id, "v1"],
      [entry2!.id, "v2"],
      [entry3!.id, "v3"],
      [entry4!.id, "v4"],
      [entry5!.id, "v5"],
    ]);
    const list = await clientA.listSnapshots(docPath);
    expect(list).toHaveLength(3);
    const keptIds = new Set(list.map((entry) => entry.id));
    // 同一天第一条受保护，其余按 FIFO 淘汰最老条目
    expect(keptIds.has(entry1!.id)).toBe(true);
    const keptContents = await Promise.all(
      list.map((entry) => clientA.loadSnapshotContent(docPath, entry.id)),
    );
    expect(keptContents).toEqual(list.map((entry) => contentById.get(entry.id)));
    const removedEntries = allEntries.filter((entry) => !keptIds.has(entry.id));
    const removedContents = await Promise.all(
      removedEntries.map((entry) => clientA.loadSnapshotContent(docPath, entry.id)),
    );
    expect(removedContents).toEqual(removedEntries.map(() => null));
  });

  it("双客户端并发清空与删除不复活旧索引内容", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter);
    const clientB = createHistoryStore(adapter);
    const docPath = "/concurrent-clear-delete.md";

    const entry1 = await clientA.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await clientA.recordSnapshot(docPath, "v2", "manual-save");
    const entry3 = await clientA.recordSnapshot(docPath, "v3", "manual-save");

    await Promise.all([clientA.clearHistory(docPath), clientB.deleteSnapshot(docPath, entry2!.id)]);

    expect(await clientA.listSnapshots(docPath)).toEqual([]);
    expect(await clientA.loadSnapshotContent(docPath, entry1!.id)).toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, entry2!.id)).toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, entry3!.id)).toBeNull();
  });

  it("清空推进版本防止 ABA，旧版本索引无法通过条件提交复活历史", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const store = createHistoryStore(adapter);
    const docPath = "/clear-aba.md";

    const entry1 = await store.recordSnapshot(docPath, "old", "manual-save");
    const beforeClear = await adapter.loadIndexVersioned!(docPath);
    await store.clearHistory(docPath);
    const afterClear = await adapter.loadIndexVersioned!(docPath);

    expect(afterClear.version).not.toBe(beforeClear.version);
    expect(afterClear.index).toEqual({ documentPath: docPath, entries: [] });

    const resurrected = await adapter.compareAndSwapIndex!(docPath, beforeClear.version, {
      documentPath: docPath,
      entries: [entry1!],
    });
    expect(resurrected).toBe(false);
    expect(await store.listSnapshots(docPath)).toEqual([]);

    // 对已空索引再次清空仍必须推进版本
    await store.clearHistory(docPath);
    const afterSecondClear = await adapter.loadIndexVersioned!(docPath);
    expect(afterSecondClear.version).not.toBe(afterClear.version);
  });

  it("清空与新增并发时最终索引与正文一致且旧历史全部清理", async () => {
    const adapter = createMemoryHistoryStorageAdapter();
    const clientA = createHistoryStore(adapter);
    const clientB = createHistoryStore(adapter);
    const docPath = "/concurrent-clear-record.md";

    const oldEntry = await clientA.recordSnapshot(docPath, "old", "manual-save");
    const [newEntry] = await Promise.all([
      clientA.recordSnapshot(docPath, "fresh", "manual-save"),
      clientB.clearHistory(docPath),
    ]);

    expect(newEntry).not.toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, oldEntry!.id)).toBeNull();
    const list = await clientA.listSnapshots(docPath);
    expect(list.length).toBeLessThanOrEqual(1);
    const freshContent = await clientA.loadSnapshotContent(docPath, newEntry!.id);
    expect(
      (list.length === 0 && freshContent === null) ||
        (list.length === 1 && list[0].id === newEntry!.id && freshContent === "fresh"),
    ).toBe(true);
  });

  it("清空 CAS 冲突只移除冻结集合与当前索引交集，保留并发新增并只清理交集正文", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const clientA = createHistoryStore(testAdapter.adapter);
    const clientB = createHistoryStore(testAdapter.adapter);
    const docPath = "/clear-conflict-intersection.md";

    const old1 = await clientA.recordSnapshot(docPath, "old-1", "manual-save");
    const old2 = await clientA.recordSnapshot(docPath, "old-2", "manual-save");
    let concurrentEntry: DocumentHistoryEntry | null = null;
    testAdapter.queueBeforeCas(async () => {
      concurrentEntry = await clientB.recordSnapshot(docPath, "concurrent B", "manual-save");
    });

    await clientA.clearHistory(docPath);

    expect(concurrentEntry).not.toBeNull();
    const confirmedConcurrent = concurrentEntry!;
    expect((await clientA.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      confirmedConcurrent.id,
    ]);
    expect(await clientA.loadSnapshotContent(docPath, confirmedConcurrent.id)).toBe("concurrent B");
    expect(await clientA.loadSnapshotContent(docPath, old1!.id)).toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, old2!.id)).toBeNull();
    expect(testAdapter.deletedSnapshotIds).toContain(old1!.id);
    expect(testAdapter.deletedSnapshotIds).toContain(old2!.id);
    expect(testAdapter.deletedSnapshotIds).not.toContain(confirmedConcurrent.id);
  });

  it("清空回包丢失时不盲重放，B 在该次清空后新增的快照索引与正文完整", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const clientA = createHistoryStore(testAdapter.adapter);
    const clientB = createHistoryStore(testAdapter.adapter);
    const docPath = "/clear-response-lost-b.md";

    await clientA.recordSnapshot(docPath, "old-1", "manual-save");
    await clientA.recordSnapshot(docPath, "old-2", "manual-save");
    let bEntry: DocumentHistoryEntry | null = null;
    let bContent: string | null = null;
    testAdapter.queueCasFailure("throw-after", async () => {
      bEntry = await clientB.recordSnapshot(docPath, "from B", "manual-save");
      if (!bEntry) throw new Error("B snapshot should be recorded");
      bContent = await clientB.loadSnapshotContent(docPath, bEntry.id);
    });

    await expect(clientA.clearHistory(docPath)).rejects.toBeInstanceOf(
      HistoryCommitOutcomeUnknownError,
    );

    expect(bEntry).not.toBeNull();
    expect(bContent).toBe("from B");
    const confirmedB = bEntry!;
    expect(testAdapter.casCalls).toBe(4);
    expect(testAdapter.deletedSnapshotIds).toEqual([]);
    expect((await clientA.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      confirmedB.id,
    ]);
    expect(await clientA.loadSnapshotContent(docPath, confirmedB.id)).toBe("from B");
  });

  it("条件提交冲突一次时内部重试成功且正文只写入一次", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const store = createHistoryStore(testAdapter.adapter);
    const docPath = "/retry-conflict.md";

    testAdapter.queueCasFailure("conflict");
    const entry = await store.recordSnapshot(docPath, "retry", "manual-save");

    expect(entry).not.toBeNull();
    expect(testAdapter.casCalls).toBe(2);
    expect(testAdapter.saveSnapshotCalls).toBe(1);
    expect(await store.listSnapshots(docPath)).toHaveLength(1);
    expect(await store.loadSnapshotContent(docPath, entry!.id)).toBe("retry");
  });

  it("裁剪回包丢失时停止重放，B 在该次裁剪后新增的快照索引与正文完整", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const clientA = createHistoryStore(testAdapter.adapter, { maxEntries: 2 });
    const clientB = createHistoryStore(testAdapter.adapter, { maxEntries: 2 });
    const docPath = "/prune-response-lost.md";

    const entry1 = await clientA.recordSnapshot(docPath, "one", "manual-save");
    await clientA.recordSnapshot(docPath, "two", "manual-save");
    let bEntry: DocumentHistoryEntry | null = null;
    let bContent: string | null = null;
    testAdapter.queueCasFailure("throw-after", async () => {
      bEntry = await clientB.recordSnapshot(docPath, "from B", "manual-save");
      if (!bEntry) throw new Error("B snapshot should be recorded");
      bContent = await clientB.loadSnapshotContent(docPath, bEntry.id);
    });

    await expect(clientA.recordSnapshot(docPath, "from A", "manual-save")).rejects.toBeInstanceOf(
      HistoryCommitOutcomeUnknownError,
    );

    expect(bEntry).not.toBeNull();
    expect(bContent).toBe("from B");
    const confirmedB = bEntry!;
    expect((await clientA.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      entry1!.id,
      confirmedB.id,
    ]);
    expect(await clientA.loadSnapshotContent(docPath, entry1!.id)).toBe("one");
    expect(await clientA.loadSnapshotContent(docPath, confirmedB.id)).toBe("from B");
    expect(testAdapter.deletedSnapshotIds).not.toContain(confirmedB.id);
  });

  it("条件提交结果未知时立即明确报错、不盲重放且不误删正文", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const store = createHistoryStore(testAdapter.adapter, { maxCommitAttempts: 2 });
    const docPath = "/unknown-commit.md";

    const existing = await store.recordSnapshot(docPath, "existing", "manual-save");
    testAdapter.setPersistentMode("always-throw-before");
    const casCallsBefore = testAdapter.casCalls;

    await expect(store.recordSnapshot(docPath, "pending", "manual-save")).rejects.toMatchObject({
      name: HistoryCommitOutcomeUnknownError.name,
      operation: "record",
      documentPath: docPath,
    });

    expect(testAdapter.casCalls).toBe(casCallsBefore + 1);
    expect(await store.listSnapshots(docPath)).toEqual([existing]);
    const pendingId = testAdapter.savedSnapshotIds.at(-1)!;
    expect(testAdapter.deletedSnapshotIds).not.toContain(pendingId);

    // 故障恢复后显式重试幂等成功，旧历史与新快照都在
    testAdapter.setPersistentMode("passthrough");
    const retried = await store.recordSnapshot(docPath, "pending", "manual-save");
    expect(retried).not.toBeNull();
    const list = await store.listSnapshots(docPath);
    expect(list.map((entry) => entry.id)).toEqual([existing!.id, retried!.id]);
    expect(await store.loadSnapshotContent(docPath, retried!.id)).toBe("pending");
  });

  it("条件提交持续明确冲突时有限重试报错，清理自有未发布正文且重试可成功", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const store = createHistoryStore(testAdapter.adapter, { maxCommitAttempts: 3 });
    const docPath = "/conflict-exhausted.md";

    const existing = await store.recordSnapshot(docPath, "existing", "manual-save");
    testAdapter.setPersistentMode("always-false");

    await expect(store.recordSnapshot(docPath, "blocked", "manual-save")).rejects.toBeInstanceOf(
      HistoryCommitConflictError,
    );
    expect(testAdapter.casCalls).toBe(4);
    expect(await store.listSnapshots(docPath)).toEqual([existing]);

    const cleanedId = testAdapter.savedSnapshotIds.at(-1)!;
    expect(testAdapter.deletedSnapshotIds).toContain(cleanedId);
    expect(await store.loadSnapshotContent(docPath, cleanedId)).toBeNull();

    testAdapter.setPersistentMode("passthrough");
    const retried = await store.recordSnapshot(docPath, "blocked", "manual-save");
    expect(retried).not.toBeNull();
    expect((await store.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      existing!.id,
      retried!.id,
    ]);
  });

  it("快照正文写入失败不发布索引，重试后同一文档历史完整", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const store = createHistoryStore(testAdapter.adapter);
    const docPath = "/save-failure.md";

    const existing = await store.recordSnapshot(docPath, "v1", "manual-save");
    testAdapter.failNextSnapshotSave();
    await expect(store.recordSnapshot(docPath, "v2", "manual-save")).rejects.toThrow(
      "simulated snapshot write failure",
    );
    expect(await store.listSnapshots(docPath)).toEqual([existing]);

    const retried = await store.recordSnapshot(docPath, "v2", "manual-save");
    expect(retried).not.toBeNull();
    expect((await store.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      existing!.id,
      retried!.id,
    ]);
  });

  it("删除与清空在明确条件冲突后有限重试并完成正文清理", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const store = createHistoryStore(testAdapter.adapter);
    const docPath = "/delete-clear-retry.md";

    const entry1 = await store.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await store.recordSnapshot(docPath, "v2", "manual-save");
    testAdapter.queueCasFailure("conflict");
    await store.deleteSnapshot(docPath, entry1!.id);
    expect((await store.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([entry2!.id]);
    expect(await store.loadSnapshotContent(docPath, entry1!.id)).toBeNull();

    const entry3 = await store.recordSnapshot(docPath, "v3", "manual-save");
    testAdapter.queueCasFailure("conflict");
    await store.clearHistory(docPath);
    expect(await store.listSnapshots(docPath)).toEqual([]);
    expect(await store.loadSnapshotContent(docPath, entry2!.id)).toBeNull();
    expect(await store.loadSnapshotContent(docPath, entry3!.id)).toBeNull();
  });

  it("删除回包丢失时不盲重放，B 在该次删除后新增的快照索引与正文完整", async () => {
    const testAdapter = createFaultInjectingAdapter();
    const clientA = createHistoryStore(testAdapter.adapter);
    const clientB = createHistoryStore(testAdapter.adapter);
    const docPath = "/delete-response-lost-b.md";

    const entry1 = await clientA.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await clientA.recordSnapshot(docPath, "v2", "manual-save");
    let bEntry: DocumentHistoryEntry | null = null;
    let bContent: string | null = null;
    testAdapter.queueCasFailure("throw-after", async () => {
      bEntry = await clientB.recordSnapshot(docPath, "from B", "manual-save");
      if (!bEntry) throw new Error("B snapshot should be recorded");
      bContent = await clientB.loadSnapshotContent(docPath, bEntry.id);
    });

    await expect(clientA.deleteSnapshot(docPath, entry1!.id)).rejects.toBeInstanceOf(
      HistoryCommitOutcomeUnknownError,
    );

    expect(bEntry).not.toBeNull();
    expect(bContent).toBe("from B");
    const confirmedB = bEntry!;
    expect((await clientA.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      entry2!.id,
      confirmedB.id,
    ]);
    expect(await clientA.loadSnapshotContent(docPath, entry2!.id)).toBe("v2");
    expect(await clientA.loadSnapshotContent(docPath, confirmedB.id)).toBe("from B");
    expect(testAdapter.deletedSnapshotIds).not.toContain(confirmedB.id);

    // 显式重试只幂等清理已从索引移除的目标正文，不影响 B 的新快照
    await clientA.deleteSnapshot(docPath, entry1!.id);
    expect(await clientA.loadSnapshotContent(docPath, entry1!.id)).toBeNull();
    expect(await clientA.loadSnapshotContent(docPath, confirmedB.id)).toBe("from B");
  });

  it("重启后保留历史、顺序、正文、去重与版本，继续写入不丢旧历史", async () => {
    const backing = createPersistentBacking();
    const docPath = "/restart.md";

    const firstRun = createHistoryStore(createAdapterOverBacking(backing));
    const entry1 = await firstRun.recordSnapshot(docPath, "before restart", "manual-save");
    const versionBeforeRestart = (
      await createAdapterOverBacking(backing).loadIndexVersioned!(docPath)
    ).version;

    const secondRun = createHistoryStore(createAdapterOverBacking(backing));
    expect(await secondRun.listSnapshots(docPath)).toEqual([entry1]);
    expect(await secondRun.loadSnapshotContent(docPath, entry1!.id)).toBe("before restart");
    expect(await secondRun.recordSnapshot(docPath, "before restart", "manual-save")).toBeNull();

    const entry2 = await secondRun.recordSnapshot(docPath, "after restart", "auto-idle");
    expect(entry2).not.toBeNull();
    const versionAfterRestart = (
      await createAdapterOverBacking(backing).loadIndexVersioned!(docPath)
    ).version;
    expect(versionAfterRestart).not.toBe(versionBeforeRestart);

    const thirdRun = createHistoryStore(createAdapterOverBacking(backing));
    expect((await thirdRun.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      entry1!.id,
      entry2!.id,
    ]);
    expect(await thirdRun.loadSnapshotContent(docPath, entry1!.id)).toBe("before restart");
    expect(await thirdRun.loadSnapshotContent(docPath, entry2!.id)).toBe("after restart");
  });

  it("旧适配器未实现版本化配对接口时保持兼容路径", async () => {
    const legacyAdapter = createLegacyAdapter(createMemoryHistoryStorageAdapter());
    const store = createHistoryStore(legacyAdapter, { maxEntries: 2 });
    const docPath = "/legacy.md";

    const entry1 = await store.recordSnapshot(docPath, "v1", "manual-save");
    const entry2 = await store.recordSnapshot(docPath, "v2", "manual-save");
    expect(await store.recordSnapshot(docPath, "v2", "manual-save")).toBeNull();
    const entry3 = await store.recordSnapshot(docPath, "v3", "manual-save");

    expect((await store.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([
      entry1!.id,
      entry3!.id,
    ]);
    expect(await store.loadSnapshotContent(docPath, entry2!.id)).toBeNull();

    await store.deleteSnapshot(docPath, entry3!.id);
    expect((await store.listSnapshots(docPath)).map((entry) => entry.id)).toEqual([entry1!.id]);
    await store.clearHistory(docPath);
    expect(await store.listSnapshots(docPath)).toEqual([]);
  });

  it("版本化接口仅实现其一时按适配器配置错误处理", () => {
    const memoryAdapter = createMemoryHistoryStorageAdapter();
    const misconfigured: HistoryStorageAdapter = {
      ...memoryAdapter,
      compareAndSwapIndex: undefined,
    };
    expect(() => createHistoryStore(misconfigured)).toThrow(/成对实现/);
  });
});
