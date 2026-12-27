import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import {
  imageAltTextFromFileName,
  resolveAssetsDirectoryForDocument,
} from "@md-editor/file-system";
import { checkPathExists, createLocalAssetsImageStorageProvider } from "../desktop/file-adapter";
import type { ConfirmationChoice, ConfirmationState } from "@md-editor/app-ui";
import { t } from "@md-editor/i18n";
import { documentEditLock, runtime } from "../app/runtime/editor-runtime";
import { getWorkspaceSession } from "../app/runtime/workspace-operations";
import {
  isImageFirstSaveCurrent,
  type SaveForImageInsertion,
} from "../app/controller/image-first-save";
import type { PastedImageInput } from "../types";

const imageStorageProvider = createLocalAssetsImageStorageProvider();

export interface PasteImageRuntime {
  readonly ensureDocumentSaved: SaveForImageInsertion;
  readonly runFileAction: (label: string, action: () => Promise<void> | void) => Promise<void>;
  readonly prepareImageInsertion: CodeMirrorEditorPorts["prepareImageInsertion"];
  readonly editor?: Pick<CodeMirrorEditorPorts, "clientId" | "isComposing" | "settlePendingEdits">;
  readonly isEditorCurrent?: () => boolean;
  readonly afterSaveImage?: (documentPath: string) => Promise<void> | void;
  readonly assetsDirectory?: string;
  readonly requestConfirmation?: (state: ConfirmationState) => Promise<ConfirmationChoice>;
  readonly checkDirectoryExists?: (path: string) => Promise<boolean>;
  readonly storageProvider?: {
    save(input: {
      bytes: Uint8Array;
      mimeType: string;
      context: { documentPath: string; defaultAssetsDir: string; preferredName?: string };
    }): Promise<{ src: string; targetPath?: string }>;
  };
}

export function getPastedImage(data: DataTransfer): PastedImageInput | null {
  for (const item of Array.from(data.items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        return {
          file,
          mimeType: item.type || file.type,
          preferredName: file.name,
        };
      }
    }
  }

  return null;
}

export function getDroppedImage(data: DataTransfer): PastedImageInput | null {
  for (const file of Array.from(data.files)) {
    if (file.type.startsWith("image/")) {
      return {
        file,
        mimeType: file.type,
        preferredName: file.name,
      };
    }
  }

  return null;
}

