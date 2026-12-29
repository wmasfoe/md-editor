/**
 * @file reference-scanner.ts
 * @description 工作区引用扫描器：负责 I/O（列出、读取、存在性检查）与跨轮缓存，产出可直接交给
 * `buildReferenceIndex` 的文档集合。
 *
 * 四条硬约束：
 * 1. **并发上限 6**：读取与存在性检查共用同一个闸门，一次目录事件不会打爆 IPC；
 * 2. **跳过 >2 MiB 的文件**：导出产物、数据文件不是引用关系的目标；
 * 3. **缓存只保留变更令牌与引用，不保留正文**：大工作区不会因为索引翻倍内存；
 * 4. **切换根目录即取消**：旧任务立即停手，晚到结果标记 `cancelled` 且不写入任何新状态。
 *
 * 变更判定顺序：
 * - 目录树给出 `mtimeMs`/`size` 令牌时按令牌比对，未变则**不读取**；
 * - 令牌缺失（e2e / web 夹具、旧数据）时退回读取返回的 `version` 比对 —— 读省不掉，
 *   但版本没变就不必重新抽取引用；`version` 也缺失时该文件按「每轮变更」处理；
 * - 令牌看起来没变、但 mtime 落在扫描窗口 2 s 内时同样按变更处理，规避 1 s 的文件时间粒度
 *   漏判（同秒同尺寸的编辑）。
 */

import { extractMarkdownReferences } from "@md-editor/editor";
import type { MarkdownReference } from "@md-editor/editor";
import { normalizePath } from "@md-editor/file-system";
import { collectReferenceTargets } from "./reference-index";
import {
  extractReferenceSource,
  LARGE_REFERENCE_DOCUMENT_CHARS,
  type ReferenceExtraction,
  referenceRetryDigest,
} from "./reference-extraction";
import { extractReferenceSourceInWorker } from "./reference-worker";
import type { ReferenceIndexDocument } from "./reference-index";

/** 读取与存在性检查的并发上限。 */
export const REFERENCE_SCAN_CONCURRENCY = 6;
/** 单个文件的大小上限（2 MiB）。 */
export const REFERENCE_SCAN_MAX_BYTES = 2 * 1024 * 1024;
/** mtime 与扫描窗口相差小于该值时一律按「已变更」处理。 */
export const REFERENCE_SCAN_MTIME_WINDOW_MS = 2000;

/** 目录树提供的一条 Markdown 文件记录（变更令牌可缺失）。 */
export interface ReferenceScanEntry {
  readonly path: string;
  readonly mtimeMs?: number;
  readonly size?: number;
}

/** 扫描器端口：宿主注入文件系统访问能力，扫描器本身不绑定具体运行时。 */
export interface ReferenceScannerPorts {
  /** 列出工作区内的 Markdown 文件（桌面端由目录树提供，令牌随节点一起返回）。 */
  readonly listMarkdownPaths: (rootPath: string) => Promise<readonly ReferenceScanEntry[]>;
  /**
   * 读取一篇 Markdown。
   *
   * `rootPath` 是当前工作区根：宿主据此把读取限制在工作区内（符号链接指向工作区外的
   * `.md` 必须被拒绝，而不是顺着真实路径读出去）。端口可以忽略它。
   */
  readonly readMarkdownFile: (
    path: string,
    rootPath: string,
  ) => Promise<{ readonly markdown: string; readonly version?: string }>;
  readonly checkPathExists: (absolutePath: string, rootPath: string) => Promise<boolean>;
}

/**
 * 跨轮缓存条目。
 *
 * 只保留令牌与**抽取结果**：正文永不入缓存。`version` 是令牌缺失时的回退依据；
 * 它为 `null` 表示读回来的内容没有版本，该条目无法证明「未变更」，下一轮按变更处理。
 */
export interface ReferenceCacheEntry extends ReferenceExtraction {
  readonly retrySourceDigest?: Promise<string | null>;
  readonly mtimeMs: number | null;
  readonly size: number | null;
  readonly version: string | null;
}

export interface ReferenceScanSkip {
  readonly path: string;
  readonly reason: "too-large";
}

export interface ReferenceScanFailure {
  readonly path: string;
  readonly message: string;
}

