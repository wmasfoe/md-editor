import { create } from "zustand";
import type {
  FileTreeMutationResult,
  MarkdownFileTreeNode,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import type { TreeItemKind } from "../../types";
import { dirname, isSameOrChildPath } from "@md-editor/file-system";
import { formatActionError } from "@md-editor/app-ui";
import { t } from "@md-editor/i18n";
import {
  findFileTreeNode,
  resolveOpenAssetMutation,
  resolveOpenDocumentMutation,
} from "../files/file-tree-mutations";
import { formatFileTreeRenameError } from "../files/file-tree-rename-errors";
import { fileTreeRenameTargetName, isFileTreeChildName } from "../files/file-tree-item-names";
import type {
  FileTreeActionResult,
  FileTreeWorkspace,
  RenameResultItemRequest,
} from "../files/file-tree-action-results";
import { runtime } from "../runtime/editor-runtime";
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
import { captureScanGeneration, scheduleLinkUpdateAfterPathChange } from "./link-update-store";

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
  ) => Promise<void>;
  refreshOpenedFolder: (fileService: RuntimeFileService, documentPath?: string) => Promise<void>;
  showOpenedFolder: (folder: MarkdownFolder) => void;
  /** 清空当前工作区（监听根目录已消失时调用）。 */
  clearFolder: () => void;
  createTreeItem: (
    fileService: RuntimeFileService,
    parentPath: string,
    kind: TreeItemKind,
    name: string,
    workspace?: FileTreeWorkspace,
  ) => Promise<FileTreeActionResult>;
  renameTreeItem: (
    fileService: RuntimeFileService,
    node: MarkdownFileTreeNode,
    name: string,
    workspace?: FileTreeWorkspace,
    failureFeedback?: "toast" | "caller",
  ) => Promise<FileTreeActionResult>;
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
  deleteTreeItem: (
    fileService: RuntimeFileService,
    node: MarkdownFileTreeNode,
    workspace?: FileTreeWorkspace,
  ) => Promise<FileTreeActionResult<string | null>>;
}

export function getFileTreeWorkspace(
  state: Pick<FileTreeStore, "folder"> & {
    readonly workspaceSession?: number;
  } = useFileTreeStore.getState(),
): FileTreeWorkspace {
  // A2 supplies the authoritative counter. A3 can run independently with root identity
  // until the stores are integrated, without introducing another counter.
  return {
    rootPath: state.folder?.rootPath ?? null,
    workspaceSession: state.workspaceSession ?? 0,
  };
}

export function isCurrentFileTreeWorkspace(workspace: FileTreeWorkspace): boolean {
  const current = getFileTreeWorkspace();
  return (
    current.workspaceSession === workspace.workspaceSession &&
    current.rootPath === workspace.rootPath
  );
}

export function getCurrentFileTreeMember(
  workspace: FileTreeWorkspace,
  path: string,
): MarkdownFileTreeNode | null {
  const { folder } = useFileTreeStore.getState();
  return folder && isCurrentFileTreeWorkspace(workspace)
    ? findFileTreeNode(folder.tree, path)
    : null;
}

/** The host binds fileService once and injects the resulting RenameResultItem into the view. */
export function renameResultItem(
  fileService: RuntimeFileService,
  { workspaceSession, sourcePath, newName }: RenameResultItemRequest,
): Promise<FileTreeActionResult> {
  const workspace = getFileTreeWorkspace();
  const member =
    workspace.workspaceSession === workspaceSession
      ? getCurrentFileTreeMember(workspace, sourcePath)
      : null;
  if (!member) return Promise.resolve({ kind: "stale", workspaceSession });
  return useFileTreeStore
    .getState()
    .renameTreeItem(fileService, member, newName, workspace, "caller");
}

let treeWritePending = false;

