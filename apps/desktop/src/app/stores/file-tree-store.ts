import { create } from "zustand";
import type {
  FileTreeMutationResult,
  MarkdownFileTreeNode,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import type { TreeItemKind } from "../../types";
import { dirname, isSameOrChildPath, isSamePath } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import {
  resolveOpenAssetMutation,
  resolveOpenDocumentMutation,
} from "../files/file-tree-mutations";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import {
  advanceWorkspaceSession,
  getWorkspaceSession,
  windowOperations,
  type WorkspaceFolderRefreshProof,
} from "../runtime/workspace-operations";
import { recentFilesStore } from "../controller/recent-files-store";
import { useConfirmationStore } from "./confirmation-store";
import { useDocumentUiStore } from "./document-ui-store";
import { useFileActionStore } from "./file-action-store";
import { useSidebarStore } from "./sidebar-store";
import { watchFolder } from "../../desktop/file-adapter";
import { clearDocumentDiskBaseline, followDocumentPath } from "../controller/document-disk-sync";
import { setSidebarVisible } from "../controller/sidebar-visibility";
import { syncStyleLearningRename } from "../ai/style-learning/style-exclusions";
import { workspaceRelativePath } from "../ai/style-learning/paths";
import { useStyleLearningStore } from "../ai/style-learning/style-learning-store";
import {
  captureScanGeneration,
  publishLinkWorkspaceSession,
  scheduleLinkUpdateAfterPathChange,
} from "./link-update-store";

function syncStyleLearningRenameForTree(
  rootPath: string,
  fromPath: string,
  toPath: string,
): Promise<void> {
  const from = workspaceRelativePath(rootPath, fromPath);
  const to = workspaceRelativePath(rootPath, toPath);
  if (!from || !to) return Promise.resolve();
  return syncStyleLearningRename(rootPath, from, to).catch(() => undefined);
}

export interface FileTreeStore {
  folder: MarkdownFolder | null;
  refreshFolderForDocumentPath: (
    fileService: RuntimeFileService,
    documentPath: string,
    proof?: WorkspaceFolderRefreshProof,
  ) => Promise<void>;
  refreshOpenedFolder: (fileService: RuntimeFileService, documentPath?: string) => Promise<void>;
  showOpenedFolder: (
    folder: MarkdownFolder,
    commitDocument?: () => void,
    expectedSession?: number,
  ) => boolean;
  /** 清空当前工作区（监听根目录已消失时调用）。 */
  clearFolder: (expectedSession?: number) => "cleared" | "busy" | "stale";
  createTreeItem: (
    fileService: RuntimeFileService,
    parentPath: string,
    kind: TreeItemKind,
    name: string,
  ) => Promise<void>;
  renameTreeItem: (
    fileService: RuntimeFileService,
    node: MarkdownFileTreeNode,
    name: string,
  ) => Promise<void>;
  /**
   * 把文件/文件夹移到另一个目录（拖拽入口）。
   *
   * 失败只把错误交给 `showFileActionError`，不弹遮罩：拖拽本身已有拖拽态反馈。
   */
  moveTreeItem: (
    fileService: RuntimeFileService,
    node: MarkdownFileTreeNode,
    parentPath: string,
  ) => Promise<void>;
  deleteTreeItem: (fileService: RuntimeFileService, node: MarkdownFileTreeNode) => Promise<void>;
}

// 文件树变更可能影响当前打开文档与正在预览的资源；同步逻辑放在 store，
// 调用方不需要硬算 rename/move/delete 的影响面。
export function applyFileTreeMutation(
  fileMutation: FileTreeMutationResult,
  previousPath?: string,
): void {
  applyOpenDocumentMutation(fileMutation, previousPath);
  applyOpenAssetMutation(fileMutation, previousPath);
}

/** 正在预览的图片随改名/移动跟到新路径，被删除时关掉预览面板。 */
function applyOpenAssetMutation(fileMutation: FileTreeMutationResult, previousPath?: string): void {
  const documentUi = useDocumentUiStore.getState();
  const mutation = resolveOpenAssetMutation(documentUi.openedAsset, fileMutation, previousPath);

  if (mutation.kind === "none") {
    return;
  }

  // 删除分支必须关面板：旧路径已不存在，留着就是一张指向空文件的破图。
  if (mutation.kind === "close") {
    documentUi.closeAssetPreview();
    return;
  }

  documentUi.setOpenedAsset(mutation.asset);
}

function applyOpenDocumentMutation(
  fileMutation: FileTreeMutationResult,
  previousPath?: string,
): void {
  const current = runtime.document.getSnapshot();
  const mutation = resolveOpenDocumentMutation(current.filePath, fileMutation, previousPath);

  if (mutation.kind === "move") {
    const coreResult = runtime.document.setDocumentPath({
      filePath: mutation.filePath,
      expectedGeneration: current.documentGeneration,
      expectedStateRevision: current.stateRevision,
      origin: { kind: "command", commandId: "file-tree.rename" },
    });
    assertDocumentMutationApplied(coreResult.status, "rename the open document");
    // 重命名/移动仍是同一份磁盘内容：让期望基线跟随新路径，保存保护不因此失效。
    followDocumentPath(mutation.filePath);
    return;
  }

  if (mutation.kind === "none") {
    return;
  }

  const coreResult = runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "file-tree.delete" },
  );
  assertDocumentMutationApplied(coreResult.status, "replace the deleted open document");
  // 文档已不再关联任何磁盘文件，旧基线必须失效，否则下一次保存会拿别的文件版本比对。
  clearDocumentDiskBaseline();
}