export interface ReferenceScanResult {
  /** 规范化后的根目录；`cancelled` 时同样回填，便于宿主确认丢弃的是哪一轮。 */
  readonly rootPath: string;
  /** 本轮是否因根目录切换被取消（取消轮不产生任何可用结果）。 */
  readonly cancelled: boolean;
  readonly documents: readonly ReferenceIndexDocument[];
  /** 工作区内、不在文档集合里的目标里确实存在的路径（供索引判定附件与未解析目标）。 */
  readonly existingPaths: ReadonlySet<string>;
  readonly skipped: readonly ReferenceScanSkip[];
  readonly failed: readonly ReferenceScanFailure[];
}

export interface ReferenceScannerOptions {
  readonly ports: ReferenceScannerPorts;
  /** 并发上限，默认 {@link REFERENCE_SCAN_CONCURRENCY}。 */
  readonly concurrency?: number;
  /** 文件大小上限，默认 {@link REFERENCE_SCAN_MAX_BYTES}。 */
  readonly maxFileBytes?: number;
  /** 扫描窗口时钟，测试可注入。 */
  readonly now?: () => number;
  /** 引用抽取实现，默认 `extractMarkdownReferences`；宿主可透传插件语法扩展。 */
  readonly extractReferences?: (markdown: string) => readonly MarkdownReference[];
  readonly extractLargeReferences?: typeof extractReferenceSourceInWorker;
}

export interface ReferenceScanner {
  /** 扫描一个根目录；再次调用会取消上一轮未完成的扫描。 */
  scan(rootPath: string): Promise<ReferenceScanResult>;
  /** 使某个文件的缓存失效（磁盘内容在未被观察到的情况下变化时调用）。 */
  invalidate(path: string): void;
  /** 取消在途扫描并清空缓存。 */
  clear(): void;
  /** 诊断与测试用的只读缓存快照（不含正文）。 */
  peekCache(): ReadonlyMap<string, ReferenceCacheEntry>;
}

/**
 * 以固定并发跑完所有条目。
 *
 * 同一时刻最多 `limit` 个 worker 在跑；单个条目失败由 worker 自己记录，不影响其他条目。
 */
async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  });
  await Promise.all(runners);
}

