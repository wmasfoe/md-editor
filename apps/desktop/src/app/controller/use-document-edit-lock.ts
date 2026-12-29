import { useCallback, useEffect, useRef, useState } from "react";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import type { CommandContext, DocumentSnapshot } from "@md-editor/core";
import { useTranslation } from "@md-editor/i18n";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { APP_DISPLAY_NAME } from "../../lib/app-name";
import { isMacPlatform } from "../AppWindowChrome";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import type { DocumentLockCommandActions } from "../runtime/document-lock-commands";
import { useDocumentUiStore } from "../stores/document-ui-store";

const disableDocumentWriteActions = {
  undo: undefined,
  redo: undefined,
  openReplace: undefined,
  fixAllMarkdownLint: undefined,
  executeFormatting: undefined,
  moveBlockUp: undefined,
  moveBlockDown: undefined,
  duplicateBlock: undefined,
  deleteBlock: undefined,
  openCjkTypography: undefined,
  continueAiWriting: undefined,
  fixAiGrammar: undefined,
  // Keep openInsertTableDialog and openMdxComponentMenu available so openBlockInsertion
  // can inspect live read-only state and emit the localized read-only toast without
  // opening dialogs or mutating the document.
  insertMermaidFlowchart: undefined,
  insertMermaidSequence: undefined,
};

export function withDocumentLockCommands(
  document: CommandContext["document"],
  actions: NonNullable<CommandContext["actions"]>,
  access: EditorRendererPortsAccess,
  setDocumentEditLocked: DocumentLockCommandActions["setDocumentEditLocked"],
): CommandContext {
  const { hasActiveDocument, openedAsset } = useDocumentUiStore.getState();
  const readOnly =
    document.getEditSignal?.()?.aborted ||
    (access.status === "available" && access.ports.isReadOnly?.());
  const commandActions = {
    ...actions,
    setDocumentEditLocked: hasActiveDocument && !openedAsset ? setDocumentEditLocked : undefined,
    ...(readOnly ? disableDocumentWriteActions : {}),
  };
  return { document, actions: commandActions };
}

export function useDesktopDocumentTitle({ filePath, isDirty }: DocumentSnapshot, locked: boolean) {
  const { t } = useTranslation();
  useEffect(() => {
    const fileName = filePath?.split(/[\\/]/u).pop() || APP_DISPLAY_NAME;
    const name = `${fileName}${isDirty ? "*" : ""}`;
    const title = locked && !isMacPlatform() ? t("documentEditLock.windowTitle", { name }) : name;
    document.title = title;
    if (isTauri()) {
      void getCurrentWindow()
        .setTitle(title)
        .catch((error: unknown) => {
          console.warn("窗口标题同步失败", error);
        });
    }
  }, [filePath, isDirty, locked, t]);
}

export function useDocumentLockAnnouncement(locked: boolean): string {
  const { t } = useTranslation();
  const previous = useRef(locked);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    if (previous.current === locked) return;
    previous.current = locked;
    setAnnouncement(locked ? t("documentEditLock.locked") : t("documentEditLock.unlocked"));
  }, [locked, t]);
  return announcement;
}

export function useDocumentEditLock(
  getRendererPorts: () => EditorRendererPortsAccess,
  showToast: (message: string) => void,
) {
  const { t } = useTranslation();
  const onFailure = useCallback(() => showToast(t("documentEditLock.busy")), [showToast, t]);
  const pending = useRef<CodeMirrorEditorPorts | null>(null);
  return useCallback(
    async (locked: boolean): Promise<boolean> => {
      if (pending.current) return false;
      const snapshot = runtime.document.getSnapshot();
      const hasTarget = () => {
        const { hasActiveDocument, openedAsset } = useDocumentUiStore.getState();
        const current = runtime.document.getSnapshot();
        return (
          hasActiveDocument &&
          !openedAsset &&
          current.documentGeneration === snapshot.documentGeneration &&
          current.filePath === snapshot.filePath
        );
      };
      if (!hasTarget()) return false;
      const access = getRendererPorts();
      if (access.status !== "available" || !access.ports.refreshDocumentEditPolicy) {
        onFailure();
        return false;
      }
      const { ports } = access;
      const sameView = () => {
        const current = getRendererPorts();
        return hasTarget() && current.status === "available" && current.ports === ports;
      };
      pending.current = ports;
      try {
        if (locked) {
          // Leave the browser in control of IME. Only queued programmatic edits are cancelled.
          ports.cancelPendingExternalEdit?.();
          while (ports.isComposing() && sameView()) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          }
          if (!sameView()) return false;
          if (runtime.document.isMutationBusy?.() || !ports.settlePendingEdits?.()) {
            onFailure();
            return false;
          }
        }
        if (!sameView()) return false;
        if (!documentEditLock.setLocked(snapshot, locked)) {
          onFailure();
          return false;
        }
        try {
          ports.refreshDocumentEditPolicy?.();
        } catch (error) {
          documentEditLock.setLocked(snapshot, !locked);
          ports.refreshDocumentEditPolicy?.();
          console.warn("Failed to apply the editor's document protection", error);
          onFailure();
          return false;
        }
        // Menus restore their trigger focus while closing. Restore the document afterwards.
        requestAnimationFrame(() => {
          if (sameView()) ports.focus();
        });
        return true;
      } finally {
        pending.current = null;
      }
    },
    [getRendererPorts, onFailure],
  );
}
