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
 */

import { extractMarkdownReferences } from "@md-editor/editor";
import type { MarkdownReference } from "@md-editor/editor";
import type { DocumentSnapshot } from "@md-editor/core";
import { isSameOrChildPath, normalizePath } from "@md-editor/file-system";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { create } from "zustand";
import type { StoreApi, UseBoundStore } from "zustand";
import { checkPathExists, createDesktopFileAdapter } from "../../desktop/file-adapter";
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
import { useFileTreeStore } from "./file-tree-store";

export type ReferenceIndexStatus = "empty" | "scanning" | "ready" | "error";

export interface ReferenceIndexStoreState {
  status: ReferenceIndexStatus;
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
  /** 「当前文档磁盘内容已变」：让该文件缓存失效并重扫。 */
  handleDocumentChanged: (path: string) => Promise<void>;
  /** 退订并清空缓存与状态。 */
  dispose: () => void;
}

export type ReferenceIndexStore = UseBoundStore<StoreApi<ReferenceIndexStoreState>>;

export interface ReferenceIndexStoreDependencies {
  /** 扫描端口；缺省绑定桌面端文件服务与文件树。 */
  readonly ports?: ReferenceScannerPorts;
  /** 引用抽取实现，默认 `extractMarkdownReferences`。 */
  readonly extractReferences?: (markdown: string) => readonly MarkdownReference[];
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

/** 与扫描器同一套行号计算：覆盖层也要给出引用位置的行号。 */
function lineNumbersFor(
  markdown: string,
  references: readonly MarkdownReference[],
): readonly number[] {
  const lines: number[] = [];
  let line = 1;
  let scannedTo = 0;
  for (const reference of references) {
    const limit = Math.max(0, Math.min(reference.sourceRange.from, markdown.length));
    for (let index = scannedTo; index < limit; index += 1) {
      if (markdown.charCodeAt(index) === 10) line += 1;
    }
    scannedTo = Math.max(scannedTo, limit);
    lines.push(line);
  }
  return lines;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 桌面端默认端口：文件树提供路径与令牌，文件服务负责读取与存在性检查。 */
function createDesktopReferenceScannerPorts(): ReferenceScannerPorts {
  const adapter = createDesktopFileAdapter();
  return {
    async listMarkdownPaths(rootPath) {
      const folder = useFileTreeStore.getState().folder;
      if (!folder || normalizePath(folder.rootPath) !== rootPath) return [];
      return listMarkdownEntries(folder.tree).toSorted((left, right) =>
        comparePaths(normalizePath(left.path), normalizePath(right.path)),
      );
    },
    readMarkdownFile: (path, rootPath) => {
      if (rootPath && adapter.readWorkspaceMarkdownFile) {
        return adapter.readWorkspaceMarkdownFile(rootPath, path);
      }
      return adapter.readMarkdownFile(path);
    },
    checkPathExists,
  };
}

const EMPTY_INDEX_STATE = {
  documents: [] as readonly ReferenceIndexDocument[],
  forward: new Map<string, readonly ReferenceEdge[]>(),
  reverse: new Map<string, readonly ReferenceEdge[]>(),
  attachments: [] as readonly ReferenceAttachment[],
  unresolved: [] as readonly UnresolvedReference[],
};

/**
 * 创建索引 store。
 *
 * 工厂形态让测试与 e2e 注入自己的扫描端口；应用只使用下面的单例。
 */
/**
 * 覆盖层超过这个字符数就不在输入路径上同步抽取。
 *
 * 用字符数而不是字节数：CJK 文档 300 KB 只有约 10 万字符，按字节判断会漏掉这类「看起来
 * 不大、抽取却要秒级」的文档。64 K 字符已经覆盖绝大多数正常文档。
 */
const LARGE_DOCUMENT_OVERLAY_CHARS = 64 * 1024;

/** 超过这个字符数时把空闲重建再拉长，避免一次按键就触发秒级解析。 */
const HUGE_DOCUMENT_OVERLAY_CHARS = 512 * 1024;

/** 大文档覆盖层的空闲重建延迟。 */
const LARGE_DOCUMENT_OVERLAY_DELAY_MS = 600;
const HUGE_DOCUMENT_OVERLAY_DELAY_MS = 2000;

export function createReferenceIndexStore(
  dependencies: ReferenceIndexStoreDependencies = {},
): ReferenceIndexStore {
  const extractReferences = dependencies.extractReferences ?? extractMarkdownReferences;
  const scanner: ReferenceScanner = createReferenceScanner({
    ports: dependencies.ports ?? createDesktopReferenceScannerPorts(),
    extractReferences,
  });

  let started = false;
  let disposers: (() => void)[] = [];
  let lastScan: ReferenceScanResult | null = null;
  /** 上一次构建覆盖层时的 (路径, 正文)，避免无关的文档 transition 触发重建。 */
  let overlayPath: string | null = null;
  let overlayMarkdown: string | null = null;
  /** 大文档覆盖层的延迟重建句柄：正文变化不再同步跑完整抽取。 */
  let overlayTimer: ReturnType<typeof setTimeout> | null = null;

  const store = create<ReferenceIndexStoreState>()((set, get) => {
    /**
     * 当前打开文档覆盖磁盘内容。
     *
     * 只有落在工作区内的文档才进索引：工作区外的文档没有图谱语境，强行加入会画出工作区外的节点。
     */
    function withOpenDocument(
      documents: readonly ReferenceIndexDocument[],
      snapshot: DocumentSnapshot,
    ): readonly ReferenceIndexDocument[] {
      if (!snapshot.filePath) return documents;
      const path = normalizePath(snapshot.filePath);
      const root = lastScan?.rootPath ?? null;
      if (root && !isSameOrChildPath(path, root)) return documents;

      const bufferReferences = extractReferences(snapshot.markdown);
      const buffer: ReferenceIndexDocument = {
        path,
        markdown: snapshot.markdown,
        references: bufferReferences,
        referenceLines: lineNumbersFor(snapshot.markdown, bufferReferences),
        source: "buffer",
      };
      return [...documents.filter((document) => document.path !== path), buffer];
    }

    function rebuild(): void {
      const scan = lastScan;
      if (!scan) return;
      const snapshot = runtime.document.getSnapshot();
      const index = buildReferenceIndex(withOpenDocument(scan.documents, snapshot), {
        workspaceRoot: scan.rootPath,
        pathExists: (path) => scan.existingPaths.has(path),
      });
      overlayPath = snapshot.filePath;
      overlayMarkdown = snapshot.markdown;
      set({
        documents: index.documents,
        forward: index.forward,
        reverse: index.reverse,
        attachments: index.attachments,
        unresolved: index.unresolved,
      });
    }

    function clearOverlayTimer(): void {
      if (!overlayTimer) return;
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }

    function resetIndex(status: ReferenceIndexStatus, workspaceRoot: string | null): void {
      clearOverlayTimer();
      lastScan = null;
      overlayPath = null;
      overlayMarkdown = null;
      set({ status, workspaceRoot, errors: [], ...EMPTY_INDEX_STATE });
    }

    async function runScan(rootPath: string): Promise<void> {
      set({ status: "scanning", workspaceRoot: rootPath });
      let result: ReferenceScanResult;
      try {
        result = await scanner.scan(rootPath);
      } catch (error) {
        if (!started || get().workspaceRoot !== rootPath) return;
        set({ status: "error", errors: [{ path: rootPath, message: describeError(error) }] });
        return;
      }
      if (!started) return;
      // 晚到结果：根目录已切换时整轮丢弃，绝不写入新工作区的状态。
      if (result.cancelled || get().workspaceRoot !== rootPath) return;

      lastScan = result;
      set({ errors: result.failed });
      rebuild();
      set({ status: "ready" });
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

    return {
      status: "empty",
      workspaceRoot: null,
      errors: [],
      ...EMPTY_INDEX_STATE,

      start: async () => {
        if (started) return;
        started = true;

        disposers.push(
          useFileTreeStore.subscribe((state, previous) => {
            if (state.folder === previous.folder) return;
            void handleFolderChanged();
          }),
        );
        const disposeDocumentEvent = listenToDocumentChanged((path) => {
          void get().handleDocumentChanged(path);
        });
        if (disposeDocumentEvent) disposers.push(disposeDocumentEvent);
        disposers.push(
          runtime.document.subscribe(() => {
            if (!started || !lastScan) return;
            // 只比较路径与正文（同一个字符串对象时是 O(1)），避免每次按键都重建整份索引。
            const snapshot = runtime.document.getSnapshot();
            if (snapshot.filePath === overlayPath && snapshot.markdown === overlayMarkdown) return;
            if (snapshot.markdown.length > LARGE_DOCUMENT_OVERLAY_CHARS) {
              // 大文档：1.7 MB 的完整抽取是秒级，绝不能在输入路径上同步跑。
              // 先保留上一次覆盖层，空闲后再算一次。
              if (overlayTimer) clearTimeout(overlayTimer);
              overlayTimer = setTimeout(
                () => {
                  overlayTimer = null;
                  if (!started || !lastScan) return;
                  rebuild();
                },
                snapshot.markdown.length > HUGE_DOCUMENT_OVERLAY_CHARS
                  ? HUGE_DOCUMENT_OVERLAY_DELAY_MS
                  : LARGE_DOCUMENT_OVERLAY_DELAY_MS,
              );
              return;
            }
            rebuild();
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

      handleDocumentChanged: async (path) => {
        scanner.invalidate(path);
        if (!started) return;
        const root = get().workspaceRoot;
        if (root) await runScan(root);
      },

      dispose: () => {
        started = false;
        clearOverlayTimer();
        for (const dispose of disposers) dispose();
        disposers = [];
        scanner.clear();
        resetIndex("empty", null);
      },
    };
  });

  return store;
}

export const useReferenceIndexStore = createReferenceIndexStore();
