import { create } from "zustand";
import type {
  FileTreeMutationResult,
  MarkdownFileTreeNode,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import type { TreeItemKind } from "../../types";
import {
  desktopPathStyle,
  workspacePathContains,
  workspacePathIdentity,
  workspacePathParent,
} from "../files/workspace-path";
import {
  resolveOpenAssetMutation,
  resolveOpenDocumentMutation,
} from "../files/file-tree-mutations";
import { runtime } from "../runtime/editor-runtime";
import { recentFilesStore } from "../controller/recent-files-store";
import { useConfirmationStore } from "./confirmation-store";
import { useDocumentUiStore } from "./document-ui-store";
import { useFileActionStore } from "./file-action-store";
import { useSidebarStore } from "./sidebar-store";
import { clearDocumentDiskBaseline, followDocumentPath } from "../controller/document-disk-sync";
import { setSidebarVisible } from "../controller/sidebar-visibility";
import { syncStyleLearningRename } from "../ai/style-learning/style-exclusions";
import { workspaceRelativePath } from "../ai/style-learning/paths";
import { useStyleLearningStore } from "../ai/style-learning/style-learning-store";
import { captureScanGeneration, scheduleLinkUpdateAfterPathChange } from "./link-update-store";
import { folderWatchLifecycle } from "./folder-watch-lifecycle";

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
  /** Changes for explicit opens (including the same root), closes and implicit root switches. */
  workspaceSession: number;
  refreshFolderForDocumentPath: (
    fileService: RuntimeFileService,
    documentPath: string,
    commitNavigation?: CommitWorkspaceNavigation,
  ) => Promise<void>;
  refreshOpenedFolder: (
    fileService: RuntimeFileService,
    stillOwned?: () => boolean,
    onPublished?: () => void,
  ) => Promise<void>;
  showOpenedFolder: (folder: MarkdownFolder) => void;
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

export type WorkspaceNavigationIntent = Readonly<{ workspaceSession: number }>;
export type CommitWorkspaceNavigation = (commit: () => boolean) => boolean;

let activeNavigation: WorkspaceNavigationIntent | null = null;
// Covers only the current synchronous publication; asynchronous preparation remains supersedable.
let synchronousWorkspaceCommit = false;
let workspaceUserNavigationVersion = 0;
let deferredMissing: (() => void) | undefined;
let deferredDocumentRefresh: (() => void) | undefined;
let latestRefresh = 0;
let committedRefresh = 0;

export function getWorkspaceRefreshRevision(): number {
  return committedRefresh;
}

/** Call at the user action, before confirmation or file reads. */
export function beginWorkspaceNavigation(
  kind: "user" | "refresh" = "user",
): WorkspaceNavigationIntent {
  const intent = { workspaceSession: useFileTreeStore.getState().workspaceSession };
  if (synchronousWorkspaceCommit || runtime.document.isMutationBusy?.()) return intent;
  if (kind === "user") workspaceUserNavigationVersion += 1;
  activeNavigation = intent;
  return intent;
}

/** Search tracks user intent independently of same-session background refresh. */
export function getWorkspaceUserNavigationVersion(): number {
  return workspaceUserNavigationVersion;
}

export function isWorkspaceUserNavigationCurrent(session: number, version: number): boolean {
  return (
    useFileTreeStore.getState().workspaceSession === session &&
    workspaceUserNavigationVersion === version
  );
}

/** Call synchronously inside the window guard before committing a search navigation. */
export function canCommitWorkspaceSearch(session: number, version: number): boolean {
  return activeNavigation === null && isWorkspaceUserNavigationCurrent(session, version);
}

export function ownsWorkspaceNavigation(intent: WorkspaceNavigationIntent): boolean {
  return (
    activeNavigation === intent &&
    useFileTreeStore.getState().workspaceSession === intent.workspaceSession
  );
}

export function endWorkspaceNavigation(intent: WorkspaceNavigationIntent): void {
  if (activeNavigation !== intent) return;
  activeNavigation = null;
  const recheck = deferredMissing;
  const refresh = deferredDocumentRefresh;
  deferredMissing = undefined;
  deferredDocumentRefresh = undefined;
  refresh?.();
  recheck?.();
}

/** Keep a single pending missing event while the current user navigation prepares its tree. */
export function deferWorkspaceMissing(expectedSession: number, recheck: () => void): boolean {
  if (activeNavigation?.workspaceSession !== expectedSession) return false;
  deferredMissing = recheck;
  return true;
}

function publishWorkspace(folder: MarkdownFolder | null, reveal = false): boolean {
  const previousCommit = synchronousWorkspaceCommit;
  synchronousWorkspaceCommit = true;
  try {
    const workspaceSession = useFileTreeStore.getState().workspaceSession + 1;
    const current = () => useFileTreeStore.getState().workspaceSession === workspaceSession;
    deferredMissing = undefined;
    deferredDocumentRefresh = undefined;
    useFileTreeStore.setState({ folder, workspaceSession });
    if (!current()) return false;
    folderWatchLifecycle.setWorkspace(folder?.rootPath ?? null, workspaceSession);
    if (!folder) {
      useDocumentUiStore.getState().closeAssetPreview();
    } else {
      useSidebarStore.getState().setSidebarMode("files");
      // Reuse the sidebar motion entry so an explicit folder open expands it normally.
      if (reveal && current()) setSidebarVisible(true, "file-tree");
    }
    return current();
  } finally {
    synchronousWorkspaceCommit = previousCommit;
  }
}

function isExpectedRoot(folder: MarkdownFolder, rootPath: string): boolean {
  const style = desktopPathStyle();
  return (
    folder.tree.kind === "directory" &&
    workspacePathIdentity(folder.rootPath, style) === workspacePathIdentity(rootPath, style) &&
    workspacePathIdentity(folder.tree.path, style) === workspacePathIdentity(folder.rootPath, style)
  );
}

/** Undefined keeps the latest same-root tree; a null prepared folder clears the workspace. */
export async function prepareWorkspaceForDocument(
  fileService: RuntimeFileService,
  documentPath: string,
): Promise<MarkdownFolder | undefined> {
  const { folder } = useFileTreeStore.getState();
  const style = desktopPathStyle();
  if (folder && workspacePathContains(documentPath, folder.rootPath, style)) return;
  const rootPath = workspacePathParent(documentPath, style);
  const prepared = await fileService.refreshFolder(rootPath);
  if (
    !isExpectedRoot(prepared, rootPath) ||
    !workspacePathContains(documentPath, prepared.rootPath, style)
  ) {
    throw new Error("The opened document's workspace directory changed.");
  }
  return prepared;
}

/** The window guard may wrap this synchronous commit. All file and tree reads precede it. */
export function commitWorkspaceNavigation(
  intent: WorkspaceNavigationIntent,
  folder: MarkdownFolder | null | undefined,
  replace: () => boolean,
  reveal = false,
): boolean {
  if (synchronousWorkspaceCommit || !ownsWorkspaceNavigation(intent)) return false;
  synchronousWorkspaceCommit = true;
  try {
    if (!replace() || !ownsWorkspaceNavigation(intent)) return false;
    return folder === undefined || publishWorkspace(folder, reveal);
  } finally {
    synchronousWorkspaceCommit = false;
  }
}

export const useFileTreeStore = create<FileTreeStore>((set, get) => ({
  folder: null,
  workspaceSession: 0,
  refreshFolderForDocumentPath: async (
    fileService,
    documentPath,
    commitNavigation = (commit) => commit(),
  ) => {
    const initial = runtime.document.getSnapshot();
    if (initial.filePath !== documentPath) return;
    const ownsDocument = () => {
      const current = runtime.document.getSnapshot();
      return (
        current.documentGeneration === initial.documentGeneration &&
        current.filePath === documentPath
      );
    };
    // Save and Continue can assign a path before the pending navigation lands or cancels.
    if (activeNavigation) {
      const { workspaceSession } = get();
      deferredDocumentRefresh = () => {
        if (get().workspaceSession === workspaceSession && ownsDocument()) {
          void get()
            .refreshFolderForDocumentPath(fileService, documentPath, commitNavigation)
            .catch((error: unknown) => {
              if (ownsDocument()) useFileActionStore.getState().showFileActionError(error);
            });
        }
      };
      return;
    }
    const currentFolder = get().folder;
    if (
      currentFolder &&
      workspacePathContains(documentPath, currentFolder.rootPath, desktopPathStyle())
    ) {
      if (ownsDocument()) await get().refreshOpenedFolder(fileService);
      return;
    }
    const intent = beginWorkspaceNavigation("refresh");
    try {
      let folder: MarkdownFolder | undefined;
      try {
        folder = await prepareWorkspaceForDocument(fileService, documentPath);
      } catch (error) {
        if (!ownsWorkspaceNavigation(intent) || !ownsDocument()) return;
        const root = get().folder?.rootPath;
        if (!root || !workspacePathContains(documentPath, root, desktopPathStyle())) {
          commitNavigation(() => commitWorkspaceNavigation(intent, null, ownsDocument));
        }
        throw error;
      }
      if (folder === undefined) {
        if (ownsWorkspaceNavigation(intent) && ownsDocument())
          await get().refreshOpenedFolder(fileService);
      } else {
        commitNavigation(() => commitWorkspaceNavigation(intent, folder, ownsDocument));
      }
    } finally {
      endWorkspaceNavigation(intent);
    }
  },
  refreshOpenedFolder: async (fileService, stillOwned = () => true, onPublished) => {
    const { folder, workspaceSession } = get();
    if (!folder || !stillOwned()) return;
    const request = ++latestRefresh;
    const current = () =>
      stillOwned() &&
      get().workspaceSession === workspaceSession &&
      get().folder === folder &&
      request === latestRefresh;
    try {
      const refreshed = await fileService.refreshFolder(folder.rootPath);
      if (!current()) return;
      if (!isExpectedRoot(refreshed, folder.rootPath))
        throw new Error("The refreshed workspace root changed.");
      committedRefresh += 1;
      set({ folder: refreshed });
      if (
        get().folder === refreshed &&
        get().workspaceSession === workspaceSession &&
        request === latestRefresh &&
        stillOwned()
      ) {
        onPublished?.();
        folderWatchLifecycle.retry(refreshed.rootPath, workspaceSession);
      }
    } catch (error) {
      if (current()) throw error;
    }
  },
  showOpenedFolder: (folder) => {
    activeNavigation = null;
    publishWorkspace(folder, true);
  },
  clearFolder: (expectedSession) => {
    if (
      expectedSession !== undefined &&
      (get().workspaceSession !== expectedSession || !get().folder)
    )
      return "stale";
    activeNavigation = null;
    return publishWorkspace(null) ? "cleared" : "stale";
  },
  createTreeItem: async (fileService, parentPath, kind, name) => {
    const { folder, workspaceSession } = get();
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
        if (get().workspaceSession !== workspaceSession) return;
        set({ folder: result.folder });
        applyFileTreeMutation(result);
      });
  },
  renameTreeItem: async (fileService, node, name) => {
    const { folder, workspaceSession } = get();
    if (!folder || name === node.name) {
      return;
    }

    // 链接修复的 baseline 必须在 `set({folder})` **之前**取样：
    // 树变化会立即让引用索引前进一轮扫描代次，事后再取样会把本轮算进基线。
    const baselineScanGeneration = captureScanGeneration();

    await useFileActionStore.getState().runFileAction("正在重命名", async () => {
      const result = await fileService.renameTreeItem({
        rootPath: folder.rootPath,
        path: node.path,
        name,
      });
      if (get().workspaceSession !== workspaceSession) return;
      set({ folder: result.folder });
      applyFileTreeMutation(result, node.path);
      if (result.affectedPath) {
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
        await recentFilesStore
          .move(node.path, {
            path: result.affectedPath,
            name: result.affectedPath.split("/").pop() || name,
          })
          .catch(() => undefined);
      }
    });
  },
  moveTreeItem: async (fileService, node, parentPath) => {
    const { folder, workspaceSession } = get();
    if (!folder) {
      return;
    }

    // 同 rename：基线必须在 `set({folder})` 之前取样。
    const baselineScanGeneration = captureScanGeneration();

    try {
      const result = await fileService.moveTreeItem({
        rootPath: folder.rootPath,
        path: node.path,
        parentPath,
      });
      if (get().workspaceSession !== workspaceSession) return;
      set({ folder: result.folder });
      // previousPath 必须传：打开文档的路径与保存基线靠它跟随到新位置。
      applyFileTreeMutation(result, node.path);
      if (result.affectedPath) {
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
        await recentFilesStore
          .move(node.path, {
            path: result.affectedPath,
            name: result.affectedPath.split("/").pop() || node.name,
          })
          .catch(() => undefined);
      }
    } catch (error) {
      useFileActionStore.getState().showFileActionError(error);
    }
  },
  deleteTreeItem: async (fileService, node) => {
    const { folder, workspaceSession } = get();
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
    if (choice !== "confirm" || get().workspaceSession !== workspaceSession) {
      return;
    }

    await useFileActionStore.getState().runFileAction("正在删除", async () => {
      const result = await fileService.deleteTreeItem({
        rootPath: folder.rootPath,
        path: node.path,
      });
      if (get().workspaceSession !== workspaceSession) return;
      set({ folder: result.folder });
      applyFileTreeMutation(result, node.path);
    });
  },
}));
