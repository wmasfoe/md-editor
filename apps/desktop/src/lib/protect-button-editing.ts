import type { KeyboardEvent } from "react";
import { isComposingKeyboardEvent } from "./keyboard";

/** Prevent browser editing defaults from reaching a selection behind a focused button. */
export function protectButtonEditing(event: KeyboardEvent<HTMLElement>): void {
  const target = event.target;
  if (
    !(target instanceof HTMLButtonElement) ||
    target.ownerDocument.activeElement !== target ||
    isComposingKeyboardEvent(event.nativeEvent) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.getModifierState("AltGraph")
  ) {
    return;
  }
  if (
    event.key === "Backspace" ||
    event.key === "Delete" ||
    (event.key !== " " && Array.from(event.key).length === 1)
  ) {
    event.preventDefault();
  }
}
