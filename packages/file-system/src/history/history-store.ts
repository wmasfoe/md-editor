/**
 * @fileoverview 文档历史版本快照引擎 (HistoryStore)
 */

import type {
  DocumentHistoryEntry,
  DocumentHistoryIndex,
  HistorySnapshotTrigger,
  HistoryStorageAdapter,
  VersionedDocumentHistoryIndex,
} from "./types.ts";

export * from "./types.ts";

export const DEFAULT_MAX_HISTORY_ENTRIES = 100;

/** 版本化条件提交遇到并发冲突时的最大尝试次数（含首次） */
export const DEFAULT_HISTORY_COMMIT_ATTEMPTS = 16;

/**
 * 计算纯文本内容的快速非加密指纹散列（32 位无符号十六进制）
 */
export function calculateContentHash(content: string): string {
  let h1 = 0xdeadbeef ^ content.length;
  let h2 = 0x41c6ce57 ^ content.length;

  for (let i = 0; i < content.length; i++) {
    const ch = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  const hashNum = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return hashNum.toString(16).padStart(12, "0");
}

export interface HistoryStoreOptions {
  /** 单个文档最多保留快照数，默认 100 条 */
  readonly maxEntries?: number;
  /** 版本化适配器条件提交最大尝试次数（含首次），默认 16 次 */
  readonly maxCommitAttempts?: number;
}

export interface HistoryStore {
  recordSnapshot(
    documentPath: string,
    markdown: string,
    trigger: HistorySnapshotTrigger,
  ): Promise<DocumentHistoryEntry | null>;
  listSnapshots(documentPath: string): Promise<readonly DocumentHistoryEntry[]>;
  loadSnapshotContent(documentPath: string, snapshotId: string): Promise<string | null>;
  deleteSnapshot(documentPath: string, snapshotId: string): Promise<void>;
  clearHistory(documentPath: string): Promise<void>;
}

/** 版本化条件提交在有限重试后仍冲突时抛出的明确错误 */
export class HistoryCommitConflictError extends Error {
  readonly documentPath: string;
  readonly operation: "record" | "delete" | "clear";
  readonly attempts: number;

  constructor(
    documentPath: string,
    operation: "record" | "delete" | "clear",
    attempts: number,
    cause?: unknown,
  ) {
    super(
      `历史索引条件提交冲突，${operation} 操作在 ${attempts} 次尝试后仍未成功：${documentPath}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "HistoryCommitConflictError";
    this.documentPath = documentPath;
    this.operation = operation;
    this.attempts = attempts;
  }
}

/**
 * 条件提交抛出异常、无法确认操作是否已生效时的明确错误。
 * 此时禁止盲重放破坏性写入或提交后清理，避免删除之后由其他客户端确认的新快照正文。
 */
export class HistoryCommitOutcomeUnknownError extends Error {
  readonly documentPath: string;
  readonly operation: "record" | "delete" | "clear";

  constructor(documentPath: string, operation: "record" | "delete" | "clear", cause?: unknown) {
    super(
      `历史索引提交结果不确定，${operation} 操作未确认是否生效，已停止重放：${documentPath}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "HistoryCommitOutcomeUnknownError";
    this.documentPath = documentPath;
    this.operation = operation;
  }
}

type VersionedHistoryStorageAdapter = HistoryStorageAdapter & {
  loadIndexVersioned: NonNullable<HistoryStorageAdapter["loadIndexVersioned"]>;
  compareAndSwapIndex: NonNullable<HistoryStorageAdapter["compareAndSwapIndex"]>;
};

/**
 * 识别可选的版本化条件提交能力。
 * 配对方法必须同时实现；仅实现其一时视为适配器配置错误，避免静默退回非并发安全路径。
 */
function resolveVersionedAdapter(
  adapter: HistoryStorageAdapter,
): VersionedHistoryStorageAdapter | null {
  const hasVersionedLoad = typeof adapter.loadIndexVersioned === "function";
  const hasCompareAndSwap = typeof adapter.compareAndSwapIndex === "function";

  if (hasVersionedLoad && hasCompareAndSwap) {
    return adapter as VersionedHistoryStorageAdapter;
  }
  if (hasVersionedLoad || hasCompareAndSwap) {
    throw new Error(
      "HistoryStorageAdapter 的 loadIndexVersioned 与 compareAndSwapIndex 必须成对实现",
    );
  }
  return null;
}

export function createHistoryStore(
  adapter: HistoryStorageAdapter,
  options: HistoryStoreOptions = {},
): HistoryStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES;
  const maxCommitAttempts = resolveMaxCommitAttempts(options.maxCommitAttempts);
  const versionedAdapter = resolveVersionedAdapter(adapter);

  return {
    async recordSnapshot(documentPath, markdown, trigger) {
      if (versionedAdapter) {
        return recordSnapshotVersioned(
          versionedAdapter,
          documentPath,
          markdown,
          trigger,
          maxEntries,
          maxCommitAttempts,
        );
      }
      return recordSnapshotLegacy(adapter, documentPath, markdown, trigger, maxEntries);
    },

    async listSnapshots(documentPath) {
      const index = await adapter.loadIndex(documentPath);
      return index?.entries ?? [];
    },

    async loadSnapshotContent(documentPath, snapshotId) {
      return adapter.loadSnapshot(documentPath, snapshotId);
    },

    async deleteSnapshot(documentPath, snapshotId) {
      if (versionedAdapter) {
        await deleteSnapshotVersioned(
          versionedAdapter,
          documentPath,
          snapshotId,
          maxCommitAttempts,
        );
        return;
      }
      await deleteSnapshotLegacy(adapter, documentPath, snapshotId);
    },

    async clearHistory(documentPath) {
      if (versionedAdapter) {
        await clearHistoryVersioned(versionedAdapter, documentPath, maxCommitAttempts);
        return;
      }
      await adapter.clearHistory(documentPath);
    },
  };
}

function resolveMaxCommitAttempts(value: number | undefined): number {
  const raw = value ?? DEFAULT_HISTORY_COMMIT_ATTEMPTS;
  if (!Number.isFinite(raw) || raw < 1) {
    throw new RangeError(`maxCommitAttempts 必须为正数，收到：${String(value)}`);
  }
  return Math.floor(raw);
}

function countLines(markdown: string): number {
  return markdown.length === 0 ? 0 : markdown.split("\n").length;
}

/** 生成跨客户端唯一的快照 ID（只含字母数字与连字符，满足桌面端文件名消毒约束） */
function createSnapshotId(timestamp: number): string {
  const randomPart =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `snap-${timestamp}-${randomPart}`;
}

async function deleteSnapshotContentsBestEffort(
  adapter: HistoryStorageAdapter,
  documentPath: string,
  snapshotIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(snapshotIds)];
  if (uniqueIds.length === 0) return;
  // 索引已经提交后清理正文；单个清理失败不应回滚已发布索引，重试或后续清理保持幂等
  await Promise.allSettled(uniqueIds.map((id) => adapter.deleteSnapshot(documentPath, id)));
}

