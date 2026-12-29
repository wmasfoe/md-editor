/**
 * @file reference-index-store.ts
 * @description 工作区引用索引的宿主编排（桌面端）：把目录树、文件系统端口与编辑器快照拼成一份索引。
 *
 * 生命周期：
 * - **惰性启动**：侧栏第一次进入关系模式时由面板调用 `start()`；没进过关系模式不会发生任何扫描；
 * - **根目录切换**：`folder` 变化导致根目录不同 → 丢弃上一个工作区的索引并整轮重扫（扫描器会取消
 *   旧任务，晚到结果不写入新状态）；
 * - **树差量重扫**：`folder-changed` 已经由目录树承担（`folder-watch-reactions` → 文件树刷新），因此
 *   这里只订阅文件树：树节点带 `mtimeMs`/`size` 令牌，一次树变化就是一次按令牌的差量重扫，
 *   不额外叠加去抖；
 * - **文档缓存失效**：`md-editor-document-changed` 只带当前文档路径 → 让该文件缓存失效并重扫；
 * - **覆盖层**：当前打开文档用编辑器快照覆盖同路径的磁盘内容（`source: "buffer"`），
 *   所以未保存的编辑立刻进入关系图。
 *
 * 状态语义：`empty` 无工作区；`scanning` 扫描中（保留上一轮结果，正文编辑不受影响）；
 * `ready` 本轮扫描完成（逐文件读取失败仍在 `errors` 里，可 `retry()`）；`error` 整轮扫描失败。
 *
 * **扫描代次**：`scanGeneration` 在每轮 `runScan` 的 `set({status:"scanning"})` 同一同步段自增。
 * 文件树在 `set({folder})` 之后才订阅到变化，所以「移动前取样的代次」永远小于「本次移动后的新代次」；
 * 旧的 ready 状态即使还在，也不会让 `waitForReadyAfter` 误判（见 link-update-store）。
 *
 * **目录树修订号**：代次只回答「是不是更新的一轮」，回答不了「这一轮列的是不是移动后的树」——
 * 移动进行中由别的来源（保存/外部变更）启动的扫描代次也更新，读却还是旧树。因此每轮扫描同段记录
 * 它读到的 `treeRevision`（文件树每次换新时单调递增），链接修复在移动后取样修订号，
 * 等待条件同时要求「读到的树不早于移动后那一版」。
 */

import { extractMarkdownReferences } from "@md-editor/editor";
import type { MarkdownReference } from "@md-editor/editor";
import { isSameOrChildPath, normalizePath } from "@md-editor/file-system";
import type { FileService, MarkdownFileTreeNode } from "@md-editor/file-system";
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import { checkPathExists } from "../../desktop/file-adapter";
import { listenToDocumentChanged } from "../../desktop/document-watcher-events";
import { runtime } from "../runtime/editor-runtime";
import {
  buildReferenceIndex,
  type ReferenceAttachment,
  type ReferenceEdge,
  type ReferenceIndexDocument,
  type UnresolvedReference,
} from "../references/reference-index";
import {
  createReferenceScanner,
  type ReferenceScanEntry,
  type ReferenceScanFailure,
  type ReferenceScanResult,
  type ReferenceScanner,
  type ReferenceScannerPorts,
} from "../references/reference-scanner";
import {
  extractReferenceSource,
  LARGE_REFERENCE_DOCUMENT_CHARS,
  type ReferenceExtraction,
  referenceRetryDigest,
} from "../references/reference-extraction";
import { extractReferenceSourceInWorker } from "../references/reference-worker";
import { useFileTreeStore } from "./file-tree-store";

export type ReferenceIndexStatus = "empty" | "scanning" | "ready" | "error";