export async function pasteImageInput(
  image: PastedImageInput,
  runtimeActions: PasteImageRuntime,
  label = "正在粘贴图片",
) {
  const original = runtime.document.getSnapshot();
  let editSignal = runtime.document.getEditSignal?.();
  let filePath = original.filePath;
  let contentRevision = original.contentRevision;
  let workspaceSession = getWorkspaceSession();
  const lockVersion = documentEditLock.getVersion();
  function sameDocument() {
    const snapshot = runtime.document.getSnapshot();
    return (
      getWorkspaceSession() === workspaceSession &&
      runtimeActions.isEditorCurrent?.() !== false &&
      snapshot.documentGeneration === original.documentGeneration &&
      snapshot.filePath === filePath &&
      !editSignal?.aborted &&
      runtime.document.getEditSignal?.() === editSignal
    );
  }
  function assertCurrent() {
    if (!sameDocument() || runtime.document.getSnapshot().contentRevision !== contentRevision)
      throw new Error("文档已变化或编辑器暂不可用，请重新插入图片。");
  }
  if (!sameDocument()) return;
  const editor = runtimeActions.editor;
  function settleInitialTable() {
    assertCurrent();
    if (editor) {
      let flushRevision = contentRevision;
      let valid = true;
      const unsubscribe = runtime.document.subscribeTransitions(({ snapshot, transition }) => {
        if (
          transition.kind !== "content" ||
          transition.origin.kind !== "renderer" ||
          transition.origin.clientId !== editor.clientId ||
          snapshot.contentRevision !== flushRevision + 1
        )
          valid = false;
        flushRevision = snapshot.contentRevision;
      });
      try {
        // This synchronous port only commits pending table cells. An unfinished
        // composition and any other transition cannot establish a paste baseline.
        if (editor.isComposing() || !editor.settlePendingEdits?.() || !valid)
          throw new Error(t("documentEditLock.operationBusy"));
        contentRevision = flushRevision;
        assertCurrent();
      } finally {
        unsubscribe();
      }
    }
  }
  try {
    settleInitialTable();
  } catch (error) {
    await runtimeActions.runFileAction(label, () => {
      throw error;
    });
    return;
  }
  await runtimeActions.runFileAction(label, async () => {
    assertCurrent();

    if (!filePath) {
      const request = {
        documentGeneration: original.documentGeneration,
        contentRevision,
        stateRevision: runtime.document.getSnapshot().stateRevision,
        clientId: editor?.clientId,
        editSignal,
        lockVersion,
        workspaceSession,
      };
      const saved = await runtimeActions.ensureDocumentSaved(request);
      if (saved.status === "did-not-save") return;
      if (
        saved.status !== "saved" ||
        documentEditLock.getVersion() !== lockVersion ||
        runtimeActions.isEditorCurrent?.() === false ||
        saved.publication.previousSession !== workspaceSession ||
        saved.publication.session !== getWorkspaceSession() ||
        saved.editSignal.aborted ||
        saved.editSignal !== runtime.document.getEditSignal?.() ||
        !isImageFirstSaveCurrent(
          request,
          runtime.document.getSnapshot(),
          saved.checkpointId,
          saved.sequence,
          saved.path,
        )
      )
        throw new Error("文档已变化或编辑器暂不可用，请重新插入图片。");
      // The old unnamed signal is retired when the proven first save assigns its path.
      ({
        path: filePath,
        editSignal,
        publication: { session: workspaceSession },
      } = saved);
    }

    if (!filePath) {
      throw new Error("Save the document before pasting images.");
    }

    const insertImage = runtimeActions.prepareImageInsertion();
    assertCurrent();
    const pattern = runtimeActions.assetsDirectory ?? "assets";
    const resolved = resolveAssetsDirectoryForDocument(filePath, pattern);
    const targetDir = resolved.assetsDirectory;

    const existsChecker = runtimeActions.checkDirectoryExists ?? checkPathExists;
    const exists = await existsChecker(targetDir);
    if (!exists) {
      if (runtimeActions.requestConfirmation) {
        const choice = await runtimeActions.requestConfirmation({
          title: "创建目录",
          description: `尝试将新插入的图片复制到目录 ${targetDir}。但该目录不存在，是否立即创建？`,
          confirmLabel: "立即创建",
        });
        if (choice !== "confirm") {
          return;
        }
      }
    }

    const bytes = new Uint8Array(await image.file.arrayBuffer());
    assertCurrent();
    if (editor && (editor.isComposing() || !editor.settlePendingEdits?.()))
      throw new Error(t("documentEditLock.operationBusy"));
    // A cell edited during the read may only now affect the revision. Preserve
    // its text, then cancel this paste against the original prepared selection.
    assertCurrent();
    const release = editSignal
      ? documentEditLock.beginNativeWrite([{ path: filePath, signal: editSignal }])
      : null;
    if (!release) throw new Error(t("documentEditLock.operationBusy"));
    const provider = runtimeActions.storageProvider ?? imageStorageProvider;
    try {
      const savedImage = await provider.save({
        bytes,
        mimeType: image.mimeType,
        context: {
          documentPath: filePath,
          defaultAssetsDir: pattern,
          preferredName: image.preferredName,
        },
      });
      assertCurrent();
      if (editor && !editor.isComposing()) {
        if (!editor.settlePendingEdits?.()) throw new Error(t("documentEditLock.operationBusy"));
        assertCurrent();
      }
      const submission = insertImage({
        src: savedImage.src,
        alt: imageAltTextFromFileName(image.preferredName),
      });
      const result =
        submission.status === "queued-composition" ? await submission.settled : submission;
      if (
        result.operationId !== submission.operationId ||
        (result.status !== "applied" && result.status !== "noop")
      ) {
        throw new Error("文档已变化或编辑器暂不可用，请重新插入图片。");
      }
    } finally {
      release();
    }
    await runtimeActions.afterSaveImage?.(filePath);
  });
}
