"use client";

import { CheckIcon } from "@heroicons/react/24/outline";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import styles from "./site-dropdown.module.css";

const OPEN_EVENT = "inkpoint:open-dropdown";
const POINTER_FOCUS_TARGET =
  'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, label, [tabindex], [contenteditable]:not([contenteditable="false"])';

type SiteDropdownItem = { label: string; detail?: ReactNode; separator?: boolean } & (
  | { checked: boolean; onSelect: () => void }
  | { href: string; download?: string; target?: "_blank" }
);

interface SiteDropdownProps {
  label: string;
  menuLabel?: string;
  title?: string;
  trigger: ReactNode;
  triggerClassName: string;
  className?: string;
  items: readonly SiteDropdownItem[];
}

/** Shared by site preferences and the changelog's direct download links. */
export function SiteDropdown({
  label,
  menuLabel = label,
  title,
  trigger,
  triggerClassName,
  className,
  items,
}: SiteDropdownProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const initialIndex = useRef(0);
  const openingByPointer = useRef(false);

  function focusTrigger() {
    button.current?.focus({ preventScroll: true });
  }

  function closeAndFocus() {
    setOpen(false);
    focusTrigger();
  }

  function openMenu(index: number, pointer = false) {
    // The event closes other instances without returning focus to their triggers.
    document.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
    initialIndex.current = index;
    openingByPointer.current = pointer;
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const rows = menu.current?.querySelectorAll<HTMLElement>("[data-dropdown-item]");
    rows?.[initialIndex.current]?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleOpen(event: Event) {
      if ((event as CustomEvent<string>).detail !== id) setOpen(false);
    }
    function handleOutsidePointer(event: PointerEvent) {
      if (!(event.target instanceof Node) || wrapper.current?.contains(event.target)) return;
      setOpen(false);
      // Let outside controls handle focus, including links that move focus by navigating.
      if (event.target instanceof Element && event.target.closest(POINTER_FOCUS_TARGET)) return;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          button.current?.focus({ preventScroll: true });
      });
    }
    document.addEventListener(OPEN_EVENT, handleOpen);
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    return () => {
      document.removeEventListener(OPEN_EVENT, handleOpen);
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
    };
  }, [id, open]);

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-dropdown-item]"),
    );
    const index = rows.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeAndFocus();
        return;
      case "ArrowDown":
        event.preventDefault();
        rows[(index + 1) % rows.length]?.focus();
        return;
      case "ArrowUp":
        event.preventDefault();
        rows[(index - 1 + rows.length) % rows.length]?.focus();
        return;
      case "Home":
        event.preventDefault();
        rows[0]?.focus();
        return;
      case "End":
        event.preventDefault();
        rows.at(-1)?.focus();
        return;
      case " ":
        // Links activate with Enter natively but need Space handling in an ARIA menu.
        if (document.activeElement instanceof HTMLAnchorElement) {
          event.preventDefault();
          document.activeElement.click();
        }
        return;
    }
  }

  function renderItem(item: SiteDropdownItem) {
    const row = {
      className: styles.item,
      tabIndex: -1,
      "data-dropdown-item": "",
      "data-separated": item.separator || undefined,
    } as const;
    return "href" in item ? (
      <a
        key={item.href}
        {...row}
        role="menuitem"
        href={item.href}
        download={item.download}
        target={item.target}
        rel={item.target ? "noreferrer" : undefined}
        onClick={closeAndFocus}
      >
        <span>{item.label}</span>
        {item.detail && <span className={styles.detail}>{item.detail}</span>}
      </a>
    ) : (
      <button
        key={item.label}
        {...row}
        type="button"
        role="menuitemradio"
        aria-checked={item.checked}
        onClick={() => {
          closeAndFocus();
          item.onSelect();
        }}
      >
        <span>{item.label}</span>
        {item.checked && <CheckIcon className={styles.check} aria-hidden />}
      </button>
    );
  }

  return (
    <div className={className ? `${styles.wrap} ${className}` : styles.wrap} ref={wrapper}>
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onMouseDown={(event) => {
          // Keep focus in the menu until the open trigger's click closes it.
          if (open) event.preventDefault();
        }}
        onClick={(event) => {
          if (open) closeAndFocus();
          else
            openMenu(
              Math.max(
                0,
                items.findIndex((item) => "checked" in item && item.checked),
              ),
              event.detail > 0,
            );
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          openMenu(event.key === "ArrowDown" ? 0 : items.length - 1);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={id}
          ref={menu}
          className={styles.menu}
          role="menu"
          aria-label={menuLabel}
          data-pointer-open={openingByPointer.current || undefined}
          onKeyDown={handleMenuKeyDown}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
              setOpen(false);
          }}
        >
          {title && (
            <p className={styles.title} role="presentation">
              {title}
            </p>
          )}
          {items.map(renderItem)}
        </div>
      )}
    </div>
  );
}