export interface ReferenceIndexStoreState {
  status: ReferenceIndexStatus;
  /**
   * 已完成（或正在进行）的扫描代次，单调递增，`0` 表示还没有开始扫描。
   *
   * 它是「我等待的这一轮扫描」的唯一凭据：调用方在触发文件变化**之前**取样，
   * 之后用 {@link ReferenceIndexStoreState.waitForReadyAfter} 等待更晚的一轮。
   */
  scanGeneration: number;
  /**
   * 目录树修订号：文件树每次换新（`set({folder})`）时单调递增，`0` 表示还没有树。
   *
   * 它是「这一轮扫描读的是哪一版树」的确定性凭据（不依赖时钟）：移动完成后的树刷新会让它前进，
   * 链接修复在移动后取样它，等待时要求目标轮次读到的树不早于这一版。
   */
  treeRevision: number;
  /**
   * 当前（或最近一轮）扫描**读到的目录树修订号**，`0` 表示还没有开始扫描。
   *
   * 代次只能回答「是不是更新的一轮」，回答不了「这一轮列的是不是移动后的树」：
   * 移动进行中由别的来源（保存/外部变更触发的重扫）启动的那一轮代次也更新，
   * 但它读的还是移动前的树。等待条件因此同时要求 {@link waitForReadyAfter} 的
   * `afterTreeRevision`：只有「读到移动后那棵树」的扫描才算数。
   */
  scanTreeRevision: number;
  /** 当前索引对应的工作区根目录；无工作区时为 `null`。 */
  workspaceRoot: string | null;
  documents: readonly ReferenceIndexDocument[];
  forward: ReadonlyMap<string, readonly ReferenceEdge[]>;
  reverse: ReadonlyMap<string, readonly ReferenceEdge[]>;
  attachments: readonly ReferenceAttachment[];
  unresolved: readonly UnresolvedReference[];
  /** 逐文件读取失败（面板单独列出）或整轮扫描失败（单条，`path` 为根目录）。 */
  errors: readonly ReferenceScanFailure[];
  /** 首次进入关系模式时调用（幂等）：建立订阅并完成首次扫描。 */
  start: () => Promise<void>;
  /** 重新扫描当前工作区（失败文件不会被缓存，重扫即重读）。 */
  retry: () => Promise<void>;
  /**
   * 等待「代次超过 `afterGeneration`、且读到的树修订号不早于 `afterTreeRevision` 的 ready」。
   *
   * - 已经满足（`ready` 且代次更大、树修订号足够新）立即 `true`；
   * - 否则订阅 store，满足时 `true`；
   * - 超时（默认 {@link REFERENCE_INDEX_READY_TIMEOUT_MS}）或 dispose 后 `false`，永不悬挂。
   *
   * `afterTreeRevision` 缺省为 `0`（只看代次）：链接修复会传入移动完成后取样到的树修订号，
   * 排除「移动进行中启动、读的还是旧树」的那一轮扫描。
   */
  waitForReadyAfter: (
    afterGeneration: number,
    timeoutMs?: number,
    afterTreeRevision?: number,
  ) => Promise<boolean>;
  /** 「当前文档磁盘内容已变」：让该文件缓存失效并重扫。 */
  handleDocumentChanged: (path: string) => Promise<void>;
  /**
   * 「这一批文档的磁盘内容已变」：逐个失效缓存后只重扫一次。
   *
   * 链接修复一次会改写多篇文档，逐篇调用 `handleDocumentChanged` 会触发 N 轮全量扫描；
   * 这里把失效与重扫分开，批量 apply 之后只需要一次扫描。
   */
  handleDocumentsChanged: (paths: readonly string[]) => Promise<void>;
  /** 退订并清空缓存与状态。 */
  dispose: () => void;
}

export type ReferenceIndexStore = UseBoundStore<StoreApi<ReferenceIndexStoreState>>;

