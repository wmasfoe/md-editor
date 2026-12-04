/**
 * @file McpProposalReviewDialog.tsx
 * @description 本地 MCP 客户端提交替换后的**评审窗口**：差异预览 + 接受 / 放弃。
 *
 * 与中文排版预览同一形态（只渲染选区范围的 before/after 行级 diff）：
 * - 这个窗口本身就是「评审前不落地」的可见证据，关闭/放弃都不改文档；
 * - 「接受」不在对话框里直接改文本，而是交回宿主，由编辑器端口复核文档版本、
 *   范围与选中原文后单事务落地（一次撤销即可回退）。
 */

import { useMemo } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { SelectionReplacementReviewRequest } from "../../mcp/dialog-broker";
import { computeLineDiff } from "../history/line-diff";

export interface McpProposalReviewDialogProps {
  /** 待评审提议；null 表示关闭。 */
  readonly request: SelectionReplacementReviewRequest | null;
  readonly onAccept: () => void;
  readonly onDiscard: () => void;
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

export function McpProposalReviewDialog({
  request,
  onAccept,
  onDiscard,
}: McpProposalReviewDialogProps) {
  const { t } = useTranslation();
  const diff = useMemo(
    () => (request ? computeLineDiff(request.original, request.replacement) : null),
    [request],
  );
  const shownLines = diff ? diff.lines.slice(0, MAX_PREVIEW_LINES) : [];
  const hiddenCount = diff ? diff.lines.length - shownLines.length : 0;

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
          <div className="mb-4 max-h-[46vh] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] py-1 font-mono text-[12px] leading-[1.5]">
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
                {t("mcp.review.truncated", { count: hiddenCount })}
              </div>
            ) : null}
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