/** 旧适配器兼容路径：不具备版本化条件提交能力，保持原有整份索引读写语义 */
async function recordSnapshotLegacy(
  adapter: HistoryStorageAdapter,
  documentPath: string,
  markdown: string,
  trigger: HistorySnapshotTrigger,
  maxEntries: number,
): Promise<DocumentHistoryEntry | null> {
  const existingIndex = (await adapter.loadIndex(documentPath)) ?? {
    documentPath,
    entries: [],
  };

  const hash = calculateContentHash(markdown);
  const latest = existingIndex.entries[existingIndex.entries.length - 1];

  // 去重：若与上一次快照内容哈希一致，则不重复记录
  if (latest && latest.contentSha256 === hash) {
    return null;
  }

  const now = Date.now();
  const snapshotId = createSnapshotId(now);
  const newEntry: DocumentHistoryEntry = {
    id: snapshotId,
    timestamp: now,
    charCount: markdown.length,
    lineCount: countLines(markdown),
    contentSha256: hash,
    trigger,
  };

  // 1. 保存快照文件内容
  await adapter.saveSnapshot(documentPath, snapshotId, markdown);

  // 2. 超额按策略淘汰最老快照（保留每天第一版）
  const { kept: updatedEntries, pruned } = selectEntriesToPrune(
    [...existingIndex.entries, newEntry],
    maxEntries,
  );

  // 3. 更新索引文件，成功后再清理被移除的正文
  const nextIndex: DocumentHistoryIndex = {
    documentPath,
    entries: updatedEntries,
  };
  await adapter.saveIndex(nextIndex);
  await deleteSnapshotContentsBestEffort(
    adapter,
    documentPath,
    pruned.map((entry) => entry.id),
  );

  return newEntry;
}