export interface ReferenceIndexStoreDependencies {
  readonly ports: ReferenceScannerPorts;
  /** 引用抽取实现，默认 `extractMarkdownReferences`。 */
  readonly extractReferences?: (markdown: string) => readonly MarkdownReference[];
  readonly extractLargeReferences?: typeof extractReferenceSourceInWorker;
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 递归收集文件树里的 Markdown 节点（令牌随节点返回）。 */
function listMarkdownEntries(
  node: MarkdownFileTreeNode,
  entries: ReferenceScanEntry[] = [],
): ReferenceScanEntry[] {
  if (node.kind === "markdown") {
    entries.push({ path: node.path, mtimeMs: node.mtimeMs, size: node.size });
    return entries;
  }
  for (const child of node.children ?? []) listMarkdownEntries(child, entries);
  return entries;
}

/** 当前工作区根目录（未打开文件夹时为 `null`）。 */
function currentWorkspaceRoot(): string | null {
  const folder = useFileTreeStore.getState().folder;
  return folder ? normalizePath(folder.rootPath) : null;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 桌面端默认端口：文件树提供路径与令牌，文件服务负责读取与存在性检查。 */
export function createDesktopReferenceScannerPorts(
  fileService: FileService,
): ReferenceScannerPorts {
  return {
    async listMarkdownPaths(rootPath) {
      const folder = useFileTreeStore.getState().folder;
      if (!folder || normalizePath(folder.rootPath) !== rootPath) return [];
      return listMarkdownEntries(folder.tree).toSorted((left, right) =>
        comparePaths(normalizePath(left.path), normalizePath(right.path)),
      );
    },
    async readMarkdownFile(path, rootPath) {
      if (!fileService.readWorkspaceMarkdownFile)
        throw new Error("Workspace reads are unavailable");
      return fileService.readWorkspaceMarkdownFile(rootPath, path);
    },
    checkPathExists,
  };
}

/** 链接修复计划等待索引刷新的默认超时。 */
export const REFERENCE_INDEX_READY_TIMEOUT_MS = 5000;

const EMPTY_INDEX_STATE = {
  documents: [] as readonly ReferenceIndexDocument[],
  forward: new Map<string, readonly ReferenceEdge[]>(),
  reverse: new Map<string, readonly ReferenceEdge[]>(),
  attachments: [] as readonly ReferenceAttachment[],
  unresolved: [] as readonly UnresolvedReference[],
};

/** 大文档使用不同的空闲间隔，避免连续输入时反复启动 worker。 */
const HUGE_DOCUMENT_OVERLAY_CHARS = 512 * 1024;
const LARGE_DOCUMENT_OVERLAY_DELAY_MS = 600;
const HUGE_DOCUMENT_OVERLAY_DELAY_MS = 2000;

interface OverlayInput {
  readonly path: string;
  readonly markdown: string;
}

interface PendingOverlay extends OverlayInput {
  readonly controller: AbortController;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function createReferenceIndexStore(
  dependencies: ReferenceIndexStoreDependencies,
): ReferenceIndexStore {
  const extractReferences = dependencies.extractReferences ?? extractMarkdownReferences;
  const extractLargeReferences =
    dependencies.extractLargeReferences ?? extractReferenceSourceInWorker;
  const scanner: ReferenceScanner = createReferenceScanner({
    ports: dependencies.ports,
    extractReferences,
    extractLargeReferences,
  });

  let started = false;
  let disposers: (() => void)[] = [];
  let lastScan: ReferenceScanResult | null = null;
  let overlay: (OverlayInput & { readonly document: ReferenceIndexDocument }) | null = null;
  let pending: PendingOverlay | null = null;

  const store = create<ReferenceIndexStoreState>()((set, get) => {
    function publishIndex(): void {
      const scan = lastScan;
      if (!scan) return;
      const documents = overlay
        ? [
            ...scan.documents.filter((document) => document.path !== overlay?.path),
            overlay.document,
          ]
        : scan.documents;
      const index = buildReferenceIndex(documents, {
        workspaceRoot: scan.rootPath,
        pathExists: (path) => scan.existingPaths.has(path),
      });
      set({
        documents: index.documents,
        forward: index.forward,
        reverse: index.reverse,
        attachments: index.attachments,
        unresolved: index.unresolved,
      });
    }

    function cancelPendingOverlay(): void {
      if (!pending) return;
      clearTimeout(pending.timer);
      pending.controller.abort();
      pending = null;
    }

    function applyOverlay(input: OverlayInput, extraction: ReferenceExtraction): void {
      overlay = {
        ...input,
        document: {
          path: input.path,
          references: extraction.references,
          referenceLines: extraction.lines,
          referenceOccurrences: extraction.occurrences,
          ...(extraction.references.length
            ? { retrySourceDigest: referenceRetryDigest(input.markdown) }
            : {}),
          source: "buffer",
        },
      };
    }

    /** A rescan publishes with the cached overlay and leaves any pending extraction in place. */
    function updateOverlay(): boolean {
      const snapshot = runtime.document.getSnapshot();
      const path = snapshot.filePath ? normalizePath(snapshot.filePath) : null;
      const root = lastScan?.rootPath;
      if (!path || !root || !isSameOrChildPath(path, root)) {
        cancelPendingOverlay();
        const hadOverlay = overlay !== null;
        overlay = null;
        return hadOverlay;
      }
      const { markdown } = snapshot;
      if (pending?.path === path && pending.markdown === markdown) return false;
      cancelPendingOverlay();
      if (overlay?.path === path && overlay.markdown === markdown) return false;

      const input = { path, markdown };
      if (markdown.length <= LARGE_REFERENCE_DOCUMENT_CHARS) {
        applyOverlay(input, extractReferenceSource(markdown, extractReferences));
        return true;
      }

      const switchedDocument = overlay !== null && overlay.path !== path;
      if (switchedDocument) overlay = null;
      const delay =
        markdown.length > HUGE_DOCUMENT_OVERLAY_CHARS
          ? HUGE_DOCUMENT_OVERLAY_DELAY_MS
          : LARGE_DOCUMENT_OVERLAY_DELAY_MS;
      const controller = new AbortController();
      pending = {
        ...input,
        controller,
        timer: setTimeout(() => {
          void extractLargeReferences(markdown, controller.signal).then(
            (extraction) => {
              if (pending?.controller !== controller) return;
              pending = null;
              applyOverlay(input, extraction);
              publishIndex();
            },
            (error: unknown) => {
              if (pending?.controller !== controller) return;
              pending = null;
              set({
                errors: [...(lastScan?.failed ?? []), { path, message: describeError(error) }],
              });
            },
          );
        }, delay),
      };
      return switchedDocument;
    }

    function resetIndex(status: ReferenceIndexStatus, workspaceRoot: string | null): void {
      cancelPendingOverlay();
      scanner.clear();
      lastScan = null;
      overlay = null;
      set({ status, workspaceRoot, errors: [], ...EMPTY_INDEX_STATE });
    }

    async function runScan(rootPath: string): Promise<void> {
      // 代次必须在与 scanning 同一个同步段里前进：调用方的 baseline 早于这一轮，
      // 否则它会把本轮算进基线，`> baseline` 永不成立。
      // `scanTreeRevision` 同段记录「这一轮读的是哪一版目录树」：等待方用它排除
      // 「移动进行中启动、读的还是旧树」的那一轮扫描。订阅保证树变化时修订号先于
      // 新扫描前进，因此这里取到的是本轮扫描即将枚举的树版本。
      const generation = get().scanGeneration + 1;
      set({
        status: "scanning",
        workspaceRoot: rootPath,
        scanGeneration: generation,
        scanTreeRevision: get().treeRevision,
      });
      let result: ReferenceScanResult;
      try {
        result = await scanner.scan(rootPath);
      } catch (error) {
        if (!started || get().workspaceRoot !== rootPath) return;
        if (get().scanGeneration !== generation) return;
        set({ status: "error", errors: [{ path: rootPath, message: describeError(error) }] });
        return;
      }
      if (!started) return;
      // 晚到结果：根目录已切换时整轮丢弃，绝不写入新工作区的状态。
      if (result.cancelled || get().workspaceRoot !== rootPath) return;
      // 晚到结果：更新的扫描已经启动时，旧结果不能覆盖新状态（哪怕它没被取消信号追上），
      // 否则「旧树文档 + 新代次/新树修订号」的错位状态会骗过等待条件。
      if (get().scanGeneration !== generation) return;

      lastScan = result;
      updateOverlay();
      publishIndex();
      set({ status: "ready", errors: result.failed });
    }

    async function handleFolderChanged(): Promise<void> {
      if (!started) return;
      const root = currentWorkspaceRoot();
      if (!root) {
        resetIndex("empty", null);
        return;
      }
      if (get().workspaceRoot !== root) {
        // 根目录切换：先清空上一个工作区的索引，再让扫描器（内部取消旧任务）整轮重扫。
        resetIndex("scanning", root);
      }
      await runScan(root);
    }

    /** 这一轮等待还能继续吗：ready、代次更大、且读到的树不早于 `afterTreeRevision`。 */
    const isWaitSatisfied = (
      state: ReferenceIndexStoreState,
      afterGeneration: number,
      afterTreeRevision: number,
    ): boolean =>
      started &&
      state.status === "ready" &&
      state.scanGeneration > afterGeneration &&
      state.scanTreeRevision >= afterTreeRevision;

    return {
      status: "empty",
      scanGeneration: 0,
      treeRevision: 0,
      scanTreeRevision: 0,
      workspaceRoot: null,
      errors: [],
      ...EMPTY_INDEX_STATE,

      start: async () => {
        if (started) return;
        started = true;

        disposers.push(
          useFileTreeStore.subscribe((state, previous) => {
            if (state.folder === previous.folder) return;
            // 目录树换了一版：修订号必须先于新扫描前进，同一同步段里启动的扫描
            // 就会记录新修订号，等待方据此区分「移动前的树」与「移动后的树」。
            set({ treeRevision: get().treeRevision + 1 });
            void handleFolderChanged();
          }),
        );
        const disposeDocumentEvent = listenToDocumentChanged((path) => {
          void get().handleDocumentChanged(path);
        });
        if (disposeDocumentEvent) disposers.push(disposeDocumentEvent);
        disposers.push(
          runtime.document.subscribeSnapshot(() => {
            if (started && lastScan && updateOverlay()) publishIndex();
          }),
        );

        const root = currentWorkspaceRoot();
        if (!root) {
          resetIndex("empty", null);
          return;
        }
        await runScan(root);
      },

      retry: async () => {
        const root = currentWorkspaceRoot() ?? get().workspaceRoot;
        if (!root) {
          resetIndex("empty", null);
          return;
        }
        await runScan(root);
      },

      waitForReadyAfter: (
        afterGeneration,
        timeoutMs = REFERENCE_INDEX_READY_TIMEOUT_MS,
        afterTreeRevision = 0,
      ) =>
        new Promise<boolean>((resolve) => {
          if (isWaitSatisfied(get(), afterGeneration, afterTreeRevision)) {
            resolve(true);
            return;
          }
          // dispose 后没人再推进代次，直接失败，不能让等待悬挂到超时。
          if (!started || get().status === "empty") {
            resolve(false);
            return;
          }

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
          unsubscribe = store.subscribe((state) => {
            if (isWaitSatisfied(state, afterGeneration, afterTreeRevision)) settle(true);
            else if (state.status === "empty") settle(false);
          });
          timer = setTimeout(() => settle(false), Math.max(0, timeoutMs));
        }),

      handleDocumentChanged: async (path) => {
        scanner.invalidate(path);
        if (!started) return;
        const root = get().workspaceRoot;
        if (root) await runScan(root);
      },

      handleDocumentsChanged: async (paths) => {
        for (const path of paths) scanner.invalidate(path);
        if (!started) return;
        const root = get().workspaceRoot;
        if (root) await runScan(root);
      },

      dispose: () => {
        started = false;
        for (const dispose of disposers) dispose();
        disposers = [];
        resetIndex("empty", null);
      },
    };
  });

  return store;
}
