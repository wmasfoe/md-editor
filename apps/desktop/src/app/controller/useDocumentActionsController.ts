/**
 * @file useDocumentActionsController.ts
 * @module apps/desktop/app/controller/useDocumentActionsController
 * @description
 * 桌面端文档生命周期动作控制器（Document Actions Controller）。
 *
 * 聚合并向 UI 层提供文档操作的高阶业务逻辑：
 * 1. 新建、打开、另存为、持久化原子保存（含落盘校验与保序）；
 * 2. 未保存内容防丢保护机制（Discard Protection Dialog）；
 * 3. WYSIWYG、分栏、纯源码等视图模式的安全平滑切换；
 * 4. 最近打开文件（Recent Files）记录维护与工作区侧边栏联动刷新。
 */

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  executeDocumentSave,
  resolveReplaceIntent,
  switchEditorModeSafely,
  type DocumentSaveExecution,
  type DocumentSnapshot,
  type EditorMode,
} from "@md-editor/core";
import type {
  ConfirmationChoice,
  ConfirmationState,
  EditorUiActionsContextValue,
  RunFileAction,
} from "@md-editor/app-ui";
import type {
  MarkdownDocumentFile,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import type { OpenedAsset } from "../../types";
import { iterateMarkdownPaths } from "../files/file-tree-mutations";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import {
  applicationWorkspaceOperations,
  getWorkspaceSession,
  windowOperations,
  type WorkspaceFolderPublication,
  type WorkspaceFolderRefreshProof,
} from "../runtime/workspace-operations";
import { registerDesktopSaveRequest } from "../../desktop/ordered-save-context";
import {
  beginRoutedEditorOpen,
  openInEditorWindow,
  pickEditorOpenPath,
  reserveInitialWorkspaceDocument,
  type EditorOpenKind,
  type EditorOpenOutcome,
} from "../../desktop/editor-window-routing";
import { recentFilesStore } from "./recent-files-store";
import { shouldRefreshFolderAfterSave } from "./save-folder-refresh";
import { resolveDiscardDecision } from "./discard-decision";
import {
  createDesktopSavePort,
  desktopSaveDestination,
  getSaveFeedback,
  resolveSettledBaseline,
  type CommittedSaveRecord,
} from "./document-save";
import {
  adoptCommittedSave,
  adoptOpenedDocument,
  beginDocumentSave,
  clearDocumentDiskBaseline,
  endDocumentSave,
  expectedVersionFor,
  openRejectedSaveReview,
  reconcileExternalDiskChange,
  type DocumentDiskSyncResult,
} from "./document-disk-sync";
import { desktopDiskSyncPorts } from "./desktop-disk-sync-ports";
import { recordDocumentHistory } from "./session-controller";
import {
  checkpointDraft,
  confirmDraftRevision,
  draftInstance,
  ensureDraftProtection,
  releaseDraftProtection,
  verifyDraftReceipt,
} from "./document-recovery";
import { settleDocumentInput, settleDocumentInputNow } from "./settle-document-input";
import { useDocumentUiStore } from "../stores/document-ui-store";
import {
  beginWorkspaceNavigation,
  commitWorkspaceNavigation,
  endWorkspaceNavigation,
  ownsWorkspaceNavigation,
  prepareWorkspaceForDocument,
  useFileTreeStore,
  type CommitWorkspaceNavigation,
  type WorkspaceNavigationIntent,
} from "../stores/file-tree-store";
import { checkDocumentLinksAndLint } from "./export-controller";
import { desktopPathStyle, workspacePathContains } from "../files/workspace-path";
import {
  isImageFirstSaveCurrent,
  ownImageFirstSavePath,
  type ImageFirstSaveRequest,
  type ImageFirstSaveResult,
  type SaveForImageInsertion,
} from "./image-first-save";

/**
 * 文档动作控制器入参配置。
 */
interface UseDocumentActionsControllerOptions {
  /** 文件系统运行时服务 */
  readonly fileService: RuntimeFileService;
  /** 获取当前活跃渲染器（如 CodeMirror）端口句柄 */
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly enableMarkdownLint?: boolean;
  /** 文档保存后触发工作区目录树定向刷新 */
  readonly refreshFolderForDocumentPath: (
    documentPath: string,
    proof?: WorkspaceFolderRefreshProof,
  ) => Promise<void>;
  readonly onOpenedSource?: (sourcePath: string, canonicalPath: string, generation: number) => void;
  /** 弹出未保存防丢二次确认弹窗 */
  readonly requestConfirmation: (confirmation: ConfirmationState) => Promise<ConfirmationChoice>;
  /** 包装长耗时文件操作（显示顶部加载状态等） */
  readonly runFileAction: RunFileAction;
  /** 更新当前是否有活跃文档状态 */
  readonly setHasActiveDocument: Dispatch<SetStateAction<boolean>>;
  /** 设置当前打开的非 Markdown 资产（如图片预览） */
  readonly setOpenedAsset: Dispatch<SetStateAction<OpenedAsset | null>>;
  /** Optional synchronous window-operation guard around the final navigation commit. */
  readonly commitNavigation?: CommitWorkspaceNavigation | undefined;
  /** 弹出轻提示 Toast */
  readonly showToast: (message: string | null) => void;
}

type WorkspaceOpen = {
  readonly document: MarkdownDocumentFile | null;
  readonly folder?: MarkdownFolder;
  readonly sourcePath?: string;
};

const defaultCommitNavigation: CommitWorkspaceNavigation = (commit) =>
  applicationWorkspaceOperations.commitNavigation(commit);
let nextDesktopOperationSequence = 1;

/**
 * 构造桌面端操作追踪序列号。
 */
function createDesktopOperationId(kind: "external-edit" | "mode"): string {
  const sequence = nextDesktopOperationSequence;
  nextDesktopOperationSequence += 1;
  return `desktop:${kind}:${sequence}`;
}

/**
 * 桌面端核心文档操作 Hook。
 */
export function useDocumentActionsController({
  fileService,
  getRendererPorts,
  enableMarkdownLint = true,
  refreshFolderForDocumentPath,
  onOpenedSource,
  requestConfirmation,
  runFileAction,
  setHasActiveDocument,
  setOpenedAsset,
  commitNavigation = defaultCommitNavigation,
  showToast,
}: UseDocumentActionsControllerOptions) {
  /**
   * 记录最近打开的文件路径。
   */
  const rememberRecentPath = useCallback(
    (filePath: string) => {
      const fileName = filePath.split("/").pop() || "Untitled";
      void recentFilesStore.add({ path: filePath, name: fileName }).catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : t("toasts.recentFilesFailed"));
      });
    },
    [showToast],
  );

  /**
   * 记录最近打开的 MarkdownDocument 对象。
   */
  const rememberRecentDocument = useCallback(
    (document: MarkdownDocumentFile) => rememberRecentPath(document.filePath),
    [rememberRecentPath],
  );

  /**
   * 以编程式事务方式将外部 Markdown 文本推送到编辑器中，并保持选区夹紧。
   */
  const applyProgrammaticMarkdown = useCallback(
    async (markdown: string) => {
      const access = getRendererPorts();
      if (access.status !== "available") {
        showToast(t("toasts.editorNotReady"));
        return;
      }

      const current = runtime.document.getSnapshot();
      const submission = access.ports.applyExternalEdit({
        operationId: createDesktopOperationId("external-edit"),
        markdown,
        expectedGeneration: current.documentGeneration,
        expectedContentRevision: current.contentRevision,
        selection: "preserve-offset-clamped",
      });

      const queued = submission.status === "queued-composition";
      const result = queued ? await submission.settled : submission;
      if (
        queued &&
        runtime.document.getSnapshot().documentGeneration !== current.documentGeneration
      )
        return;
      if (result.status === "applied" || result.status === "noop") {
        setHasActiveDocument(true);
        setOpenedAsset(null);
        showToast(null);
        return;
      }

      if (!queued) showToast(t("toasts.editorApplyFailed", { status: result.status }));
    },
    [getRendererPorts, setHasActiveDocument, setOpenedAsset, showToast],
  );

  const isSwitchingModeRef = useRef(false);

  /**
   * 安全切换编辑模式（如 WYSIWYG <-> 源码），先刷出未完成的按键输入并防止重入。
   */
  const switchMode = useCallback(
    async (mode: EditorMode) => {
      if (isSwitchingModeRef.current) {
        return;
      }
      const access = getRendererPorts();
      if (access.status !== "available") {
        showToast(t("toasts.switchModeFailed"));
        return;
      }

      isSwitchingModeRef.current = true;
      try {
        if (!(await settleDocumentInput(runtime.document, getRendererPorts))) {
          showToast(t("draftRecovery.inputPending"));
          return;
        }

        const result = switchEditorModeSafely(runtime.document, mode, {
          operationId: createDesktopOperationId("mode"),
          renderer: access.ports.mode,
          origin: { kind: "command", commandId: "view.toggleSource" },
        });
        showToast(result.ok ? null : result.message);
      } finally {
        isSwitchingModeRef.current = false;
      }
    },
    [getRendererPorts, showToast],
  );

  /**
   * 全量替换当前文档模型（打开新文档时调用）。
   */
  const replaceDocument = useCallback(
    (document: MarkdownDocumentFile | null, sourcePath?: string) => {
      if (!document || windowOperations.isSaving()) {
        if (document) showToast(t("documentEditLock.operationBusy"));
        return undefined;
      }

      const before = runtime.document.getSnapshot();
      if (
        !settleDocumentInputNow(runtime.document, getRendererPorts) ||
        runtime.document.getSnapshot() !== before
      )
        return undefined;
      const currentFilePath = before.filePath;
      const replaced = runtime.document.replaceDocument(
        {
          markdown: document.markdown,
          savedMarkdown: document.markdown,
          filePath: document.filePath,
          // S7（architect 终审驱动项 ①）：**文档身份由宿主显式声明**，渲染层不再推断。
          // 规则收敛在 core 的 `resolveReplaceIntent`（desktop/web/utools 三宿主共用，
          // 避免各写一份而漂移 —— web/utools 曾因缺声明而在重开同一文件时把视口弹回顶部）。
          replaceIntent: resolveReplaceIntent(currentFilePath, document.filePath),
        },
        { kind: "command", commandId: "file.open" },
      );
      // 打开即观测：原生读到的文本与内容版本一起成为「期望基线」。
      // 只在替换真正落地时登记，否则基线会指向一份根本没被装载的内容。
      if (replaced.status !== "applied" && replaced.status !== "noop") return replaced;
      const opened = runtime.document.getSnapshot();
      if (opened.filePath !== document.filePath) return undefined;
      adoptOpenedDocument({
        filePath: document.filePath,
        markdown: document.markdown,
        ...(document.version === undefined ? {} : { version: document.version }),
      });
      if (sourcePath) onOpenedSource?.(sourcePath, document.filePath, opened.documentGeneration);
      showToast(null);
      setOpenedAsset(null);
      setHasActiveDocument(true);
      queueMicrotask(() => rememberRecentDocument(document));
      return replaced;
    },
    [
      getRendererPorts,
      onOpenedSource,
      rememberRecentDocument,
      setHasActiveDocument,
      setOpenedAsset,
      showToast,
    ],
  );

  /**
   * 重置并初始化一个空白未命名的 Markdown 文档。
   */
  const startBlankDocument = useCallback(() => {
    const result = runtime.document.replaceDocument(
      { markdown: "", savedMarkdown: "", filePath: null },
      { kind: "command", commandId: "file.new" },
    );
    if (result.status !== "applied" && result.status !== "noop") return false;
    clearDocumentDiskBaseline();
    showToast(null);
    setOpenedAsset(null);
    setHasActiveDocument(true);

    return true;
  }, [setHasActiveDocument, setOpenedAsset, showToast]);

  /**
   * 已落盘提交的版本令牌（按检查点 ID 索引）。
   *
   * 结算可能把权威版本判给**另一份**更早的检查点（`promoted`），那时调用方手里只有本次
   * 检查点的结果。把每次真实落盘的版本记录下来，才能在提升后仍把基线推进到正确的版本。
   */
  const committedSavesRef = useRef(new Map<string, CommittedSaveRecord>());

  /**
   * 保存结算后推进磁盘基线。
   *
   * 权威版本的判定与记录清理都在 `resolveSettledBaseline`（见那里的三条不变量）：
   * 这里只把结论落到基线模块上。
   */
  const adoptSettlementBaseline = useCallback((execution: DocumentSaveExecution) => {
    const disposition = resolveSettledBaseline(committedSavesRef.current, execution);
    if (disposition.kind === "adopt") {
      adoptCommittedSave(disposition.record);
      return;
    }
    if (disposition.kind === "unobservable") {
      clearDocumentDiskBaseline();
    }
  }, []);

  /**
   * 把外部变更裁决的结果告知用户（冲突由差异审阅窗口承接，不再重复提示）。
   */
  const notifyDiskSyncResult = useCallback(
    (result: DocumentDiskSyncResult) => {
      if (result.kind === "merged") {
        showToast(t("toasts.externalChangeMerged"));
        return;
      }
      if (result.kind === "refreshed") {
        showToast(t("toasts.externalChangeRefreshed"));
      }
    },
    [showToast],
  );

  // 手动与保存后检查共用请求次序。卸载后即使原端口仍可访问，也不能再提示或回写。
  const linkCheckSequence = useRef(0);
  useEffect(
    () => () => {
      linkCheckSequence.current++;
    },
    [],
  );
  const checkLinks = useCallback(
    (silent = false) => {
      const sequence = ++linkCheckSequence.current;
      return checkDocumentLinksAndLint({
        document: runtime.document,
        getRendererPorts,
        enableMarkdownLint,
        isActive: () => sequence === linkCheckSequence.current,
        showToast: silent ? undefined : showToast,
      });
    },
    [enableMarkdownLint, getRendererPorts, showToast],
  );

  const persistDraftReceipt = useCallback(
    async (current: DocumentSnapshot) => {
      try {
        const access = getRendererPorts();
        const offset =
          access.status === "available"
            ? (access.ports.getSelectionSnapshot?.().head ?? null)
            : null;
        const receipt = await checkpointDraft(
          current,
          offset,
          useDocumentUiStore.getState().hasActiveDocument,
          true,
        );
        if (runtime.document.getSnapshot() === current && (await ensureDraftProtection(current))) {
          return { receipt };
        }
      } catch (error) {
        console.warn("Could not persist the current draft", error);
      }
      return null;
    },
    [getRendererPorts],
  );
  const persistDraft = useCallback(
    async (current: DocumentSnapshot) => Boolean(await persistDraftReceipt(current)),
    [persistDraftReceipt],
  );

  /**
   * 执行当前文档的保存或另存为流水线。
   *
   * @param forceDialog 是否强制弹出“另存为”对话框（默认为 false）
   * @returns 是否成功完成保存且文档处于干净状态（clean/verified）
   */
  const runSave = useCallback(
    async (
      forceDialog: boolean,
      imageSave?: {
        readonly request: ImageFirstSaveRequest;
        result: ImageFirstSaveResult;
      },
      forExit = false,
    ): Promise<boolean> => {
      let savedCurrentDocument = false;
      let refreshPath: string | null = null;
      const imageRequest = imageSave?.request;
      const refresh: {
        image?: {
          readonly checkpointId: string;
          readonly sequence: number;
          readonly path: string;
          readonly editSignal: AbortSignal;
          readonly stillOwned: () => boolean;
        };
        publication?: WorkspaceFolderPublication;
      } = {};
      let savedRevision: { generation: number; revision: number; path: string | null } | null =
        null;
      await runFileAction(
        forceDialog ? "正在另存为" : "正在保存",
        async () => {
          const initial = runtime.document.getSnapshot();
          const generation = initial.documentGeneration;
          const initialRenderer = imageRequest ? getRendererPorts() : null;
          const stillOwnsImageRequest = (snapshot: DocumentSnapshot) =>
            !imageRequest ||
            (snapshot.filePath === null &&
              snapshot.documentGeneration === imageRequest.documentGeneration &&
              snapshot.contentRevision === imageRequest.contentRevision &&
              snapshot.stateRevision === imageRequest.stateRevision &&
              initialRenderer?.status === "available" &&
              initialRenderer.ports.clientId === imageRequest.clientId &&
              documentEditLock.getVersion() === imageRequest.lockVersion &&
              imageRequest.editSignal !== undefined &&
              !imageRequest.editSignal.aborted &&
              runtime.document.getEditSignal?.() === imageRequest.editSignal &&
              getWorkspaceSession() === imageRequest.workspaceSession);
          if (imageSave && !stillOwnsImageRequest(initial)) {
            imageSave.result = { status: "stale" };
            return;
          }
          const admission = windowOperations.tryAcquireSave(generation, forExit);
          if (!admission) {
            showToast(t("documentEditLock.operationBusy"));
            return;
          }
          beginDocumentSave();
          let execution: DocumentSaveExecution;
          let externalChangeDropped = false;
          try {
            const input = getRendererPorts();
            const inputSettled =
              input.status === "available" && input.ports.isComposing()
                ? await settleDocumentInput(runtime.document, getRendererPorts)
                : settleDocumentInputNow(runtime.document, getRendererPorts);
            if (!inputSettled) {
              showToast(t("draftRecovery.inputPending"));
              return;
            }
            const access = getRendererPorts();
            const current = runtime.document.getSnapshot();
            if (
              imageSave &&
              (!stillOwnsImageRequest(current) ||
                access.status !== "available" ||
                initialRenderer?.status !== "available" ||
                access.ports !== initialRenderer.ports)
            ) {
              imageSave.result = { status: "stale" };
              return;
            }
            if (current.documentGeneration !== generation) return;
            const instance = draftInstance(current);
            const sourcePath = current.filePath;
            const destination = desktopSaveDestination(sourcePath, forceDialog, expectedVersionFor);
            const protectedPaths = Object.freeze(documentEditLock.protectedSavePaths(sourcePath));
            const save = createDesktopSavePort(fileService, {
              onCommitted: (record) => {
                committedSavesRef.current.set(record.checkpointId, record);
                void recordDocumentHistory(record.filePath, record.markdown, "manual-save");
              },
            });
            execution = await executeDocumentSave(
              runtime.document,
              async (checkpoint) => {
                // Capture and enqueue in the same turn. Native admission awaits draft protection
                // in the FIFO slot, after the editor is already free to accept newer changes.
                const persisted = persistDraft(current);
                const isCurrent = () => {
                  const latest = runtime.document.getSnapshot();
                  return latest.documentGeneration === generation && latest.filePath === sourcePath;
                };
                const unregister = registerDesktopSaveRequest(checkpoint.id, {
                  batchId: admission.batchId,
                  documentGeneration: generation,
                  sourcePath,
                  protectedPaths,
                  isCurrent,
                  prepare: async () =>
                    (await persisted) ||
                    (isCurrent() && (await ensureDraftProtection(runtime.document.getSnapshot()))),
                });
                try {
                  return await save(checkpoint);
                } finally {
                  unregister();
                }
              },
              destination,
            );
            adoptSettlementBaseline(execution);
            if (execution.outcome.status === "succeeded") {
              const latest = runtime.document.getSnapshot();
              // Store any edits made during Save As with the new path and baseline before cleanup.
              const newerIsSafe = latest === current || (await persistDraft(latest));
              if (newerIsSafe) {
                try {
                  await confirmDraftRevision(instance, current.stateRevision);
                } catch (error) {
                  console.warn("Could not retire a confirmed draft revision", error);
                  showToast(t("draftRecovery.checkpointFailed"));
                }
              }
              const settled = runtime.document.getSnapshot();
              if (
                settled.documentGeneration === generation &&
                !settled.isDirty &&
                settled.persistenceStatus.kind === "verified" &&
                !(await releaseDraftProtection(settled))
              )
                showToast(t("draftRecovery.checkpointFailed"));
              if (!newerIsSafe) showToast(t("draftRecovery.checkpointFailed"));
            } else if (execution.outcome.status === "indeterminate") {
              const latest = runtime.document.getSnapshot();
              if (latest.documentGeneration === generation && !(await persistDraft(latest))) {
                showToast(t("draftRecovery.checkpointFailed"));
              }
            }
          } finally {
            // 保存期间到达的外部变更事件会因为 `save-in-flight` 让路：结算后必须重判一次，
            // 否则编辑器会一直停在改动前的内容上，直到下一次外部写入。
            try {
              externalChangeDropped = endDocumentSave();
            } finally {
              admission.release();
              if (!windowOperations.isSaving()) committedSavesRef.current.clear();
            }
          }
          const { checkpoint, outcome, previousPath, settlement } = execution;
          const feedback = getSaveFeedback(outcome, settlement);
          if (feedback) {
            showToast(feedback);
          }

          if (outcome.status === "conflict") {
            // 落盘前发现磁盘已被外部改动：不用旧草稿覆盖它，改为走同一套三向裁决。
            const renderer = getRendererPorts();
            if (renderer.status === "available") {
              renderer.ports.flushPendingEdits?.();
            }
            const sync = await reconcileExternalDiskChange(desktopDiskSyncPorts);
            notifyDiskSyncResult(sync);
            // 写入已经被拒绝：裁决如果又让路（读不到磁盘 / 保存抢先 / 文档忙碌），
            // 也必须落在一条可操作的审阅上 —— 按了 Cmd+S 却什么都没发生是不可接受的。
            openRejectedSaveReview(desktopDiskSyncPorts, sync, outcome.filePath);
          } else if (externalChangeDropped) {
            // 保存期间被丢弃的外部变更：基线已推进，现在按最新磁盘状态再判一次。
            notifyDiskSyncResult(await reconcileExternalDiskChange(desktopDiskSyncPorts));
          }

          const latest = runtime.document.getSnapshot();
          savedCurrentDocument =
            outcome.status === "succeeded" &&
            settlement.status === "applied" &&
            settlement.authoritativeCheckpointId === checkpoint.id &&
            latest.documentGeneration === checkpoint.documentGeneration &&
            latest.markdown === checkpoint.markdownLf &&
            latest.persistenceStatus.kind === "verified" &&
            !latest.isDirty;

          if (savedCurrentDocument) {
            savedRevision = {
              generation: latest.documentGeneration,
              revision: latest.contentRevision,
              path: latest.filePath,
            };
          }

          const authoritativePath = latest.filePath;
          if (
            authoritativePath &&
            (settlement.status === "applied" || settlement.status === "promoted")
          ) {
            rememberRecentPath(authoritativePath);
            void checkLinks(true);
            if (
              shouldRefreshFolderAfterSave({
                previousPath,
                savedPath: authoritativePath,
              })
            ) {
              if (!imageRequest) {
                refreshPath = authoritativePath;
              } else {
                const path = ownImageFirstSavePath(imageRequest, execution, latest);
                const editSignal = runtime.document.getEditSignal?.();
                if (path && editSignal && initialRenderer?.status === "available") {
                  const stillOwned = () => {
                    const renderer = getRendererPorts();
                    return (
                      renderer.status === "available" &&
                      renderer.ports === initialRenderer.ports &&
                      documentEditLock.getVersion() === imageRequest.lockVersion &&
                      !editSignal.aborted &&
                      runtime.document.getEditSignal?.() === editSignal &&
                      isImageFirstSaveCurrent(
                        imageRequest,
                        runtime.document.getSnapshot(),
                        checkpoint.id,
                        checkpoint.sequence,
                        path,
                      )
                    );
                  };
                  if (getWorkspaceSession() === imageRequest.workspaceSession && stillOwned()) {
                    refreshPath = path;
                    refresh.image = {
                      checkpointId: checkpoint.id,
                      sequence: checkpoint.sequence,
                      path,
                      editSignal,
                      stillOwned,
                    };
                  }
                }
              }
            }
          }
          if (imageSave && imageSave.result.status !== "saved" && outcome.status === "succeeded") {
            imageSave.result = { status: "stale" };
          }
        },
        { feedback: "quiet" },
      );
      // The write action has settled before root publication attempts to acquire the window guard.
      const imageRefresh = refresh.image;
      if (refreshPath) {
        try {
          if (imageRequest && imageRefresh) {
            await refreshFolderForDocumentPath(refreshPath, {
              expectedSession: imageRequest.workspaceSession,
              stillOwned: imageRefresh.stillOwned,
              onPublished: (receipt) => {
                refresh.publication = receipt;
              },
            });
          } else if (!imageRequest) {
            await refreshFolderForDocumentPath(refreshPath);
          }
        } catch (error) {
          delete refresh.publication;
          showToast(error instanceof Error ? error.message : t("common.error"));
        }
      }
      // Folder refresh and other save effects can yield; re-check after all of them settle.
      const renderer = getRendererPorts();
      if (renderer.status === "available") renderer.ports.flushPendingEdits?.();
      const finalSnapshot = runtime.document.getSnapshot();
      const publication = refresh.publication;
      if (
        imageSave &&
        imageRequest &&
        imageRefresh &&
        publication &&
        publication.previousSession === imageRequest.workspaceSession &&
        getWorkspaceSession() === publication.session &&
        useFileTreeStore.getState().folder?.rootPath === publication.rootPath &&
        imageRefresh.stillOwned()
      ) {
        const { checkpointId, sequence, path, editSignal } = imageRefresh;
        imageSave.result = {
          status: "saved",
          checkpointId,
          sequence,
          path,
          editSignal,
          publication,
        };
      }
      const settledRevision = savedRevision as {
        generation: number;
        revision: number;
        path: string | null;
      } | null;
      return Boolean(
        savedCurrentDocument &&
        settledRevision &&
        finalSnapshot.documentGeneration === settledRevision.generation &&
        finalSnapshot.contentRevision === settledRevision.revision &&
        finalSnapshot.filePath === settledRevision.path &&
        !finalSnapshot.isDirty &&
        finalSnapshot.persistenceStatus.kind === "verified",
      );
    },
    [
      adoptSettlementBaseline,
      checkLinks,
      fileService,
      getRendererPorts,
      notifyDiskSyncResult,
      persistDraft,
      refreshFolderForDocumentPath,
      rememberRecentPath,
      runFileAction,
      showToast,
    ],
  );
  const saveDocument = useCallback((forceDialog = false) => runSave(forceDialog), [runSave]);
  const saveForImageInsertion = useCallback<SaveForImageInsertion>(
    async (request) => {
      const proof = { request, result: { status: "did-not-save" } as ImageFirstSaveResult };
      await runSave(false, proof);
      return proof.result;
    },
    [runSave],
  );

  /**
   * 确保当前未保存的修改已得到妥善处理（引导保存、确认放弃、或取消操作）。
   *
   * @param description 弹窗提示的自定义描述
   * @returns 若允许继续关闭或切换文档返回 true；若用户点击取消则返回 false
   */
  const discardDecisionPending = useRef(false);
  const decideDiscard = useCallback(
    async (description?: string, isStillCurrent: () => boolean = () => true, forExit = false) => {
      if (windowOperations.isSaving() || windowOperations.isFrozen() !== forExit) {
        showToast(t("documentEditLock.operationBusy"));
        return { kind: "failed" } as const;
      }
      if (discardDecisionPending.current) return { kind: "failed" } as const;
      discardDecisionPending.current = true;
      try {
        if (!(await settleDocumentInput(runtime.document, getRendererPorts))) {
          showToast(t("draftRecovery.inputPending"));
          return { kind: "failed" } as const;
        }
        const before = runtime.document.getSnapshot();
        const durable = await persistDraftReceipt(before);
        if (!durable) {
          showToast(t("draftRecovery.checkpointFailed"));
          return { kind: "failed" } as const;
        }
        if (runtime.document.getSnapshot() !== before || !isStillCurrent())
          return { kind: "cancelled" } as const;
        if (before.persistenceStatus.kind === "verification-required") {
          showToast(t("toasts.saveUncertain"));
          return { kind: "failed" } as const;
        }
        const decision = await resolveDiscardDecision({
          snapshot: runtime.document.getSnapshot,
          confirm: (current) =>
            requestConfirmation({
              title:
                current.persistenceStatus.kind === "verification-required"
                  ? t("dialogs.saveUnconfirmedTitle")
                  : t("dialogs.unsavedTitle"),
              description:
                description ??
                (current.persistenceStatus.kind === "verification-required"
                  ? t("dialogs.saveUnconfirmedDesc")
                  : t("draftRecovery.saveOrKeep")),
              confirmLabel: t("dialogs.saveAndContinue"),
              secondaryLabel: t("draftRecovery.keepDraft"),
            }),
          save: () => runSave(false, undefined, forExit),
          isCurrent: () =>
            isStillCurrent() && settleDocumentInputNow(runtime.document, getRendererPorts),
        });
        if (!("document" in decision)) return decision;
        const draftReceipt = decision.kind === "saved" ? null : durable.receipt;
        if (draftReceipt && !(await verifyDraftReceipt(draftReceipt, before.markdown))) {
          showToast(t("draftRecovery.checkpointFailed"));
          return { kind: "failed" } as const;
        }
        return { ...decision, draftReceipt };
      } finally {
        discardDecisionPending.current = false;
      }
    },
    [getRendererPorts, persistDraftReceipt, requestConfirmation, runSave, showToast],
  );

  const ensureDiscardAllowed = useCallback(
    async (description?: string, isStillCurrent?: () => boolean) => {
      const result = await decideDiscard(description, isStillCurrent);
      return result.kind === "clean" || result.kind === "saved" || result.kind === "discarded";
    },
    [decideDiscard],
  );

  const navigateWorkspace = useCallback(
    async (
      label: string,
      load: (canLand: () => boolean) => Promise<WorkspaceOpen | null>,
      options: {
        readonly intent?: WorkspaceNavigationIntent;
        readonly onReadFailure?: () => Promise<unknown>;
        readonly signal?: AbortSignal;
        readonly onOutcome?: (outcome: EditorOpenOutcome) => void;
        readonly beginApply?: () => Promise<void>;
      } = {},
    ): Promise<DocumentSnapshot | null> => {
      const intent = options.intent ?? beginWorkspaceNavigation();
      const currentIntent = () => !options.signal?.aborted && ownsWorkspaceNavigation(intent);
      const settled = () => settleDocumentInputNow(runtime.document, getRendererPorts);
      try {
        if (!currentIntent()) return null;
        const decision = await decideDiscard(undefined, currentIntent);
        if (!("document" in decision)) {
          options.onOutcome?.(decision.kind === "failed" ? "failed" : "cancelled");
          return null;
        }
        if (!currentIntent()) return null;
        const authorized = decision.document;
        const canLand = () => {
          if (!settled()) return false;
          const latest = runtime.document.getSnapshot();
          return (
            currentIntent() &&
            latest.documentGeneration === authorized.documentGeneration &&
            latest.contentRevision === authorized.contentRevision &&
            latest.filePath === authorized.filePath
          );
        };
        let landed: DocumentSnapshot | null = null;
        await runFileAction(label, async () => {
          try {
            if (!canLand()) return;
            let loaded;
            try {
              loaded = await load(canLand);
            } catch (error) {
              options.onOutcome?.("failed");
              if (canLand()) await options.onReadFailure?.();
              throw error;
            }
            if (!loaded || !canLand()) return;

            let prepared: MarkdownFolder | null | undefined = loaded.folder;
            let folderFailure = false;
            if (
              loaded.folder &&
              loaded.document &&
              !workspacePathContains(
                loaded.document.filePath,
                loaded.folder.rootPath,
                desktopPathStyle(),
              )
            ) {
              throw new Error("所选文件夹的首篇文档已不在工作区内。");
            }
            if (loaded.document && !loaded.folder) {
              try {
                prepared = await prepareWorkspaceForDocument(fileService, loaded.document.filePath);
              } catch {
                // A readable document can still open when its directory cannot be listed.
                folderFailure = true;
                prepared = null;
              }
            }
            if (!canLand()) return;
            if (options.beginApply) await options.beginApply();
            const committed = commitNavigation(
              () =>
                canLand() &&
                commitWorkspaceNavigation(
                  intent,
                  prepared,
                  () => {
                    if (!loaded.document) return startBlankDocument();
                    const result = replaceDocument(loaded.document);
                    return Boolean(
                      result && (result.status === "applied" || result.status === "noop"),
                    );
                  },
                  loaded.folder !== undefined,
                ),
            );
            if (committed) {
              options.onOutcome?.("opened");
              landed = runtime.document.getSnapshot();
              if (
                loaded.sourcePath &&
                loaded.document &&
                landed.filePath === loaded.document.filePath
              )
                onOpenedSource?.(loaded.sourcePath, landed.filePath, landed.documentGeneration);
              if (folderFailure)
                showToast("文件已打开，但无法读取所在文件夹。当前没有打开的工作区。");
            } else if (windowOperations.isSaving()) {
              options.onOutcome?.("failed");
              showToast(t("documentEditLock.operationBusy"));
            }
          } catch (error) {
            options.onOutcome?.("failed");
            if (canLand()) throw error;
          }
        });
        return landed;
      } finally {
        endWorkspaceNavigation(intent);
      }
    },
    [
      commitNavigation,
      decideDiscard,
      fileService,
      getRendererPorts,
      onOpenedSource,
      replaceDocument,
      runFileAction,
      showToast,
      startBlankDocument,
    ],
  );

  /** 新建文档也淘汰更早尚未结束的文档导航。 */
  const createNewDocument = useCallback(async () => {
    await navigateWorkspace("正在新建", async () => ({ document: null }));
  }, [navigateWorkspace]);

  const pickAndRoute = useCallback(
    async (kind: EditorOpenKind) => {
      try {
        const path = await pickEditorOpenPath(kind);
        if (path) await openInEditorWindow(kind, path);
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [showToast],
  );

  const openDocument = useCallback(async () => {
    if (isTauri()) return pickAndRoute("document");
    await navigateWorkspace("正在打开", async () => {
      const document = await fileService.openDocument();
      return document ? { document, sourcePath: document.filePath } : null;
    });
  }, [fileService, navigateWorkspace, pickAndRoute]);

  const openRecentFile = useCallback(
    async (filePath: string) => {
      if (isTauri()) {
        try {
          await openInEditorWindow("document", filePath);
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      await navigateWorkspace(
        "正在打开",
        async () => ({
          document: await fileService.openDocumentAtPath(filePath),
          sourcePath: filePath,
        }),
        { onReadFailure: () => recentFilesStore.remove(filePath) },
      );
    },
    [fileService, navigateWorkspace, showToast],
  );

  const openRecentDocument = useCallback(async () => {
    const recentFiles = recentFilesStore.list();
    showToast(
      recentFiles.length === 0 ? t("toasts.noRecentFiles") : t("toasts.chooseFromRecentMenu"),
    );
  }, [showToast]);

  const loadFolder = useCallback(
    async (
      folder: MarkdownFolder | null,
      canLand: () => boolean,
      canLoad?: (path: string) => Promise<boolean>,
    ): Promise<WorkspaceOpen | null> => {
      if (!folder || !canLand()) return null;
      const pathStyle = desktopPathStyle();
      let document: MarkdownDocumentFile | null = null;
      let sourcePath: string | undefined;
      // 跳过指向工作区外的符号链接或不可读候选项，避免单篇异常文档阻断整个文件夹打开。
      for (const candidatePath of iterateMarkdownPaths(folder.tree)) {
        if (!canLand()) return null;
        let opened: MarkdownDocumentFile;
        try {
          if (canLoad && (!(await canLoad(candidatePath)) || !canLand())) continue;
          opened = await fileService.openDocumentAtPath(candidatePath);
        } catch {
          continue;
        }
        if (!canLand()) return null;
        if (workspacePathContains(opened.filePath, folder.rootPath, pathStyle)) {
          document = opened;
          sourcePath = candidatePath;
          break;
        }
      }
      return { folder, document, ...(sourcePath ? { sourcePath } : {}) };
    },
    [fileService],
  );

  const openFolder = useCallback(async () => {
    if (isTauri()) return pickAndRoute("workspace");
    await navigateWorkspace("正在打开文件夹", async (canLand) =>
      loadFolder(await fileService.openFolder(), canLand),
    );
  }, [fileService, loadFolder, navigateWorkspace, pickAndRoute]);

  // Called only by the native window that owns a claimed route request.
  const loadRoutedOpen = useCallback(
    async (
      kind: EditorOpenKind,
      path: string,
      request?: { generation: number; requestId: string },
    ) => {
      const result: { outcome: EditorOpenOutcome } = { outcome: "cancelled" };
      const beginApply = request ? () => beginRoutedEditorOpen(request) : undefined;
      const snapshot = await navigateWorkspace(
        kind === "document" ? "正在打开" : "正在打开文件夹",
        async (canLand) =>
          kind === "document"
            ? { document: await fileService.openDocumentAtPath(path), sourcePath: path }
            : loadFolder(
                await fileService.refreshFolder(path),
                canLand,
                request
                  ? (candidate) => reserveInitialWorkspaceDocument(request, candidate)
                  : undefined,
              ),
        {
          ...(beginApply ? { beginApply } : {}),
          onOutcome: (value) => {
            result.outcome = value;
          },
        },
      );
      return { ...result, snapshot };
    },
    [fileService, loadFolder, navigateWorkspace],
  );

  const openWorkspaceDocumentAtPath = useCallback(
    async (
      filePath: string,
      options?: { readonly intent?: WorkspaceNavigationIntent; readonly signal?: AbortSignal },
    ) =>
      navigateWorkspace(
        "正在打开",
        async () => ({
          document: await fileService.openDocumentAtPath(filePath),
          sourcePath: filePath,
        }),
        options,
      ),
    [fileService, navigateWorkspace],
  );

  const openDocumentFromTree = useCallback(
    async (filePath: string) => {
      if (isTauri()) await openRecentFile(filePath);
      else await openWorkspaceDocumentAtPath(filePath);
    },
    [openRecentFile, openWorkspaceDocumentAtPath],
  );

  return {
    applyProgrammaticMarkdown,
    checkLinks,
    switchMode,
    replaceDocument,
    saveDocument,
    saveForImageInsertion,
    ensureDiscardAllowed,
    persistDraft,
    decideDiscard,
    createNewDocument,
    openDocument,
    openRecentFile,
    openRecentDocument,
    openFolder,
    loadRoutedOpen,
    openDocumentFromTree,
    openWorkspaceDocumentAtPath,
  };
}

export type DocumentActionsController = ReturnType<typeof useDocumentActionsController>;
