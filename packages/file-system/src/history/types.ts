/**
 * @fileoverview 文档历史版本快照元数据与存储契约
 */

export type HistorySnapshotTrigger = "manual-save" | "auto-idle" | "pre-restore";

export interface DocumentHistoryEntry {
  /** 快照唯一标识符 */
  readonly id: string;
  /** 快照创建时间戳（毫秒） */
  readonly timestamp: number;
  /** 总字符数 */
  readonly charCount: number;
  /** 总行数 */
  readonly lineCount: number;
  /** 内容散列值（用于快速去重） */
  readonly contentSha256: string;
  /** 触发源类型 */
  readonly trigger: HistorySnapshotTrigger;
}

export interface DocumentHistoryIndex {
  readonly documentPath: string;
  readonly entries: readonly DocumentHistoryEntry[];
}

/**
 * 带存储版本的文档历史索引快照（跨客户端条件提交用）。
 * version 为不透明字符串，每次成功提交（含清空）都必须推进且不得回退或复用，防止 ABA。
 */
export interface VersionedDocumentHistoryIndex {
  readonly index: DocumentHistoryIndex | null;
  readonly version: string;
}

export interface HistoryStorageAdapter {
  loadIndex(documentPath: string): Promise<DocumentHistoryIndex | null>;
  saveIndex(index: DocumentHistoryIndex): Promise<void>;
  loadSnapshot(documentPath: string, snapshotId: string): Promise<string | null>;
  saveSnapshot(documentPath: string, snapshotId: string, content: string): Promise<void>;
  deleteSnapshot(documentPath: string, snapshotId: string): Promise<void>;
  clearHistory(documentPath: string): Promise<void>;

  /**
   * 可选的版本化条件提交配对接口。
   * 必须与 compareAndSwapIndex 同时实现；同时存在时 HistoryStore 才启用跨客户端并发安全路径，
   * 未实现该配对的旧适配器继续走兼容路径。
   */
  loadIndexVersioned?(documentPath: string): Promise<VersionedDocumentHistoryIndex>;

  /**
   * 仅当存储当前版本等于 expectedVersion 时，原子写入 nextIndex 并推进版本。
   *
   * - 写入成功返回 true；版本不匹配返回 false，且不得修改索引或版本。
   * - 实现必须跨客户端/跨进程原子（例如文件锁 + 临时文件原子替换），并按 documentPath 隔离。
   * - 即使 nextIndex 与当前索引内容相同（例如清空已为空的索引），成功提交也必须推进版本防止 ABA。
   * - 抛出异常表示提交结果不确定（可能已写入也可能未写入），调用方不得据此删除快照正文。
   */
  compareAndSwapIndex?(
    documentPath: string,
    expectedVersion: string,
    nextIndex: DocumentHistoryIndex,
  ): Promise<boolean>;
}