async function runTreeWrite<Path extends string | null>({
  workspace,
  label,
  describeFailure,
  failureFeedback = "toast",
  perform,
  memberIsCurrent,
  affectedPath,
  previousPath,
  afterApply,
}: {
  workspace: FileTreeWorkspace;
  label: string;
  describeFailure: (detail: string) => string;
  failureFeedback?: "toast" | "caller";
  perform: () => Promise<FileTreeMutationResult>;
  memberIsCurrent: () => boolean;
  affectedPath: (result: FileTreeMutationResult) => Path;
  previousPath?: string;
  afterApply?: (path: Path) => void;
}): Promise<FileTreeActionResult<Path>> {
  const { workspaceSession } = workspace;
  const actions = useFileActionStore.getState();
  if (treeWritePending || actions.pendingAction) return { kind: "busy", workspaceSession };
  if (!isCurrentFileTreeWorkspace(workspace)) return { kind: "stale", workspaceSession };

  let receipt: FileTreeActionResult<Path> = { kind: "stale", workspaceSession };
  treeWritePending = true;
  try {
    await actions.runFileAction(label, async () => {
      if (!memberIsCurrent()) return;
      let result: FileTreeMutationResult;
      try {
        result = await perform();
        if (!isCurrentFileTreeWorkspace(workspace)) return;
        receipt = { kind: "applied", workspaceSession, affectedPath: affectedPath(result) };
      } catch (error) {
        if (!isCurrentFileTreeWorkspace(workspace)) return;
        const message = describeFailure(formatActionError(error, t("common.error")));
        receipt = { kind: "failed", workspaceSession, message };
        if (failureFeedback === "toast") throw new Error(message, { cause: error });
        return;
      }

      useFileTreeStore.setState({ folder: result.folder });
      if (!isCurrentFileTreeWorkspace(workspace)) return;
      applyFileTreeMutation(result, previousPath);
      afterApply?.(receipt.affectedPath);
    });
    return receipt;
  } finally {
    treeWritePending = false;
  }
}

