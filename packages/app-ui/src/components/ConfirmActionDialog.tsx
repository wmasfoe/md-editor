import { Description, Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "@md-editor/i18n";
import { isComposingKeyboardEvent } from "../keyboard";
import { guardConfirmationEnterReturn } from "./confirmation-enter-guard";

export type ConfirmationChoice = "confirm" | "secondary" | "cancel";

export interface ConfirmationState {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly secondaryLabel?: string;
  readonly destructive?: boolean;
}

export interface ConfirmActionDialogProps {
  readonly confirmation: ConfirmationState | null;
  readonly onResolve: (choice: ConfirmationChoice) => void;
}

export function ConfirmActionDialog({ confirmation, onResolve }: ConfirmActionDialogProps) {
  const { t } = useTranslation();
  const confirmButtonClass = confirmation?.destructive
    ? destructiveDialogButtonClassName
    : primaryDialogButtonClassName;

  const open = confirmation !== null;
  const [opening, setOpening] = useState(() => snapshotOpeningFocus(open));
  // Capture the opener before the dialog inerts its original focus tree.
  if (open !== opening.open) setOpening(snapshotOpeningFocus(open));

  const resolveWithEnter = (
    event: KeyboardEvent<HTMLButtonElement>,
    choice: ConfirmationChoice,
  ) => {
    if (
      !opening.opener ||
      event.defaultPrevented ||
      event.key !== "Enter" ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      isComposingKeyboardEvent(event.nativeEvent)
    )
      return;
    event.preventDefault();
    guardConfirmationEnterReturn(event.currentTarget, opening.opener, event.nativeEvent);
    onResolve(choice);
  };

  return (
    <Dialog open={open} onClose={() => onResolve("cancel")} className="relative z-[60]">
      <DialogBackdrop className="fixed inset-0 bg-[rgba(18,16,14,0.18)]" />
      <div className="fixed inset-0 grid place-items-center p-6">
        <DialogPanel
          className="ink-glass-surface ink-pop-in w-[min(420px,100%)] rounded-xl border-0 p-5"
          onKeyDown={(event) => {
            // A held Enter from the opener must not activate the newly focused button.
            if (
              event.key !== "Enter" ||
              !event.repeat ||
              isComposingKeyboardEvent(event.nativeEvent)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <DialogTitle className="m-0 text-[15px] font-semibold leading-[1.4] text-[var(--theme-title)]">
            {confirmation?.title}
          </DialogTitle>
          <Description className="mb-5 mt-2 max-h-[240px] overflow-y-auto whitespace-pre-wrap text-[13px] leading-[1.55] text-[var(--theme-muted)]">
            {confirmation?.description}
          </Description>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={dialogButtonClassName}
              onClick={() => onResolve("cancel")}
              onKeyDown={(event) => resolveWithEnter(event, "cancel")}
              autoFocus={confirmation?.destructive === true}
            >
              {t("common.cancel")}
            </button>
            {confirmation?.secondaryLabel ? (
              <button
                type="button"
                className={dialogButtonClassName}
                onClick={() => onResolve("secondary")}
                onKeyDown={(event) => resolveWithEnter(event, "secondary")}
              >
                {confirmation.secondaryLabel}
              </button>
            ) : null}
            <button
              type="button"
              className={confirmButtonClass}
              onClick={() => onResolve("confirm")}
              onKeyDown={(event) => resolveWithEnter(event, "confirm")}
              autoFocus={confirmation?.destructive !== true}
            >
              {confirmation?.confirmLabel}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

function snapshotOpeningFocus(open: boolean) {
  const active = open && typeof document !== "undefined" ? document.activeElement : null;
  // The restored target can be a tree row or an editor, as well as a button.
  const opener =
    active && active !== document.body && active !== document.documentElement ? active : null;
  return { open, opener };
}

export const dialogButtonClassName =
  "h-8 min-w-[68px] rounded-lg border-0 bg-[var(--theme-control-hover)] px-3 text-[13px] font-medium text-[var(--theme-title)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-control-active)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transform-none";

export const primaryDialogButtonClassName =
  "h-8 min-w-[68px] rounded-lg border-0 bg-[var(--theme-primary-fill)] px-3 text-[13px] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_1px_3px_rgba(0,0,0,0.12)] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)] disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transform-none";

const destructiveDialogButtonClassName =
  "h-8 min-w-[68px] rounded-lg border-0 bg-[var(--theme-danger-bg)] px-3 text-[13px] font-medium text-[var(--theme-danger-text)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--theme-danger-text)] hover:text-white active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-danger-text)] disabled:cursor-not-allowed disabled:opacity-55 motion-reduce:transform-none";