/**
 * 版本化条件提交路径：
 * 所有读改写都基于最新版本重算，通过 compareAndSwapIndex 原子发布；
 * 明确冲突才有限重试并只清理本次提交实际移除的正文，提交结果未知时立即报错并停止重放。
 */
async function recordSnapshotVersioned(
  adapter: VersionedHistoryStorageAdapter,
  documentPath: string,
  markdown: string,
  trigger: HistorySnapshotTrigger,
  maxEntries: number,
  maxAttempts: number,
): Promise<DocumentHistoryEntry | null> {
  const hash = calculateContentHash(markdown);
  const now = Date.now();
  const snapshotId = createSnapshotId(now);
  const newEntry: DocumentHistoryEntry = {
    id: snapshotId,
    timestamp: now,
    charCount: markdown.length,
    lineCount: countLines(markdown),
    contentSha256: hash,
    trigger,
  };

  let contentPersisted = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { index, version } = await adapter.loadIndexVersioned(documentPath);
    const existingEntries = index?.entries ?? [];

    // 仅在适配器违反返回值约定时可能出现；不重复发布也不清理任何其他正文
    const alreadyPublished = existingEntries.find((entry) => entry.id === snapshotId);
    if (alreadyPublished) {
      return alreadyPublished;
    }

    const latest = existingEntries[existingEntries.length - 1];
    // 去重：最新快照内容一致则不重复记录；自有新快照未被索引引用，可安全清理正文
    if (latest && latest.contentSha256 === hash) {
      if (contentPersisted) {
        await deleteSnapshotContentsBestEffort(adapter, documentPath, [snapshotId]);
      }
      return null;
    }

    // 正文必须先于索引发布持久化，且跨重试复用同一唯一快照 ID
    if (!contentPersisted) {
      await adapter.saveSnapshot(documentPath, snapshotId, markdown);
      contentPersisted = true;
    }

    const { kept, pruned } = selectEntriesToPrune([...existingEntries, newEntry], maxEntries);
    const nextIndex: DocumentHistoryIndex = {
      documentPath,
      entries: kept,
    };
    const keptIds = new Set(kept.map((entry) => entry.id));

    let committed: boolean;
    try {
      committed = await adapter.compareAndSwapIndex(documentPath, version, nextIndex);
    } catch (error) {
      // 提交结果未知：不得基于新状态重放写入或裁剪，也不得清理任何正文
      throw new HistoryCommitOutcomeUnknownError(documentPath, "record", error);
    }

    if (committed) {
      // 只清理本次提交从提交前索引中实际移除的正文，以及 maxEntries<=0 时被淘汰的自有正文
      const cleanupIds = pruned.map((entry) => entry.id);
      if (!keptIds.has(snapshotId)) {
        cleanupIds.push(snapshotId);
      }
      await deleteSnapshotContentsBestEffort(adapter, documentPath, cleanupIds);
      return newEntry;
    }
    // 明确冲突（未写入）：保留正文，基于最新索引重算后重试
  }

  if (contentPersisted) {
    // 全部 CAS 均明确返回 false，本快照 ID 从未发布，可安全清理自有正文
    await deleteSnapshotContentsBestEffort(adapter, documentPath, [snapshotId]);
  }
  throw new HistoryCommitConflictError(documentPath, "record", maxAttempts);
}

async function deleteSnapshotLegacy(
  adapter: HistoryStorageAdapter,
  documentPath: string,
  snapshotId: string,
): Promise<void> {
  const index = await adapter.loadIndex(documentPath);
  if (!index) return;

  const nextIndex: DocumentHistoryIndex = {
    documentPath,
    entries: index.entries.filter((entry) => entry.id !== snapshotId),
  };
  await adapter.saveIndex(nextIndex);
  await adapter.deleteSnapshot(documentPath, snapshotId);
}

