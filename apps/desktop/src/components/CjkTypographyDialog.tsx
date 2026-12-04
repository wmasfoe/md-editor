/**
 * @file CjkTypographyDialog.tsx
 * @description 中文排版规范化的**确认前预览**窗口。
 *
 * 设计取舍：
 * - 只展示**选区**范围内的 before/after 行级 diff（用户选了什么就预览什么），
 *   不把整篇文档摊开；差异行数有上限，超出部分只提示数量。
 * - 「应用」不是在对话框里直接改文档：确认仍然走宿主的 `applyCjkTypography`，
 *   由它校验文档版本与选区原文后才单事务落地（过期则什么都不做）。
 */

import { useMemo } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { CjkTypographyPlan } from "@md-editor/editor";
import { computeLineDiff } from "./history/line-diff";

export interface CjkTypographyDialogProps {
  /** 待确认计划；null 表示关闭。 */
  readonly plan: CjkTypographyPlan | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/** 预览最多渲染的 diff 行数：选区可能很大，逐行渲染没有额外信息量。 */
const MAX_PREVIEW_LINES = 200;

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
  const diff = useMemo(() => (plan ? computeLineDiff(plan.original, plan.updated) : null), [plan]);
  const shownLines = diff ? diff.lines.slice(0, MAX_PREVIEW_LINES) : [];
  const hiddenCount = diff ? diff.lines.length - shownLines.length : 0;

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
          <p className="mb-3 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {t("cjkTypography.summary", {
              spacing: plan?.spacingCount ?? 0,
              punctuation: plan?.punctuationCount ?? 0,
            })}
          </p>

          <div className="mb-4">
            <div className="mb-1 text-[12px] font-medium text-[var(--theme-muted)]">
              {t("cjkTypography.previewTitle")}
            </div>
            <div className="max-h-[46vh] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] py-1 font-mono text-[12px] leading-[1.5]">
              {shownLines.map((line, index) => (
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
              {hiddenCount > 0 ? (
                <div className="px-2 py-1 text-[12px] text-[var(--theme-muted)]">
                  {t("cjkTypography.truncated", { count: hiddenCount })}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex justify-end gap-2.5">
            <button type="button" className={dialogButtonClassName} onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className={primaryDialogButtonClassName}
              onClick={onConfirm}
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
