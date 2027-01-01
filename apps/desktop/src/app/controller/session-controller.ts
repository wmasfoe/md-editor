import {
  createHistoryStore,
  calculateContentHash,
  HistoryCommitOutcomeUnknownError,
  type HistorySnapshotTrigger,
  type HistoryStore,
} from "@md-editor/file-system";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { t } from "@md-editor/i18n";
import { useToastStore } from "../stores/toast-store";
import { createDesktopHistoryStorageAdapter } from "../../desktop/session-adapter.ts";
import { runtime } from "../runtime/editor-runtime.ts";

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

/**
 * 将当前文档回滚到指定历史快照
 */
export async function revertToHistorySnapshot(
  filePath: string,
  snapshotId: string,
  ports: CodeMirrorEditorPorts,
): Promise<boolean> {
  const document = runtime.document;
  const current = document.getSnapshot();
  const signal = document.getEditSignal?.();
  if (current.filePath !== filePath || signal?.aborted || ports.isReadOnly?.()) return false;
  const content = await historyStore.loadSnapshotContent(filePath, snapshotId);
  if (
    content === null ||
    signal?.aborted ||
    document.getEditSignal?.() !== signal ||
    document.getSnapshot().filePath !== filePath
  )
    return false;
  const submission = ports.applyExternalEdit({
    operationId: `history:${crypto.randomUUID()}`,
    expectedGeneration: current.documentGeneration,
    expectedContentRevision: current.contentRevision,
    markdown: content,
    selection: "preserve-offset-clamped",
    ...(signal ? { signal } : {}),
  });
  const result = submission.status === "queued-composition" ? await submission.settled : submission;
  if (result.status !== "applied") return false;
  // Preserve the original only after a confirmed commit. A refused operation adds no history.
  await recordDocumentHistory(filePath, current.savedMarkdown, "pre-restore");
  return true;
}