async function deleteSnapshotVersioned(
  adapter: VersionedHistoryStorageAdapter,
  documentPath: string,
  snapshotId: string,
  maxAttempts: number,
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { index, version } = await adapter.loadIndexVersioned(documentPath);
    if (!index) return;

    const hasSnapshot = index.entries.some((entry) => entry.id === snapshotId);
    if (!hasSnapshot) {
      // 目标已不在当前索引：幂等清理其残留正文，不复活旧索引内容，也不触碰其他快照
      await adapter.deleteSnapshot(documentPath, snapshotId);
      return;
    }

    const nextIndex: DocumentHistoryIndex = {
      documentPath,
      entries: index.entries.filter((entry) => entry.id !== snapshotId),
    };

    let committed: boolean;
    try {
      committed = await adapter.compareAndSwapIndex(documentPath, version, nextIndex);
    } catch (error) {
      // 提交结果未知：不重放删除，也不清理正文，交给明确的错误及后续显式重试处理
      throw new HistoryCommitOutcomeUnknownError(documentPath, "delete", error);
    }

    if (committed) {
      // 索引确认移除后才删除该目标正文；若正文清理失败，显式重试会走上方幂等清理分支
      await adapter.deleteSnapshot(documentPath, snapshotId);
      return;
    }
  }

  throw new HistoryCommitConflictError(documentPath, "delete", maxAttempts);
}

async function clearHistoryVersioned(
  adapter: VersionedHistoryStorageAdapter,
  documentPath: string,
  maxAttempts: number,
): Promise<void> {
  // 冻结首次读到的快照 ID 集合：清空只清理这批目标，不把并发新增的快照纳入破坏范围
  let frozenIds: Set<string> | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const { index, version } = await adapter.loadIndexVersioned(documentPath);
    const existingEntries = index?.entries ?? [];
    if (frozenIds === null) {
      frozenIds = new Set(existingEntries.map((entry) => entry.id));
    }
    const activeFrozenIds = frozenIds;

    // CAS 冲突后仅移除冻结集合与当前索引的交集，保留冲突期间其他客户端新增的快照
    const removedEntries = existingEntries.filter((entry) => activeFrozenIds.has(entry.id));
    const remainingEntries = existingEntries.filter((entry) => !activeFrozenIds.has(entry.id));
    const nextIndex: DocumentHistoryIndex = {
      documentPath,
      entries: remainingEntries,
    };

    let committed: boolean;
    try {
      committed = await adapter.compareAndSwapIndex(documentPath, version, nextIndex);
    } catch (error) {
      // 提交结果未知：禁止盲重放清空，也不清理任何正文，避免删除之后由 B 确认的新快照
      throw new HistoryCommitOutcomeUnknownError(documentPath, "clear", error);
    }

    if (committed) {
      // 仅清理本次提交实际从提交前索引中移除的交集快照正文
      await deleteSnapshotContentsBestEffort(
        adapter,
        documentPath,
        removedEntries.map((entry) => entry.id),
      );
      return;
    }
  }

  throw new HistoryCommitConflictError(documentPath, "clear", maxAttempts);
}

interface PruneResult {
  readonly kept: DocumentHistoryEntry[];
  readonly pruned: DocumentHistoryEntry[];
}

/**
 * 历史版本超限修剪算法：
 * 当超过上限时，从最老的条目开始剔除；若某条目是当天唯一的快照，则尽量予以保留以防按天断代。
 * 第二轮若仍超限，则纯按 FIFO 顺序淘汰最老条目。
 */