function requireAffectedPath(result: FileTreeMutationResult): string {
  if (!result.affectedPath) throw new Error(t("common.error"));
  return result.affectedPath;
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
  refreshFolderForDocumentPath: async (fileService, documentPath) => {
    const folder = get().folder;
    const nextRootPath =
      folder && isSameOrChildPath(documentPath, folder.rootPath)
        ? folder.rootPath
        : dirname(documentPath);

    const nextFolder = await fileService.refreshFolder(nextRootPath);
    set({ folder: nextFolder });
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
      const refreshed = await fileService.refreshFolder(folder.rootPath);
      set({ folder: refreshed });
      void watchFolder(refreshed.rootPath);
      return;
    }

    await get().refreshFolderForDocumentPath(fileService, targetPath);
  },
  showOpenedFolder: (folder) => {
    set({ folder });
    useSidebarStore.getState().setSidebarMode("files");
    // 必须走唯一入口：直接写 `setIsSidebarVisible` 会绕过 t0 几何快照与运动编排，
    // 从折叠态打开文件夹时侧栏会瞬间跳开，没有 260ms 展开。
    setSidebarVisible(true, "file-tree");
    void watchFolder(folder.rootPath);
  },
  clearFolder: () => {
    set({ folder: null });
    // 工作区根目录已消失：预览里的文件也随之不存在，与删除走同一处理，
    // 不留一个指向空文件的预览面板。
    useDocumentUiStore.getState().closeAssetPreview();
  },
  createTreeItem: async (
    fileService,
    parentPath,
    kind,
    name,
    workspace = getFileTreeWorkspace(),
  ) => {
    const { rootPath, workspaceSession } = workspace;
    const hasParent = () => getCurrentFileTreeMember(workspace, parentPath)?.kind === "directory";
    if (!rootPath || !hasParent()) return { kind: "stale", workspaceSession };
    const trimmed = name.trim();
    if (!trimmed) return { kind: "unchanged", workspaceSession };

    return runTreeWrite({
      workspace,
      label: kind === "markdown" ? "正在新建文件" : "正在新建文件夹",
      describeFailure: (error) => t("fileTree.errors.createFailed", { error }),
      memberIsCurrent: hasParent,
      perform: () => fileService.createTreeItem({ rootPath, parentPath, name: trimmed, kind }),
      affectedPath: requireAffectedPath,
    });
  },
  renameTreeItem: async (
    fileService,
    node,
    name,
    workspace = getFileTreeWorkspace(),
    failureFeedback,
  ) => {
    const { rootPath, workspaceSession } = workspace;
    const member = getCurrentFileTreeMember(workspace, node.path);
    const hasMember = () => getCurrentFileTreeMember(workspace, node.path)?.kind === node.kind;
    if (!rootPath || !member || member.kind !== node.kind || member.path === rootPath) {
      return { kind: "stale", workspaceSession };
    }
    const trimmed = name.trim();
    if (
      !trimmed ||
      (isFileTreeChildName(trimmed) && fileTreeRenameTargetName(member, trimmed) === member.name)
    ) {
      return { kind: "unchanged", workspaceSession };
    }

    // Capture the link-index generation before the successful tree update starts a rescan.
    const baselineScanGeneration = captureScanGeneration();
    return runTreeWrite({
      workspace,
      label: "正在重命名",
      describeFailure: (detail) => formatFileTreeRenameError(detail, member, trimmed),
      failureFeedback,
      memberIsCurrent: hasMember,
      perform: () => fileService.renameTreeItem({ rootPath, path: member.path, name: trimmed }),
      affectedPath: requireAffectedPath,
      previousPath: member.path,
      afterApply: (affectedPath) => {
        if (affectedPath === member.path) return;
        scheduleLinkUpdateAfterPathChange({
          baselineScanGeneration,
          mapping: {
            kind: member.kind === "directory" ? "folder" : "file",
            from: member.path,
            to: affectedPath,
          },
          workspaceRoot: rootPath,
        });
        if (useStyleLearningStore.getState().profile) {
          void syncStyleLearningRenameForTree(rootPath, member.path, affectedPath);
        }
        // Convenience history has no bearing on the completed disk operation.
        void Promise.resolve()
          .then(() => {
            if (!isCurrentFileTreeWorkspace(workspace)) return;
            return recentFilesStore.move(member.path, {
              path: affectedPath,
              name: affectedPath.split("/").pop() || trimmed,
            });
          })
          .catch(() => undefined);
      },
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
      const result = await fileService.moveTreeItem({
        rootPath: folder.rootPath,
        path: node.path,
        parentPath,
      });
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
  deleteTreeItem: async (fileService, node, workspace = getFileTreeWorkspace()) => {
    const { rootPath, workspaceSession } = workspace;
    const member = getCurrentFileTreeMember(workspace, node.path);
    const hasMember = () => getCurrentFileTreeMember(workspace, node.path)?.kind === node.kind;
    if (!rootPath || !member || member.kind !== node.kind || member.path === rootPath) {
      return { kind: "stale", workspaceSession };
    }
    const confirmation = useConfirmationStore.getState();
    if (confirmation.hasPendingConfirmation() || treeWritePending) {
      return { kind: "busy", workspaceSession };
    }
    const choice = await confirmation.requestConfirmation({
      title: `删除“${member.name}”？`,
      description:
        member.kind === "directory" ? "该文件夹及其中的内容将被永久删除。" : "该文件将被永久删除。",
      confirmLabel: "删除",
      destructive: true,
    });
    if (!hasMember()) return { kind: "stale", workspaceSession };
    if (choice !== "confirm") return { kind: "cancelled", workspaceSession };

    return runTreeWrite({
      workspace,
      label: "正在删除",
      describeFailure: (error) => t("fileTree.errors.deleteFailed", { error }),
      memberIsCurrent: hasMember,
      perform: () => fileService.deleteTreeItem({ rootPath, path: member.path }),
      previousPath: member.path,
      affectedPath: (result) => result.affectedPath,
    });
  },
}));
