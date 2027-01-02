import {
  createHistoryStore,
  calculateContentHash,
  HistoryCommitOutcomeUnknownError,
  type HistorySnapshotTrigger,
  type HistoryStore,
} from "@md-editor/file-system";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import { isDiscardProtectionRequired } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import { useToastStore } from "../stores/toast-store";
import { createDesktopHistoryStorageAdapter } from "../../desktop/session-adapter.ts";
import { runtime } from "../runtime/editor-runtime.ts";
import { windowOperations } from "../runtime/workspace-operations";
import { preserveBeforeHistoryRestore } from "./document-recovery";
import { settleDocumentInput, settleDocumentInputNow } from "./settle-document-input";

export const historyStore: HistoryStore = createHistoryStore(createDesktopHistoryStorageAdapter());

/**
 * 记录文档历史快照（在保存成功或特定事件时调用）
 */
export async function recordDocumentHistory(
  filePath: string | null,
  markdown: string,
  trigger: HistorySnapshotTrigger = "manual-save",
): Promise<void> {
  if (!filePath) {
    return;
  }
  try {
    await historyStore.recordSnapshot(filePath, markdown, trigger);
  } catch (error) {
    console.warn("[HistoryStore] 记录历史快照失败", error);
    if (error instanceof HistoryCommitOutcomeUnknownError) {
      try {
        const fingerprint = calculateContentHash(markdown);
        const candidates = (await historyStore.listSnapshots(filePath)).filter(
          (entry) => entry.contentSha256 === fingerprint,
        );
        for (const candidate of candidates) {
          if ((await historyStore.loadSnapshotContent(filePath, candidate.id)) === markdown) return;
        }
      } catch (readError) {
        console.warn("Could not verify the history snapshot", readError);
      }
      if (trigger === "manual-save")
        useToastStore.getState().showToast(t("draftRecovery.historyUncertain"));
    }
  }
}

type HistoryRestoreResult =
  | {
      readonly status: "restored";
      readonly keptDraft: boolean;
      readonly releasePending?: true;
    }
  | { readonly status: "changed" | "input-pending" | "draft-unconfirmed" };

export async function revertToHistorySnapshot(
  filePath: string,
  snapshotId: string,
  getRenderer: EditorUiActionsContextValue["getRendererPorts"],
  request: AbortSignal,
): Promise<HistoryRestoreResult> {
  const document = runtime.document;
  const initial = document.getSnapshot();
  if (initial.filePath !== filePath || windowOperations.busy() || request.aborted) {
    return { status: "changed" };
  }
  const input = getRenderer();
  const settled =
    input.status === "available" && input.ports.isComposing()
      ? await settleDocumentInput(document, getRenderer)
      : settleDocumentInputNow(document, getRenderer);
  if (!settled) return { status: "input-pending" };

  const current = document.getSnapshot();
  const signal = document.getEditSignal?.();
  const access = getRenderer();
  if (
    current.documentGeneration !== initial.documentGeneration ||
    current.filePath !== filePath ||
    access.status !== "available"
  ) {
    return { status: "changed" };
  }
  const { ports } = access;
  const isCurrent = () => {
    const latest = document.getSnapshot();
    const renderer = getRenderer();
    return (
      !request.aborted &&
      !signal?.aborted &&
      document.getEditSignal?.() === signal &&
      latest.documentGeneration === current.documentGeneration &&
      latest.stateRevision === current.stateRevision &&
      renderer.status === "available" &&
      renderer.ports === ports &&
      !ports.isReadOnly?.() &&
      !windowOperations.busy()
    );
  };
  if (!isCurrent()) return { status: "changed" };
  const content = await historyStore.loadSnapshotContent(filePath, snapshotId);
  if (content === null || !isCurrent()) return { status: "changed" };
  if (content === current.markdown) return { status: "restored", keptDraft: false };

  let releaseBackup: (() => Promise<void>) | undefined;
  if (isDiscardProtectionRequired(current)) {
    try {
      releaseBackup = await preserveBeforeHistoryRestore(
        current,
        ports.getSelectionSnapshot().head,
      );
    } catch (error) {
      console.warn("Could not verify the draft before restoring history", error);
      return { status: "draft-unconfirmed" };
    }
  }
  if (!isCurrent()) return { status: "changed" };
  if (!settleDocumentInputNow(document, getRenderer)) return { status: "input-pending" };
  if (!isCurrent()) return { status: "changed" };

  const submission = ports.applyExternalEdit({
    operationId: `history:${crypto.randomUUID()}`,
    expectedGeneration: current.documentGeneration,
    expectedContentRevision: current.contentRevision,
    markdown: content,
    selection: "preserve-offset-clamped",
    ...(signal ? { signal } : {}),
  });
  const result = submission.status === "queued-composition" ? await submission.settled : submission;
  if (result.status !== "applied") return { status: "changed" };
  const released = releaseBackup
    ? await releaseBackup().then(
        () => true,
        (error: unknown) => {
          console.warn("Could not release the pre-restore recovery draft", error);
          return false;
        },
      )
    : true;
  // Only previously committed disk contents belong in history.
  await recordDocumentHistory(filePath, current.savedMarkdown, "pre-restore");
  return {
    status: "restored",
    keptDraft: !!releaseBackup,
    ...(!released && { releasePending: true }),
  };
}
