import { cx } from "../../lib/cx";

export interface ContextMenuItemProps {
  readonly children: React.ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export function ContextMenuItem({
  children,
  danger = false,
  disabled = false,
  onClick,
}: ContextMenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      className={cx(
        "flex h-8 w-full cursor-pointer select-none items-center rounded-lg border-0 bg-transparent px-2.5 py-1 text-left text-[13px] leading-[1.35] text-[var(--theme-control-text)] transition-[background-color,color,transform] duration-100 hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-[0.98] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)] focus-visible:outline-none motion-reduce:transition-none",
        danger &&
          "text-[var(--theme-danger-text)] hover:bg-[var(--theme-danger-bg)] hover:text-[var(--theme-danger-text)]",
        disabled && "pointer-events-none opacity-50",
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
