/**
 * @file LocalDataCleanupBar.tsx
 * @description 本地 AI 卡片关闭态的「清理本地数据」条：内缩发丝线分隔 + 危险确认框 + 平滑收起。
 */

import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@md-editor/i18n";
import {
  ConfirmActionDialog,
  type ConfirmationChoice,
  type ConfirmationState,
} from "@md-editor/app-ui";
import {
  settingsDangerTextButtonClassName,
  settingsRowDividerClassName,
} from "@md-editor/app-ui/settings";
import type { LocalAiDataSummary } from "../../app/ai/local-ai-data-summary";
import { formatByteSize } from "./settingsUtils";
import { CollapsibleReveal } from "./CollapsibleReveal";

export interface LocalDataCleanupBarProps {
  readonly open: boolean;
  readonly summary: LocalAiDataSummary;
  readonly isClearing?: boolean;
  readonly onClear: () => Promise<void> | void;
}

export function LocalDataCleanupBar({
  open,
  summary,
  isClearing = false,
  onClear,
}: LocalDataCleanupBarProps) {
  const { t } = useTranslation();
  const [showConfirm, setShowConfirm] = useState(false);
  const hasKnownSize = summary.hasKnownSize && summary.sizeBytes > 0;
  const sizeLabel = hasKnownSize ? formatByteSize(summary.sizeBytes) : "";

  const confirmation: ConfirmationState | null = showConfirm
    ? {
        title: t("settings.ai.clearLocalDataConfirmTitle"),
        description: hasKnownSize
          ? t("settings.ai.clearLocalDataConfirmDesc", { size: sizeLabel })
          : t("settings.ai.clearLocalDataConfirmDescUnknown"),
        confirmLabel: t("settings.ai.clearLocalDataConfirmAction"),
        destructive: true,
      }
    : null;

  const resolveConfirmation = (choice: ConfirmationChoice) => {
    setShowConfirm(false);
    if (choice === "confirm" && !isClearing) {
      void onClear();
    }
  };

  return (
    <>
      <CollapsibleReveal
        open={open}
        className={settingsRowDividerClassName}
        testId="local-ai-data-cleanup-reveal"
      >
        <div
          className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2.5"
          data-testid="local-ai-data-cleanup"
        >
          <span className="m-0 min-w-0 flex-1 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]">
            {hasKnownSize
              ? t("settings.ai.localDataSaved", { size: sizeLabel })
              : t("settings.ai.localDataSavedUnknownSize")}
          </span>
          <button
            type="button"
            className={settingsDangerTextButtonClassName}
            onClick={() => setShowConfirm(true)}
            disabled={isClearing}
          >
            {t("settings.ai.clearLocalData")}
          </button>
        </div>
      </CollapsibleReveal>
      {confirmation
        ? createPortal(
            <ConfirmActionDialog confirmation={confirmation} onResolve={resolveConfirmation} />,
            document.body,
          )
        : null}
    </>
  );
}