function selectEntriesToPrune(
  entries: readonly DocumentHistoryEntry[],
  targetMax: number,
): PruneResult {
  if (entries.length <= targetMax) {
    return { kept: [...entries], pruned: [] };
  }

  const excess = entries.length - targetMax;
  const prunedSet = new Set<string>();

  // 记录每一天（年月日）的第一条快照 ID（保护日快照）
  const dailyFirstSnapshotIds = new Set<string>();
  const seenDays = new Set<string>();
  for (const entry of entries) {
    const dayKey = new Date(entry.timestamp).toISOString().slice(0, 10);
    if (!seenDays.has(dayKey)) {
      seenDays.add(dayKey);
      dailyFirstSnapshotIds.add(entry.id);
    }
  }

  // 第一轮：淘汰非日首版本的旧快照
  let prunedCount = 0;
  for (let i = 0; i < entries.length && prunedCount < excess; i++) {
    const entry = entries[i];
    if (!dailyFirstSnapshotIds.has(entry.id)) {
      prunedSet.add(entry.id);
      prunedCount += 1;
    }
  }

  // 第二轮：若仍超限，纯按 FIFO 顺序淘汰最老条目
  for (let i = 0; i < entries.length && prunedCount < excess; i++) {
    const entry = entries[i];
    if (!prunedSet.has(entry.id)) {
      prunedSet.add(entry.id);
      prunedCount += 1;
    }
  }

  const kept: DocumentHistoryEntry[] = [];
  const pruned: DocumentHistoryEntry[] = [];
  for (const entry of entries) {
    if (prunedSet.has(entry.id)) {
      pruned.push(entry);
    } else {
      kept.push(entry);
    }
  }
  return { kept, pruned };
}

function makeMemorySnapshotKey(docPath: string, snapshotId: string): string {
  return `${docPath}::${snapshotId}`;
}

function cloneHistoryIndex(index: DocumentHistoryIndex): DocumentHistoryIndex {
  return {
    documentPath: index.documentPath,
    entries: index.entries.map((entry) => ({ ...entry })),
  };
}

/**
 * 内存历史版本存储适配器（专供单元测试与纯无头环境使用）。
 * 所有客户端共享同一适配器实例时，version + compareAndSwapIndex 模拟跨客户端原子条件提交。
 */
export function createMemoryHistoryStorageAdapter(): HistoryStorageAdapter {
  const indexMap = new Map<string, DocumentHistoryIndex>();
  const snapshotMap = new Map<string, string>();
  const versionMap = new Map<string, number>();

  const getVersion = (documentPath: string): string => String(versionMap.get(documentPath) ?? 0);
  const advanceVersion = (documentPath: string): void => {
    versionMap.set(documentPath, (versionMap.get(documentPath) ?? 0) + 1);
  };

  return {
    async loadIndex(documentPath) {
      const idx = indexMap.get(documentPath);
      return idx ? cloneHistoryIndex(idx) : null;
    },
    async saveIndex(index) {
      indexMap.set(index.documentPath, cloneHistoryIndex(index));
      advanceVersion(index.documentPath);
    },
    async loadIndexVersioned(documentPath): Promise<VersionedDocumentHistoryIndex> {
      const idx = indexMap.get(documentPath);
      return {
        index: idx ? cloneHistoryIndex(idx) : null,
        version: getVersion(documentPath),
      };
    },
    async compareAndSwapIndex(documentPath, expectedVersion, nextIndex) {
      // 方法内部无 await，单线程 JS 中读写版本与索引为原子操作
      if (getVersion(documentPath) !== expectedVersion) {
        return false;
      }
      indexMap.set(documentPath, cloneHistoryIndex(nextIndex));
      advanceVersion(documentPath);
      return true;
    },
    async loadSnapshot(documentPath, snapshotId) {
      return snapshotMap.get(makeMemorySnapshotKey(documentPath, snapshotId)) ?? null;
    },
    async saveSnapshot(documentPath, snapshotId, content) {
      snapshotMap.set(makeMemorySnapshotKey(documentPath, snapshotId), content);
    },
    async deleteSnapshot(documentPath, snapshotId) {
      snapshotMap.delete(makeMemorySnapshotKey(documentPath, snapshotId));
    },
    async clearHistory(documentPath) {
      indexMap.delete(documentPath);
      for (const key of snapshotMap.keys()) {
        if (key.startsWith(`${documentPath}::`)) {
          snapshotMap.delete(key);
        }
      }
      // 清空也必须推进版本，避免持有旧版本的写入通过 ABA 复活旧索引
      advanceVersion(documentPath);
    },
  };
}
