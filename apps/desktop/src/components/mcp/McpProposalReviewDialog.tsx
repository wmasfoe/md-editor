/**
 * @file McpProposalReviewDialog.tsx
 * @description 本地 MCP 客户端提交替换后的**评审窗口**：差异预览 + 接受 / 放弃。
 *
 * 与中文排版预览同一形态（只渲染选区范围的 before/after 行级 diff）：
 * - 这个窗口本身就是「评审前不落地」的可见证据，关闭/放弃都不改文档；
 * - 「接受」不在对话框里直接改文本，而是交回宿主，由编辑器端口复核文档版本、
 *   范围与选中原文后单事务落地（一次撤销即可回退）。
 *
 * 预览是异步算的（`proposal-preview.ts`：原生 diff 跑在 UI 线程外），并且**只在预览
 * 真的能忠实呈现提议时才允许接受**：加载中、算不出、或超出有界预览能力时，「接受」按钮
 * 保持禁用，用户仍然可以随时放弃。差异按差异块分页，200 行之后的改动不会被藏起来。
 */

import { useEffect, useState } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { SelectionReplacementReviewRequest } from "../../mcp/dialog-broker";
import { computeProposalPreview, type ProposalPreview } from "../../mcp/proposal-preview";

export interface McpProposalReviewDialogProps {
  /** 待评审提议；null 表示关闭。 */
  readonly request: SelectionReplacementReviewRequest | null;
  readonly onAccept: () => void;
  readonly onDiscard: () => void;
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

export function McpProposalReviewDialog({
  request,
  onAccept,
  onDiscard,
}: McpProposalReviewDialogProps) {
  const { t } = useTranslation();
  // null = 预览还没算好。
  const [preview, setPreview] = useState<ProposalPreview | null>(null);
  const [pageIndex, setPageIndex] = useState(0);

  useEffect(() => {
    setPageIndex(0);
    setPreview(null);
    if (!request) return;
    let active = true;
    // 迟到的结果必须丢掉：换了一个提议之后，旧预览不能再决定新提议「能不能接受」。
    void computeProposalPreview({ original: request.original, replacement: request.replacement })
      .catch((): ProposalPreview => ({ status: "failed" }))
      .then((result) => {
        if (active) setPreview(result);
      });
    return () => {
      active = false;
    };
  }, [request]);

  const ready = preview?.status === "ready" ? preview : null;
  // 页数在预览重新计算时可能变少：夹住页码，不让「接受」因为一个越界 index 被误禁用。
  const pageTotal = ready?.pages.length ?? 0;
  const activeIndex = pageTotal === 0 ? 0 : Math.min(pageIndex, pageTotal - 1);
  const page = pageTotal === 0 ? null : (ready?.pages[activeIndex] ?? null);
  const canAccept = page !== null;

  return (
    <Dialog open={request !== null} onClose={onDiscard} className="fixed inset-0 z-[80]">
      <DialogBackdrop className="fixed inset-0 bg-[rgba(20,27,35,0.35)] transition-opacity" />
      <div className="fixed inset-0 grid place-items-center p-4">
        <DialogPanel
          className="w-[min(680px,calc(100vw-2rem))] rounded-xl border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] p-5 shadow-[var(--theme-shadow)]"
          data-testid="mcp-proposal-dialog"
        >
          <DialogTitle className="m-0 text-[15px] font-medium leading-[1.4] text-[var(--theme-title)]">
            {t("mcp.review.title")}
          </DialogTitle>
          <p className="mb-2 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {t("mcp.review.body", { title: request?.documentTitle ?? "" })}
          </p>
          <div className="mb-3 text-[12px] font-medium text-[var(--theme-muted)]">
            {t("mcp.review.previewTitle")}
          </div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--theme-muted)]">
            {page ? (
              <>
                <span>
                  {t("mcp.review.changeSummary", {
                    additions: ready?.additions ?? 0,
                    deletions: ready?.deletions ?? 0,
                  })}
                </span>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    className={dialogButtonClassName}
                    onClick={() => setPageIndex(Math.max(0, activeIndex - 1))}
                    disabled={activeIndex === 0}
                  >
                    {t("mcp.review.previous")}
                  </button>
                  <span data-testid="mcp-proposal-page">
                    {t("mcp.review.pageRange", {
                      from: page.startLine,
                      to: page.endLine,
                      total: ready?.totalLines ?? 0,
                    })}
                  </span>
                  <button
                    type="button"
                    className={dialogButtonClassName}
                    onClick={() => setPageIndex(Math.min(pageTotal - 1, activeIndex + 1))}
                    disabled={activeIndex >= pageTotal - 1}
                  >
                    {t("mcp.review.next")}
                  </button>
                </span>
              </>
            ) : null}
          </div>
          <div className="mb-4 max-h-[46vh] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] py-1 font-mono text-[12px] leading-[1.5]">
            {page ? (
              page.lines.map((line, index) => (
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
              ))
            ) : (
              <div className="px-2 py-1 text-[12px] text-[var(--theme-muted)]">
                {preview?.status === "too-large"
                  ? t("mcp.review.previewTooLarge")
                  : preview?.status === "failed"
                    ? t("mcp.review.previewFailed")
                    : t("mcp.review.previewLoading")}
              </div>
            )}
          </div>
          <p className="mb-4 text-[12px] leading-[1.5] text-[var(--theme-muted)]">
            {t("mcp.review.undoHint")}
          </p>
          <div className="flex justify-end gap-2.5">
            <button type="button" className={dialogButtonClassName} onClick={onDiscard}>
              {t("mcp.review.discard")}
            </button>
            <button
              type="button"
              className={primaryDialogButtonClassName}
              onClick={onAccept}
              disabled={!canAccept}
              data-testid="mcp-proposal-accept"
            >
              {t("mcp.review.accept")}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
