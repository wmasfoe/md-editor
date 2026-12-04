/**
 * @file McpSelectionAccessDialog.tsx
 * @description 本地 MCP 客户端**读取当前选区**的审批窗口。
 *
 * 这是「显式用户授权」的唯一入口：在用户点「允许」之前，选区文本一个字符都不会离开编辑器。
 * 因此这里只披露**将要分享多少**（文档名 + 字符数），不预览内容 —— 预览内容等于提前披露。
 */

import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useTranslation } from "@md-editor/i18n";
import { dialogButtonClassName, primaryDialogButtonClassName } from "@md-editor/app-ui";
import type { SelectionAccessRequest } from "../../mcp/dialog-broker";

export interface McpSelectionAccessDialogProps {
  /** 待审批请求；null 表示关闭。 */
  readonly request: SelectionAccessRequest | null;
  readonly onAllow: () => void;
  readonly onDeny: () => void;
}

export function McpSelectionAccessDialog({
  request,
  onAllow,
  onDeny,
}: McpSelectionAccessDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={request !== null} onClose={onDeny} className="fixed inset-0 z-[80]">
      <DialogBackdrop className="fixed inset-0 bg-[rgba(20,27,35,0.35)] transition-opacity" />
      <div className="fixed inset-0 grid place-items-center p-4">
        <DialogPanel
          className="w-[min(520px,calc(100vw-2rem))] rounded-xl border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] p-5 shadow-[var(--theme-shadow)]"
          data-testid="mcp-selection-access-dialog"
        >
          <DialogTitle className="m-0 text-[15px] font-medium leading-[1.4] text-[var(--theme-title)]">
            {t("mcp.access.title")}
          </DialogTitle>
          <p className="mb-2 mt-2 text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {t("mcp.access.body", {
              title: request?.documentTitle ?? "",
              count: request?.selectionLength ?? 0,
            })}
          </p>
          <p className="mb-4 text-[12px] leading-[1.5] text-[var(--theme-muted)]">
            {t("mcp.access.scope")}
          </p>
          <div className="flex justify-end gap-2.5">
            <button type="button" className={dialogButtonClassName} onClick={onDeny}>
              {t("mcp.access.deny")}
            </button>
            <button
              type="button"
              className={primaryDialogButtonClassName}
              onClick={onAllow}
              data-testid="mcp-selection-access-allow"
            >
              {t("mcp.access.allow")}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
