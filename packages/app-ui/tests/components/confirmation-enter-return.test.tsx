// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ConfirmActionDialog } from "../../src/components/ConfirmActionDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const enter = { key: "Enter", code: "Enter", bubbles: true, cancelable: true };

it.each(["keyup", "fresh press", "blur", "other target", "IME", "destroy"] as const)(
  "holds the confirming Enter only for the original opener until %s",
  async (interrupt) => {
    const area = document.body.appendChild(document.createElement("div"));
    const root = createRoot(area);
    const opens = vi.fn();
    const resolves = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button
            id="opener"
            onClick={() => {
              opens();
              setOpen(true);
            }}
          >
            Open
          </button>
          <button id="other">Other</button>
          {open && (
            <ConfirmActionDialog
              confirmation={{ title: "Check", description: "Example", confirmLabel: "Proceed" }}
              onResolve={(choice) => {
                resolves(choice);
                setOpen(false);
              }}
            />
          )}
        </>
      );
    }
    const key = (target: HTMLElement, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { ...enter, ...options });
      target.dispatchEvent(event);
      // jsdom has no native button activation for synthetic keyboard events.
      if (!event.defaultPrevented && event.key === "Enter" && !event.isComposing) target.click();
      return event;
    };

    try {
      await act(async () => root.render(<Harness />));
      const opener = area.querySelector<HTMLButtonElement>("#opener")!;
      const other = area.querySelector<HTMLButtonElement>("#other")!;
      await act(async () => {
        opener.focus();
        key(opener);
      });
      const confirm = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Proceed",
      )!;
      await act(async () => {
        confirm.focus();
        key(confirm);
      });
      expect(resolves).toHaveBeenCalledTimes(1);
      expect(resolves).toHaveBeenCalledWith("confirm");
      expect(document.activeElement).toBe(opener);
      await act(async () => {
        key(opener, { repeat: true });
      });
      expect(opens).toHaveBeenCalledTimes(1);

      let interruptedKeyPrevented = false;
      await act(async () => {
        if (interrupt === "keyup") opener.dispatchEvent(new KeyboardEvent("keyup", enter));
        if (interrupt === "blur") window.dispatchEvent(new Event("blur"));
        if (interrupt === "other target") {
          other.focus();
          interruptedKeyPrevented = key(other, { repeat: true }).defaultPrevented;
          opener.focus();
        }
        if (interrupt === "IME")
          interruptedKeyPrevented = key(opener, {
            repeat: true,
            isComposing: true,
          }).defaultPrevented;
        if (interrupt === "destroy") {
          opener.remove();
          await Promise.resolve();
          area.append(opener);
          opener.focus();
        }
        key(opener, { repeat: interrupt !== "fresh press" });
      });
      expect(interruptedKeyPrevented).toBe(false);
      expect(opens).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      area.remove();
      window.dispatchEvent(new Event("pagehide"));
    }
  },
);