/** 被取消的一轮扫描：没有任何可用结果，宿主据此整轮丢弃。 */
function cancelledScanResult(rootPath: string): ReferenceScanResult {
  return {
    rootPath,
    cancelled: true,
    documents: [],
    existingPaths: new Set<string>(),
    skipped: [],
    failed: [],
  };
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * 判断条目是否必须重新读取。
 *
 * 令牌齐全且相等、并且 mtime 不在扫描窗口内 → 命中缓存（不读）；其余一律重读。
 */
function mustRead(
  entry: ReferenceScanEntry,
  cached: ReferenceCacheEntry | undefined,
  startedAt: number,
): boolean {
  if (!cached) return true;
  if (entry.mtimeMs === undefined || entry.size === undefined) return true;
  if (cached.mtimeMs !== entry.mtimeMs || cached.size !== entry.size) return true;
  return Math.abs(startedAt - entry.mtimeMs) < REFERENCE_SCAN_MTIME_WINDOW_MS;
}

/**
 * 创建扫描器。
 *
 * 实例持有跨轮缓存与「当前在途扫描」；同一实例的两次 `scan` 不并发，后一次取消前一次。
 */
export function createReferenceScanner(options: ReferenceScannerOptions): ReferenceScanner {
  const { ports } = options;
  const concurrency = Math.max(1, options.concurrency ?? REFERENCE_SCAN_CONCURRENCY);
  const maxFileBytes = options.maxFileBytes ?? REFERENCE_SCAN_MAX_BYTES;
  const now = options.now ?? (() => Date.now());
  const extractReferences = options.extractReferences ?? extractMarkdownReferences;
  const extractLargeReferences = options.extractLargeReferences ?? extractReferenceSourceInWorker;

  const cache = new Map<string, ReferenceCacheEntry>();
  let cacheRoot: string | null = null;
  let current: AbortController | null = null;

  async function scan(rootPath: string): Promise<ReferenceScanResult> {
    const root = normalizePath(rootPath);
    // 缓存按根隔离：切到嵌套或相邻工作区时，同一路径的旧结果可能包含当前根应排除的引用。
    if (cacheRoot !== root) {
      cache.clear();
      cacheRoot = root;
    }
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const startedAt = now();
    const cancelled = (): boolean => controller.signal.aborted;

    let entries: readonly ReferenceScanEntry[];
    try {
      entries = await ports.listMarkdownPaths(root);
    } catch (error) {
      if (cancelled()) return cancelledScanResult(root);
      throw error;
    }
    if (cancelled()) return cancelledScanResult(root);

    const ordered = [...entries].toSorted((left, right) =>
      comparePaths(normalizePath(left.path), normalizePath(right.path)),
    );
    const skipped: ReferenceScanSkip[] = [];
    const failed: ReferenceScanFailure[] = [];
    const documents: ReferenceIndexDocument[] = [];

    await forEachWithConcurrency(ordered, concurrency, async (entry) => {
      if (cancelled()) return;
      const path = normalizePath(entry.path);
      const cached = cache.get(path);

      if (!mustRead(entry, cached, startedAt)) {
        documents.push({
          path,
          references: cached!.references,
          referenceLines: cached!.lines,
          referenceOccurrences: cached!.occurrences,
          ...(cached!.retrySourceDigest !== undefined
            ? { retrySourceDigest: cached!.retrySourceDigest }
            : {}),
          source: "disk",
        });
        return;
      }

      // 令牌里的字节数已经超限时不必读：这是最常见的跳过路径。
      if (entry.size !== undefined && entry.size > maxFileBytes) {
        skipped.push({ path, reason: "too-large" });
        return;
      }

      let read: { readonly markdown: string; readonly version?: string };
      try {
        read = await ports.readMarkdownFile(path, root);
      } catch (error) {
        failed.push({ path, message: describeError(error) });
        return;
      }
      // 读到一半被取消：不写缓存、不产出文档，避免旧根目录的结果污染新状态。
      if (cancelled()) return;

      // 令牌缺失时的兜底：按 UTF-16 长度近似判大小（可能低估 CJK 字节数，仅此路径生效）。
      if (read.markdown.length > maxFileBytes) {
        skipped.push({ path, reason: "too-large" });
        return;
      }

      const version = read.version ?? null;
      let extracted: ReferenceExtraction;
      try {
        if (version !== null && cached?.version === version) extracted = cached;
        else if (read.markdown.length > LARGE_REFERENCE_DOCUMENT_CHARS) {
          extracted = await extractLargeReferences(read.markdown, controller.signal);
        } else {
          extracted = extractReferenceSource(read.markdown, extractReferences);
        }
      } catch (error) {
        if (!cancelled()) failed.push({ path, message: describeError(error) });
        return;
      }
      if (cancelled()) return;

      const { references, lines, occurrences } = extracted;
      const retrySourceDigest =
        version !== null && cached?.version === version
          ? cached.retrySourceDigest
          : references.length
            ? referenceRetryDigest(read.markdown)
            : undefined;
      cache.set(path, {
        mtimeMs: entry.mtimeMs ?? null,
        size: entry.size ?? null,
        version,
        references,
        lines,
        occurrences,
        ...(retrySourceDigest !== undefined ? { retrySourceDigest } : {}),
      });
      documents.push({
        path,
        references,
        referenceLines: lines,
        referenceOccurrences: occurrences,
        ...(retrySourceDigest !== undefined ? { retrySourceDigest } : {}),
        source: "disk",
      });
    });

    if (cancelled()) return cancelledScanResult(root);

    documents.sort((left, right) => comparePaths(left.path, right.path));

    // 存在性检查只针对「工作区内、不在文档集合里」的目标，避免逐条引用打 IPC。
    const existingPaths = new Set<string>();
    const targets = collectReferenceTargets(documents, { workspaceRoot: root });
    await forEachWithConcurrency(targets, concurrency, async (path) => {
      if (cancelled()) return;
      try {
        if (await ports.checkPathExists(path, root)) existingPaths.add(path);
      } catch {
        // 单个存在性检查失败按「不存在」处理：宁可显示未解析，也不阻塞整轮扫描。
      }
    });
    if (cancelled()) return cancelledScanResult(root);

    return {
      rootPath: root,
      cancelled: false,
      documents,
      existingPaths,
      skipped: skipped.toSorted((left, right) => comparePaths(left.path, right.path)),
      failed: failed.toSorted((left, right) => comparePaths(left.path, right.path)),
    };
  }

  return {
    scan,
    invalidate(path) {
      cache.delete(normalizePath(path));
    },
    clear() {
      current?.abort();
      current = null;
      cache.clear();
    },
    peekCache() {
      return cache;
    },
  };
}
