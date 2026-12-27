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
import {
  executeDocumentSave,
  isDiscardProtectionRequired,
  resolveReplaceIntent,
  switchEditorModeSafely,
  type DocumentSaveExecution,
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
import { findFirstMarkdownPath } from "../files/file-tree-mutations";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import {
  getWorkspaceSession,
  windowOperations,
  type WorkspaceFolderPublication,
  type WorkspaceFolderRefreshProof,
} from "../runtime/workspace-operations";
import { recentFilesStore } from "./recent-files-store";
import { shouldRefreshFolderAfterSave } from "./save-folder-refresh";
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
import { checkPendingDraft, recordDocumentHistory, sessionStore } from "./session-controller";
import { checkDocumentLinksAndLint } from "./export-controller";
import { useDocumentUiStore } from "../stores/document-ui-store";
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
  /** 弹出未保存防丢二次确认弹窗 */
  readonly requestConfirmation: (confirmation: ConfirmationState) => Promise<ConfirmationChoice>;
  /** 包装长耗时文件操作（显示顶部加载状态等） */
  readonly runFileAction: RunFileAction;
  /** 更新当前是否有活跃文档状态 */
  readonly setHasActiveDocument: Dispatch<SetStateAction<boolean>>;
  /** 设置当前打开的非 Markdown 资产（如图片预览） */
  readonly setOpenedAsset: Dispatch<SetStateAction<OpenedAsset | null>>;
  /** 展示打开的整个文件夹工作空间 */
  readonly showOpenedFolder: (
    folder: MarkdownFolder,
    commitDocument?: () => void,
    expectedSession?: number,
  ) => boolean | void;
  /** 弹出轻提示 Toast */
  readonly showToast: (message: string | null) => void;
}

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
  requestConfirmation,
  runFileAction,
  setHasActiveDocument,
  setOpenedAsset,
  showOpenedFolder,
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
        access.ports.flushPendingEdits?.();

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
    (document: MarkdownDocumentFile | null) => {
      if (!document) {
        return;
      }

      const currentFilePath = runtime.document.getSnapshot().filePath;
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
      if (replaced.status === "applied" || replaced.status === "noop") {
        adoptOpenedDocument({
          filePath: document.filePath,
          markdown: document.markdown,
          ...(document.version === undefined ? {} : { version: document.version }),
        });
      }
      showToast(null);
      setOpenedAsset(null);
      setHasActiveDocument(true);
      rememberRecentDocument(document);

      // 异步检测当前打开文档是否存在未保存草稿（做法 2：提示用户恢复）
      void checkPendingDraft(document.filePath).then((draft) => {
        useDocumentUiStore.getState().setPendingDraft(draft);
      });
    },
    [rememberRecentDocument, setHasActiveDocument, setOpenedAsset, showToast],
  );

  /**
   * 重置并初始化一个空白未命名的 Markdown 文档。
   */
  const startBlankDocument = useCallback(() => {
    runtime.document.replaceDocument(
      { markdown: "", savedMarkdown: "", filePath: null },
      { kind: "command", commandId: "file.new" },
    );
    clearDocumentDiskBaseline();
    showToast(null);
    setOpenedAsset(null);
    setHasActiveDocument(true);

    void checkPendingDraft(null).then((draft) => {
      useDocumentUiStore.getState().setPendingDraft(draft);
    });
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
    ): Promise<boolean> => {
      let savedCurrentDocument = false;
      await runFileAction(
        forceDialog ? "正在另存为" : "正在保存",
        async () => {
          const imageRequest = imageSave?.request;
          const initial = runtime.document.getSnapshot();
          const initialRenderer = imageRequest ? getRendererPorts() : null;
          if (
            imageSave &&
            imageRequest &&
            (initial.filePath !== null ||
              initial.documentGeneration !== imageRequest.documentGeneration ||
              initial.contentRevision !== imageRequest.contentRevision ||
              initial.stateRevision !== imageRequest.stateRevision ||
              initialRenderer?.status !== "available" ||
              initialRenderer.ports.clientId !== imageRequest.clientId ||
              documentEditLock.getVersion() !== imageRequest.lockVersion ||
              runtime.document.getEditSignal?.() !== imageRequest.editSignal ||
              imageRequest.editSignal?.aborted ||
              getWorkspaceSession() !== imageRequest.workspaceSession)
          ) {
            imageSave.result = { status: "stale" };
            return;
          }
          const destination = desktopSaveDestination(
            initial.filePath,
            forceDialog,
            expectedVersionFor,
          );
          // The native dialog owns the final path. Reserve the window until
          // the save and the lock's identity transfer both settle.
          const release =
            destination.kind === "prompt"
              ? windowOperations.tryAcquireExclusive()
              : windowOperations.tryAcquireWrite([destination.path]);
          if (!release) {
            showToast(t("documentEditLock.operationBusy"));
            return;
          }
          beginDocumentSave();
          let execution: DocumentSaveExecution;
          let externalChangeDropped = false;
          try {
            const access = getRendererPorts();
            if (access.status === "available") access.ports.flushPendingEdits?.();
            execution = await executeDocumentSave(
              runtime.document,
              createDesktopSavePort(fileService, {
                onCommitted: (record) => {
                  committedSavesRef.current.set(record.checkpointId, record);
                },
              }),
              destination,
            );
            adoptSettlementBaseline(execution);
          } finally {
            // 保存期间到达的外部变更事件会因为 `save-in-flight` 让路：结算后必须重判一次，
            // 否则编辑器会一直停在改动前的内容上，直到下一次外部写入。
            try {
              externalChangeDropped = endDocumentSave();
            } finally {
              release();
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
            latest.documentGeneration === checkpoint.documentGeneration &&
            latest.persistenceStatus.kind === "verified" &&
            !latest.isDirty;

          if (savedCurrentDocument) {
            void sessionStore.clearActiveSession();
            useDocumentUiStore.getState().setPendingDraft(null);
          }

          const authoritativePath = latest.filePath;
          if (
            authoritativePath &&
            (settlement.status === "applied" || settlement.status === "promoted")
          ) {
            rememberRecentPath(authoritativePath);
            void recordDocumentHistory(authoritativePath, latest.markdown, "manual-save");
            void checkLinks(true);
            if (
              shouldRefreshFolderAfterSave({
                previousPath,
                savedPath: authoritativePath,
              })
            ) {
              if (!imageSave || !imageRequest) {
                await refreshFolderForDocumentPath(authoritativePath);
                return;
              }

              const path = ownImageFirstSavePath(imageRequest, execution, latest);
              const editSignal = path ? runtime.document.getEditSignal?.() : undefined;
              let publication: WorkspaceFolderPublication | undefined;
              // Only the refresh invoked here can hand off its published session.
              await refreshFolderForDocumentPath(authoritativePath, {
                expectedSession: imageRequest.workspaceSession,
                onPublished: (receipt) => {
                  publication = receipt;
                },
              });
              const renderer = getRendererPorts();
              if (
                path &&
                publication &&
                getWorkspaceSession() === publication.session &&
                initialRenderer?.status === "available" &&
                renderer.status === "available" &&
                renderer.ports === initialRenderer.ports &&
                documentEditLock.getVersion() === imageRequest.lockVersion &&
                editSignal &&
                !editSignal.aborted &&
                runtime.document.getEditSignal?.() === editSignal &&
                isImageFirstSaveCurrent(
                  imageRequest,
                  runtime.document.getSnapshot(),
                  checkpoint.id,
                  checkpoint.sequence,
                  path,
                )
              ) {
                imageSave.result = {
                  status: "saved",
                  checkpointId: checkpoint.id,
                  sequence: checkpoint.sequence,
                  path,
                  editSignal,
                  publication,
                };
              }
            }
          }
          if (imageSave && imageSave.result.status !== "saved" && outcome.status === "succeeded") {
            imageSave.result = { status: "stale" };
          }
        },
        { feedback: "quiet" },
      );
      return savedCurrentDocument;
    },
    [
      adoptSettlementBaseline,
      checkLinks,
      fileService,
      getRendererPorts,
      notifyDiskSyncResult,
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
  const ensureDiscardAllowed = useCallback(
    async (description?: string) => {
      // OS file opens bypass command dispatch. Commit buffered editor input
      // before checking dirty state so switching files cannot discard it silently.
      const access = getRendererPorts();
      if (access.status === "available") {
        access.ports.flushPendingEdits?.();
      }
      const current = runtime.document.getSnapshot();
      const requiresProtection = isDiscardProtectionRequired(current);
      if (!requiresProtection) {
        return true;
      }

      const choice = await requestConfirmation({
        title:
          current.persistenceStatus.kind === "verification-required"
            ? t("dialogs.saveUnconfirmedTitle")
            : t("dialogs.unsavedTitle"),
        description:
          description ??
          (current.persistenceStatus.kind === "verification-required"
            ? t("dialogs.saveUnconfirmedDesc")
            : t("dialogs.saveDiscardDesc")),
        confirmLabel: t("dialogs.saveAndContinue"),
        secondaryLabel: t("dialogs.dontSave"),
      });

      if (choice === "secondary") {
        return true;
      }
      if (choice !== "confirm") {
        return false;
      }

      await saveDocument(false);
      const latest = runtime.document.getSnapshot();
      return !latest.isDirty && latest.persistenceStatus.kind === "verified";
    },
    [getRendererPorts, requestConfirmation, saveDocument],
  );

  /**
   * 新建文档（附带未保存防丢保护）。
   */
  const createNewDocument = useCallback(async () => {
    if (!(await ensureDiscardAllowed())) {
      return;
    }

    const nextDocument = fileService.newDocument("");
    runtime.document.replaceDocument(
      {
        markdown: nextDocument.markdown,
        savedMarkdown: nextDocument.markdown,
        filePath: nextDocument.filePath,
      },
      { kind: "command", commandId: "file.new" },
    );
    clearDocumentDiskBaseline();
    showToast(null);
    setOpenedAsset(null);
    setHasActiveDocument(true);
  }, [ensureDiscardAllowed, fileService, setHasActiveDocument, setOpenedAsset, showToast]);

  /**
   * 弹出系统文件选择框打开 Markdown 文档。
   */
  const openDocument = useCallback(async () => {
    if (!(await ensureDiscardAllowed())) {
      return;
    }

    await runFileAction("正在打开", async () => {
      const document = await fileService.openDocument();
      replaceDocument(document);
      if (document) {
        await refreshFolderForDocumentPath(document.filePath);
      }
    });
  }, [
    ensureDiscardAllowed,
    fileService,
    refreshFolderForDocumentPath,
    replaceDocument,
    runFileAction,
  ]);

  /**
   * 打开指定路径的最近文件。
   */
  const openRecentFile = useCallback(
    async (filePath: string) => {
      if (!(await ensureDiscardAllowed())) {
        return;
      }

      await runFileAction("正在打开", async () => {
        try {
          const document = await fileService.openDocumentAtPath(filePath);
          replaceDocument(document);
          await refreshFolderForDocumentPath(document.filePath);
        } catch (error) {
          await recentFilesStore.remove(filePath);
          throw error;
        }
      });
    },
    [
      ensureDiscardAllowed,
      fileService,
      refreshFolderForDocumentPath,
      replaceDocument,
      runFileAction,
    ],
  );

  /**
   * 打开最近文档提示。
   */
  const openRecentDocument = useCallback(async () => {
    const recentFiles = recentFilesStore.list();
    showToast(
      recentFiles.length === 0 ? t("toasts.noRecentFiles") : t("toasts.chooseFromRecentMenu"),
    );
  }, [showToast]);

  /**
   * 打开工作空间根文件夹，并自动打开其中第一个 Markdown 文件。
   */
  const openFolder = useCallback(async () => {
    const session = getWorkspaceSession();
    if (windowOperations.busy()) {
      showToast(t("documentEditLock.operationBusy"));
      return;
    }
    if (!(await ensureDiscardAllowed())) {
      return;
    }

    await runFileAction("正在打开文件夹", async () => {
      const openedFolder = await fileService.openFolder();
      if (!openedFolder) {
        return;
      }
      // Read the first document before publishing either the root or the new editor state.
      const firstMarkdownPath = findFirstMarkdownPath(openedFolder.tree);
      const firstDocument = firstMarkdownPath
        ? await fileService.openDocumentAtPath(firstMarkdownPath)
        : null;
      const published = showOpenedFolder(
        openedFolder,
        () => {
          setOpenedAsset(null);
          if (firstDocument) replaceDocument(firstDocument);
          else startBlankDocument();
        },
        session,
      );
      if (published === false) showToast(t("documentEditLock.operationBusy"));
    });
  }, [
    ensureDiscardAllowed,
    fileService,
    replaceDocument,
    runFileAction,
    setOpenedAsset,
    showOpenedFolder,
    showToast,
    startBlankDocument,
  ]);

  /**
   * 从侧边栏文件树中单击打开文档。
   */
  const openDocumentFromTree = useCallback(
    async (filePath: string) => {
      if (!(await ensureDiscardAllowed())) {
        return;
      }

      await runFileAction("正在打开", async () => {
        const document = await fileService.openDocumentAtPath(filePath);
        replaceDocument(document);
        await refreshFolderForDocumentPath(document.filePath);
      });
    },
    [
      ensureDiscardAllowed,
      fileService,
      refreshFolderForDocumentPath,
      replaceDocument,
      runFileAction,
    ],
  );

  return {
    applyProgrammaticMarkdown,
    checkLinks,
    switchMode,
    replaceDocument,
    saveDocument,
    saveForImageInsertion,
    ensureDiscardAllowed,
    createNewDocument,
    openDocument,
    openRecentFile,
    openRecentDocument,
    openFolder,
    openDocumentFromTree,
  };
}

export type DocumentActionsController = ReturnType<typeof useDocumentActionsController>;
