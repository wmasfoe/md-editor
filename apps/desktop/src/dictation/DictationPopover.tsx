/**
 * @fileoverview Small native-style popover anchored to the title-bar mic button.
 * Contains language choice, the body long-press switch, permission status and a
 * retry action. Opening only queries permissions (`requestAccess: false`); the
 * switch or Retry is the explicit user request for system access.
 */
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { DictationLocale, DictationPermissionStatus, DictationErrorCode } from "./types.ts";
import { dictationNeedsRetry, dictationPermissionCopy } from "./messages.ts";

export type DictationPopoverCloseReason = "escape" | "outside" | "trigger";

export interface DictationPopoverProps {
  readonly open: boolean;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly locale: DictationLocale;
  readonly enabled: boolean;
  readonly permissionStatus: DictationPermissionStatus;
  readonly permissionErrorCode: DictationErrorCode | null;
  readonly permissionNotice: "ready" | null;
  readonly permissionRequested: boolean;
  readonly enablePending: boolean;
  readonly onSelectLocale: (locale: DictationLocale) => void;
  readonly onToggleEnabled: (enabled: boolean) => void;
  /** Explicit authorization action used by both "Allow dictation" and Retry. */
  readonly onRequestAccess: () => void;
  readonly onClose: (reason: DictationPopoverCloseReason) => void;
}

export function DictationPopover({
  open,
  triggerRef,
  locale,
  enabled,
  permissionStatus,
  permissionErrorCode,
  permissionNotice,
  permissionRequested,
  enablePending,
  onSelectLocale,
  onToggleEnabled,
  onRequestAccess,
  onClose,
}: DictationPopoverProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    panel?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onClose("outside");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose("escape");
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, triggerRef]);

  if (!open) return null;

  const statusText = dictationPermissionCopy(
    permissionStatus,
    permissionErrorCode,
    permissionRequested,
  );
  const showRetry = dictationNeedsRetry(permissionStatus, permissionRequested);
  const showAllow =
    !permissionRequested && permissionStatus !== "ready" && permissionStatus !== "checking";
  // Steady ready state needs no repeated copy: only the pre-request
  // explanation, checking, explicit authorization feedback, actionable problems
  // and transient readiness show.
  const showStatus = permissionStatus !== "ready" || permissionNotice === "ready";
  const permissionTone = showRetry ? "problem" : "info";
  const enabledShown = enabled || enablePending;

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusables = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), select:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => !element.hasAttribute("hidden"));
    if (focusables.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === panel || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={panelRef}
      id="dictation-popover"
      data-testid="dictation-popover"
      role="dialog"
      aria-modal="false"
      aria-labelledby="dictation-popover-title"
      aria-describedby="dictation-popover-description"
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
      className="ink-glass-surface ink-pop-in absolute top-full right-0 z-[75] mt-1.5 w-[min(304px,calc(100vw-32px))] origin-top-right rounded-xl border-0 p-3 text-[var(--theme-text)] outline-none"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="dictation-popover-title"
          className="m-0 text-[13px] font-medium leading-5 text-[var(--theme-title)]"
        >
          {t("editor.dictation.popoverTitle")}
        </h2>
        <p
          id="dictation-popover-description"
          className="m-0 text-[12px] leading-[1.5] text-[var(--theme-muted)]"
        >
          {t("editor.dictation.popoverSubtitle")}
        </p>
      </div>

      <div className="mt-3 flex flex-col gap-1">
        <label
          htmlFor="dictation-language"
          className="text-[11.5px] leading-4 text-[var(--theme-muted)]"
        >
          {t("editor.dictation.languageLabel")}
        </label>
        <select
          id="dictation-language"
          data-testid="dictation-language"
          value={locale}
          onChange={(event) => onSelectLocale(event.target.value as DictationLocale)}
          className="h-8 w-full rounded-lg border-0 bg-[var(--theme-control-hover)] px-2 text-[13px] leading-none text-[var(--theme-control-text)] outline-none transition-colors duration-120 ease-out hover:bg-[var(--theme-control-active)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
        >
          <option value="zh-CN">{t("editor.dictation.languageZh")}</option>
          <option value="en-US">{t("editor.dictation.languageEn")}</option>
        </select>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-5 text-[var(--theme-title)]">
            {t("editor.dictation.bodyLongPressLabel")}
          </div>
          <p className="m-0 mt-0.5 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]">
            {t("editor.dictation.bodyLongPressDescription")}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          data-testid="dictation-enabled-toggle"
          aria-checked={enabledShown}
          aria-label={t("editor.dictation.bodyLongPressLabel")}
          aria-busy={enablePending || undefined}
          onClick={() => onToggleEnabled(!enabledShown)}
          className={`relative h-5 w-9 shrink-0 rounded-full border-0 p-0 transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none ${
            enabledShown ? "bg-[var(--theme-primary)]" : "bg-[var(--theme-control-active)]"
          }`}
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-0.5 left-0.5 size-4 rounded-full bg-[var(--theme-surface)] shadow-[0_1px_2px_var(--theme-glass-outer)] transition-transform duration-150 ease-out motion-reduce:transition-none ${
              enabledShown ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {showStatus ? (
        <div className="mt-3 flex items-start justify-between gap-2">
          <p
            data-testid="dictation-permission-status"
            role="status"
            data-tone={permissionTone}
            className={`m-0 min-w-0 flex-1 text-[11.5px] leading-[1.5] ${
              // 正常提示（首次授权说明 / 检查中 / 短暂就绪）与上方操作说明同色，
              // 保证深色面板下 ≥4.5:1；只有异常态才降一阶并保留重试入口。
              permissionTone === "problem"
                ? "text-[var(--theme-control-subtle)]"
                : "text-[var(--theme-muted)]"
            }`}
          >
            {statusText}
          </p>
          {showAllow ? (
            <button
              type="button"
              data-testid="dictation-allow"
              onClick={onRequestAccess}
              className="h-7 shrink-0 rounded-lg border-0 bg-transparent px-2 text-[12px] font-medium leading-none text-[var(--theme-primary)] transition-[background-color,transform] duration-120 ease-out hover:bg-[var(--theme-primary-soft)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
            >
              {t("editor.dictation.allow")}
            </button>
          ) : null}
          {showRetry ? (
            <button
              type="button"
              data-testid="dictation-retry"
              onClick={onRequestAccess}
              className="h-7 shrink-0 rounded-lg border-0 bg-transparent px-2 text-[12px] font-medium leading-none text-[var(--theme-primary)] transition-[background-color,transform] duration-120 ease-out hover:bg-[var(--theme-primary-soft)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
            >
              {t("editor.dictation.retry")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