function assertDocumentMutationApplied(status: string, operation: string): void {
  if (status !== "applied" && status !== "noop") {
    throw new Error(`Could not ${operation}: ${status}.`);
  }
}

export const useFileTreeStore = create<FileTreeStore>((set, get) => ({
  folder: null,
  refreshFolderForDocumentPath: async (fileService, documentPath, proof) => {
    const session = getWorkspaceSession();
    if (proof && proof.expectedSession !== session) return;
    const folder = get().folder;
    const nextRootPath =
      folder && isSameOrChildPath(documentPath, folder.rootPath)
        ? folder.rootPath
        : dirname(documentPath);

    const nextFolder = await fileService.refreshFolder(nextRootPath);
    if (
      getWorkspaceSession() !== session ||
      (proof && !isSamePath(nextFolder.rootPath, nextRootPath))
    )
      return;
    let publishedSession = session;
    if (folder && isSamePath(nextFolder.rootPath, folder.rootPath)) set({ folder: nextFolder });
    else {
      const release = windowOperations.tryAcquireNavigationCommit(session);
      if (!release) return;
      try {
        publishedSession = advanceWorkspaceSession();
        publishLinkWorkspaceSession(false);
        set({ folder: nextFolder });
      } finally {
        release();
      }
    }
    proof?.onPublished({
      previousSession: session,
      session: publishedSession,
      rootPath: nextFolder.rootPath,
    });
    useSidebarStore.getState().setSidebarMode("files");
    void watchFolder(nextFolder.rootPath);
  },
  refreshOpenedFolder: async (fileService, documentPath) => {
    const folder = get().folder;
    const targetPath = documentPath ?? folder?.rootPath ?? runtime.document.getSnapshot().filePath;
    if (!targetPath) {
      return;
    }

    if (folder?.rootPath && (!documentPath || isSameOrChildPath(documentPath, folder.rootPath))) {
      const session = getWorkspaceSession();
      const refreshed = await fileService.refreshFolder(folder.rootPath);
      if (getWorkspaceSession() !== session || !isSamePath(folder.rootPath, refreshed.rootPath))
        return;
      set({ folder: refreshed });
      void watchFolder(refreshed.rootPath);
      return;
    }

    await get().refreshFolderForDocumentPath(fileService, targetPath);
  },
  showOpenedFolder: (folder, commitDocument, expectedSession = getWorkspaceSession()) => {
    const release = windowOperations.tryAcquireNavigationCommit(expectedSession);
    if (!release) return false;
    try {
      const previous = get().folder;
      advanceWorkspaceSession();
      publishLinkWorkspaceSession(!!previous && isSamePath(previous.rootPath, folder.rootPath));
      set({ folder });
      commitDocument?.();
    } finally {
      release();
    }
    useSidebarStore.getState().setSidebarMode("files");
    // 必须走唯一入口：直接写 `setIsSidebarVisible` 会绕过 t0 几何快照与运动编排，
    // 从折叠态打开文件夹时侧栏会瞬间跳开，没有 260ms 展开。
    setSidebarVisible(true, "file-tree");
    void watchFolder(folder.rootPath);
    return true;
  },
  clearFolder: (expectedSession = getWorkspaceSession()) => {
    if (!get().folder || expectedSession !== getWorkspaceSession()) return "stale";
    const release = windowOperations.tryAcquireNavigationCommit(expectedSession);
    if (!release) return "busy";
    try {
      advanceWorkspaceSession();
      publishLinkWorkspaceSession(false);
      set({ folder: null });
    } finally {
      release();
    }
    // 工作区根目录已消失：预览里的文件也随之不存在，与删除走同一处理，
    // 不留一个指向空文件的预览面板。
    useDocumentUiStore.getState().closeAssetPreview();
    return "cleared";
  },
  createTreeItem: async (fileService, parentPath, kind, name) => {
    const folder = get().folder;
    const session = getWorkspaceSession();
    if (!folder) {
      return;
    }

    await useFileActionStore
      .getState()
      .runFileAction(kind === "markdown" ? "正在新建文件" : "正在新建文件夹", async () => {
        const result = await fileService.createTreeItem({
          rootPath: folder.rootPath,
          parentPath,
          name,
          kind,
        });
        if (getWorkspaceSession() !== session) return;
        set({ folder: result.folder });
        applyFileTreeMutation(result);
      });
  },
  renameTreeItem: async (fileService, node, name) => {
    const folder = get().folder;
    if (!folder || name === node.name) {
      return;
    }

    // 链接修复的 baseline 必须在 `set({folder})` **之前**取样：
    // 树变化会立即让引用索引前进一轮扫描代次，事后再取样会把本轮算进基线。
    const baselineScanGeneration = captureScanGeneration();

    await useFileActionStore.getState().runFileAction("正在重命名", async () => {
      const release = windowOperations.tryAcquireExclusive();
      if (!release) throw new Error(t("documentEditLock.operationBusy"));
      try {
        const result = await fileService.renameTreeItem({
          rootPath: folder.rootPath,
          path: node.path,
          name,
        });
        set({ folder: result.folder });
        applyFileTreeMutation(result, node.path);
        if (result.affectedPath) {
          documentEditLock.followTreeMove(node.path, result.affectedPath);
          // 文件已经就位：链接影响评估是事后提醒，fire-and-forget，不阻塞重命名。
          scheduleLinkUpdateAfterPathChange({
            baselineScanGeneration,
            mapping: {
              kind: node.kind === "directory" ? "folder" : "file",
              from: node.path,
              to: result.affectedPath,
            },
            workspaceRoot: folder.rootPath,
          });
          // 风格学习的样本与排除列表按相对路径记录，重命名后同步，失败不影响重命名本身。
          // 只在本次会话加载过风格学习数据（即已开启）时同步，从未开启时不写入任何文件。
          if (useStyleLearningStore.getState().profile) {
            void syncStyleLearningRenameForTree(folder.rootPath, node.path, result.affectedPath);
          }
          // 最近文件只是便利记录：失败不回滚已经完成的重命名，也不影响链接计划。
          void recentFilesStore
            .move(node.path, {
              path: result.affectedPath,
              name: result.affectedPath.split("/").pop() || name,
            })
            .catch(() => undefined);
        }
      } finally {
        release();
      }
    });
  },
  moveTreeItem: async (fileService, node, parentPath) => {
    const folder = get().folder;
    if (!folder) {
      return;
    }

    // 同 rename：基线必须在 `set({folder})` 之前取样。
    const baselineScanGeneration = captureScanGeneration();

    try {
      const release = windowOperations.tryAcquireExclusive();
      if (!release) throw new Error(t("documentEditLock.operationBusy"));
      try {
        const result = await fileService.moveTreeItem({
          rootPath: folder.rootPath,
          path: node.path,
          parentPath,
        });
        set({ folder: result.folder });
        // previousPath 必须传：打开文档的路径与保存基线靠它跟随到新位置。
        applyFileTreeMutation(result, node.path);
        if (result.affectedPath) {
          documentEditLock.followTreeMove(node.path, result.affectedPath);
          // 同 rename：一次移动对应一份计划，入队后不等待结果。
          scheduleLinkUpdateAfterPathChange({
            baselineScanGeneration,
            mapping: {
              kind: node.kind === "directory" ? "folder" : "file",
              from: node.path,
              to: result.affectedPath,
            },
            workspaceRoot: folder.rootPath,
          });
          // 风格学习与最近文件都按路径记录，与重命名走同一套同步；失败不影响已经完成的移动。
          if (useStyleLearningStore.getState().profile) {
            void syncStyleLearningRenameForTree(folder.rootPath, node.path, result.affectedPath);
          }
          void recentFilesStore
            .move(node.path, {
              path: result.affectedPath,
              name: result.affectedPath.split("/").pop() || node.name,
            })
            .catch(() => undefined);
        }
      } finally {
        release();
      }
    } catch (error) {
      useFileActionStore.getState().showFileActionError(error);
    }
  },
  deleteTreeItem: async (fileService, node) => {
    const folder = get().folder;
    const session = getWorkspaceSession();
    if (!folder) {
      return;
    }

    const choice = await useConfirmationStore.getState().requestConfirmation({
      title: `删除“${node.name}”？`,
      description:
        node.kind === "directory" ? "该文件夹及其中的内容将被永久删除。" : "该文件将被永久删除。",
      confirmLabel: "删除",
      destructive: true,
    });
    if (choice !== "confirm") {
      return;
    }

    await useFileActionStore.getState().runFileAction("正在删除", async () => {
      if (getWorkspaceSession() !== session) return;
      const release = windowOperations.tryAcquireExclusive();
      if (!release) throw new Error(t("documentEditLock.operationBusy"));
      try {
        const result = await fileService.deleteTreeItem({
          rootPath: folder.rootPath,
          path: node.path,
        });
        set({ folder: result.folder });
        applyFileTreeMutation(result, node.path);
        documentEditLock.removeTreePath(node.path);
      } finally {
        release();
      }
    });
  },
}));
