/**
 * @file CjkTypographyDialog.tsx
 * @description 中文排版规范化的**确认前预览**窗口。
 *
 * 设计取舍：
 * - 只展示**选区**范围内的 before/after hunk（用户选了什么就预览什么），不把整篇文档摊开；
 * - hunk 由计划的 `edits` 直接推导（见 `cjk-typography-preview.ts`），改动落在第 250 行也看得见；
 * - 行数按页渲染（每页有上限），改动再多也能逐页看完，不做「只显示前 N 行」的截断；
 * - 预览无法如实生成时禁用「应用」并说明原因，绝不让人「没看见就改文档」；
 * - 「应用」不是在对话框里直接改文档：确认仍然走宿主的 `applyCjkTypography`，
 *   由它校验文档版本与选区原文后才单事务落地（过期则什么都不做）。
 */

import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { CjkTypographyPlan } from "@md-editor/editor";
import {
  buildCjkTypographyPreview,
  cjkTypographyPreviewPageCount,
  readCjkTypographyPreviewPage,
} from "../app/typography/cjk-typography-preview";

export interface CjkTypographyDialogProps {
  /** 待确认计划；null 表示关闭。 */
  readonly plan: CjkTypographyPlan | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function diffLineClassName(kind: "added" | "removed" | "unchanged"): string {
  switch (kind) {
    case "added":
      return "px-2 text-emerald-700 dark:text-emerald-300 bg-emerald-500/10";
    case "removed":
      return "px-2 text-rose-700 dark:text-rose-300 bg-rose-500/10";
    default:
      return "px-2 text-[var(--theme-text)]";
  }
}

export function CjkTypographyDialog({ plan, onCancel, onConfirm }: CjkTypographyDialogProps) {
  const { t } = useTranslation();
  const preview = useMemo(() => (plan ? buildCjkTypographyPreview(plan) : null), [plan]);
  const pageCount = preview ? cjkTypographyPreviewPageCount(preview) : 1;
  const [pageIndex, setPageIndex] = useState(0);
  // 新计划从第一页开始看：上一份计划翻到的页码对这份没有意义。
  useEffect(() => setPageIndex(0), [plan]);
  const page = preview ? readCjkTypographyPreviewPage(preview, pageIndex) : null;
  const canApply = preview !== null;

  return (
    <Dialog open={plan !== null} onClose={onCancel} className="fixed inset-0 z-[70]">
      <DialogBackdrop className="fixed inset-0 bg-[rgba(20,27,35,0.35)] transition-opacity" />
      <div className="fixed inset-0 grid place-items-center p-4">
        <DialogPanel
          className="w-[min(680px,calc(100vw-2rem))] rounded-xl border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] p-5 shadow-[var(--theme-shadow)]"
          data-testid="cjk-typography-dialog"
        >
          <DialogTitle className="m-0 text-[15px] font-medium leading-[1.4] text-[var(--theme-title)]">
            {t("cjkTypography.title")}
          </DialogTitle>
          <p
            className="mb-3 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]"
            data-testid="cjk-typography-summary"
          >
            {t("cjkTypography.summary", {
              spacing: plan?.spacingCount ?? 0,
              punctuation: plan?.punctuationCount ?? 0,
            })}
          </p>

          <div className="mb-4">
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <span className="text-[12px] font-medium text-[var(--theme-muted)]">
                {t("cjkTypography.previewTitle")}
              </span>
              {preview ? (
                <span
                  className="text-[12px] text-[var(--theme-muted)]"
                  data-testid="cjk-typography-changed-lines"
                >
                  {t("cjkTypography.previewChangedLines", { count: preview.changedLineCount })}
                </span>
              ) : null}
            </div>
            {page ? (
              <div className="max-h-[46vh] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] py-1 font-mono text-[12px] leading-[1.5]">
                {page.rows.map((line, index) => (
                  <div
                    key={`${page.pageIndex}-${index}-${line.kind}`}
                    className={diffLineClassName(line.kind)}
                    data-diff-kind={line.kind}
                  >
                    <span className="mr-2 inline-block w-3 select-none opacity-60">
                      {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                    </span>
                    {line.text ?? " "}
                  </div>
                ))}
              </div>
            ) : (
              <p
                className="m-0 rounded-lg border border-[var(--theme-border)] px-3 py-2 text-[12px] leading-[1.55] text-[var(--theme-muted)]"
                data-testid="cjk-typography-preview-unavailable"
              >
                {t("cjkTypography.previewUnavailable")}
              </p>
            )}
            {pageCount > 1 ? (
              <div className="mt-2 flex items-center justify-end gap-2 text-[12px] text-[var(--theme-muted)]">
                <button
                  type="button"
                  className={dialogButtonClassName}
                  onClick={() => setPageIndex((current) => Math.max(0, current - 1))}
                  disabled={pageIndex === 0}
                  data-testid="cjk-typography-previous-page"
                >
                  {t("cjkTypography.previousPage")}
                </button>
                <span data-testid="cjk-typography-page-label">
                  {t("cjkTypography.pageLabel", {
                    page: (page?.pageIndex ?? 0) + 1,
                    pages: pageCount,
                  })}
                </span>
                <button
                  type="button"
                  className={dialogButtonClassName}
                  onClick={() => setPageIndex((current) => Math.min(pageCount - 1, current + 1))}
                  disabled={pageIndex >= pageCount - 1}
                  data-testid="cjk-typography-next-page"
                >
                  {t("cjkTypography.nextPage")}
                </button>
              </div>
            ) : null}
          </div>

          <div className="flex justify-end gap-2.5">
            <button type="button" className={dialogButtonClassName} onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className={primaryDialogButtonClassName}
              onClick={onConfirm}
              disabled={!canApply}
              data-testid="cjk-typography-apply"
            >
              {t("cjkTypography.apply")}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
