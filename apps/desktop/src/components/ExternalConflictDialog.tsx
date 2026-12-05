/**
 * @file ExternalConflictDialog.tsx
 * @description
 * 外部变更冲突的**本地化差异审阅**窗口。
 *
 * 只在真冲突（草稿与磁盘改动重叠、变更规模过大、磁盘文件消失）时出现。窗口提供三个
 * 明确动作，并且都**不会**静默覆盖磁盘上的新内容：
 * - 载入磁盘版本：丢弃草稿，采用磁盘当前内容；
 * - 保留草稿：关掉审阅，草稿仍在编辑器里，磁盘文件保持不变；
 * - 另存为：把草稿写到新路径，原文件继续保留外部改动。
 */

import { useMemo } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { ExternalConflictReview } from "../app/controller/document-disk-sync";
import { useConflictDiffPreview } from "./use-conflict-diff-preview";

export type ExternalConflictChoice = "load-disk" | "keep-draft" | "save-as";

export interface ExternalConflictDialogProps {
  readonly review: ExternalConflictReview | null;
  readonly onChoose: (choice: ExternalConflictChoice) => void;
}

export function ExternalConflictDialog({ review, onChoose }: ExternalConflictDialogProps) {
  const { t } = useTranslation();
  const fileName = review ? basename(review.filePath) : "";
  const description =
    review?.reason === "disk-missing"
      ? t("externalConflict.missingDescription", { name: fileName })
      : review?.reason === "disk-unknown"
        ? t("externalConflict.unknownDescription", { name: fileName })
        : t("externalConflict.description", { name: fileName });
  // 预览输入按审阅对象记忆：`DesktopModals` 的任何一次重渲染都不会重算差异。
  const previewInput = useMemo(
    () =>
      review?.disk
        ? {
            filePath: review.filePath,
            documentGeneration: review.documentGeneration,
            diskMarkdown: review.disk.markdown,
            draftMarkdown: review.draftMarkdown,
          }
        : null,
    [review],
  );
  const preview = useConflictDiffPreview(previewInput);

  return (
    <Dialog
      open={review !== null}
      onClose={() => onChoose("keep-draft")}
      className="fixed inset-0 z-[70]"
    >
      <DialogBackdrop className="fixed inset-0 bg-[rgba(20,27,35,0.35)] transition-opacity" />
      <div className="fixed inset-0 grid place-items-center p-4">
        <DialogPanel className="w-[min(720px,calc(100vw-2rem))] rounded-xl border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] p-5 shadow-[var(--theme-shadow)]">
          <DialogTitle className="m-0 text-[15px] font-medium leading-[1.4] text-[var(--theme-title)]">
            {t("externalConflict.title")}
          </DialogTitle>
          <p className="mb-3 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {description}
          </p>

          {review?.disk ? (
            <div className="mb-4">
              <div className="mb-1 text-[12px] font-medium text-[var(--theme-muted)]">
                {t("externalConflict.diffTitle")}
              </div>
              <div
                className="max-h-[46vh] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] py-1 font-mono text-[12px] leading-[1.5]"
                data-preview-status={preview.status}
              >
                {preview.status === "ready" ? (
                  <>
                    {preview.preview.lines.map((line, index) => (
                      <div
                        key={`${index}-${line.type}`}
                        className={diffLineClassName(line.type)}
                        data-diff-kind={line.type}
                      >
                        <span className="mr-2 inline-block w-3 select-none opacity-60">
                          {line.type === "added" ? "+" : line.type === "removed" ? "−" : " "}
                        </span>
                        {line.text ?? " "}
                      </div>
                    ))}
                    {preview.preview.hiddenChangedLines > 0 ? (
                      <div className="px-2 py-1 text-[12px] text-[var(--theme-muted)]">
                        {t("externalConflict.truncated", {
                          count: preview.preview.hiddenChangedLines,
                        })}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="px-2 py-2 text-[12px] text-[var(--theme-muted)]">
                    {preview.status === "too-large"
                      ? t("externalConflict.previewTooLarge", {
                          diskLines: preview.diskLines,
                          draftLines: preview.draftLines,
                        })
                      : preview.status === "failed"
                        ? t("externalConflict.previewUnavailable")
                        : t("externalConflict.previewPending")}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={dialogButtonClassName}
              onClick={() => onChoose("load-disk")}
              disabled={!review?.disk}
            >
              {t("externalConflict.loadDisk")}
            </button>
            <button
              type="button"
              className={dialogButtonClassName}
              onClick={() => onChoose("keep-draft")}
            >
              {t("externalConflict.keepDraft")}
            </button>
            <button
              type="button"
              className={primaryDialogButtonClassName}
              onClick={() => onChoose("save-as")}
            >
              {t("externalConflict.saveAs")}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

function diffLineClassName(kind: "added" | "removed" | "unchanged"): string {
  const base = "whitespace-pre-wrap break-words px-2 text-[var(--theme-text)]";
  if (kind === "added")
    return `${base} bg-[color-mix(in_srgb,var(--theme-primary-fill)_12%,transparent)]`;
  if (kind === "removed") {
    return `${base} bg-[color-mix(in_srgb,var(--theme-danger-text)_12%,transparent)]`;
  }
  return base;
}

function basename(filePath: string): string {
  const segments = filePath.split(/[\\/]/u);
  return segments[segments.length - 1] || filePath;
}
