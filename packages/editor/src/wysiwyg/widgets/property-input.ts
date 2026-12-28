import type { PropertyEditResult } from "../editing/property-editing.ts";

export interface PropertyInputOptions {
  readonly label: string;
  readonly value: string;
  readonly emptyValue: string;
  readonly saveLabel: string;
  readonly cancelLabel: string;
  readonly errors: Readonly<Record<"invalid" | "stale" | "unavailable", string>>;
  readonly beginEdit: () => ((input: string) => PropertyEditResult) | null;
}

let inputCount = 0;

/** Navigate only within the active panel, then return to the editor at either end. */
export function handlePropertyPanelTab(
  event: KeyboardEvent,
  panel: HTMLElement | null,
  focusEditor: () => void,
  leadingControl?: HTMLElement,
): boolean {
  if (event.key !== "Tab") return false;
  event.preventDefault();
  event.stopPropagation();
  const controls = leadingControl ? [leadingControl] : [];
  if (panel) {
    controls.push(
      ...[...panel.querySelectorAll<HTMLElement>("button, input")].filter(
        (control) => !control.closest("[hidden]"),
      ),
    );
  }
  const current = controls.findIndex((control) => control === control.ownerDocument.activeElement);
  const next = controls[current + (event.shiftKey ? -1 : 1)];
  if (next) next.focus();
  else focusEditor();
  return true;
}

/** Shared inline scalar control. Callers own their source syntax and guarded commit. */
export function createPropertyInput(doc: Document, options: PropertyInputOptions): HTMLElement {
  const row = doc.createElement("div");
  row.className = "cm-md-property";
  const label = doc.createElement("span");
  label.className = "cm-md-property__key";
  label.textContent = options.label;
  const trigger = propertyButton(doc, options.value || options.emptyValue);
  trigger.classList.add("cm-md-property__value");
  trigger.setAttribute("aria-label", `${options.label}: ${trigger.textContent}`);

  const edit = doc.createElement("div");
  edit.className = "cm-md-property__edit";
  edit.hidden = true;
  const input = doc.createElement("input");
  input.type = "text";
  input.tabIndex = -1;
  input.spellcheck = false;
  input.setAttribute("aria-label", options.label);
  const save = propertyButton(doc, options.saveLabel);
  const cancel = propertyButton(doc, options.cancelLabel);
  const error = doc.createElement("div");
  error.className = "cm-md-property__error";
  error.id = `cm-md-property-error-${++inputCount}`;
  error.setAttribute("role", "status");
  edit.append(input, save, cancel);
  row.append(label, trigger, edit, error);

  let submit: ReturnType<PropertyInputOptions["beginEdit"]> = null;
  let composing = false;
  function setError(reason?: keyof PropertyInputOptions["errors"]): void {
    error.textContent = reason ? options.errors[reason] : "";
    if (reason) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", error.id);
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }
  function close(restoreFocus: boolean): void {
    submit = null;
    composing = false;
    edit.hidden = true;
    trigger.hidden = false;
    setError();
    if (restoreFocus && trigger.isConnected) trigger.focus();
  }
  function commit(): void {
    if (!submit || composing) return;
    const result = submit(input.value);
    if (result === "committed" || result === "unchanged") close(true);
    else setError(result);
  }

  trigger.addEventListener("click", () => {
    submit = options.beginEdit();
    if (!submit) {
      setError("unavailable");
      return;
    }
    setError();
    edit.hidden = false;
    input.value = options.value;
    // Move focus within the row before hiding the trigger. Hiding a focused button
    // first fires a focusout with no destination and would cancel the new draft.
    input.focus();
    input.select();
    trigger.hidden = true;
  });
  input.addEventListener("compositionstart", () => (composing = true));
  input.addEventListener("compositionend", () => (composing = false));
  input.addEventListener("input", () => setError());
  // A single-line input strips pasted newlines before input.value can be validated.
  input.addEventListener("paste", (event) => {
    if (!/[\r\n]/u.test(event.clipboardData?.getData("text/plain") ?? "")) return;
    event.preventDefault();
    setError("invalid");
  });
  input.addEventListener("drop", (event) => {
    if (!/[\r\n]/u.test(event.dataTransfer?.getData("text/plain") ?? "")) return;
    event.preventDefault();
    setError("invalid");
  });
  edit.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || composing) {
      event.stopPropagation();
      return;
    }
    // The enclosing property panel owns keyboard navigation between fields.
    if (event.key === "Tab") return;
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      close(true);
    } else if (event.target === input) {
      // Native text undo stays in the draft input. Buttons may use panel document history.
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) commit();
      }
    }
  });
  row.addEventListener("focusout", (event) => {
    if (submit && !row.contains(event.relatedTarget as Node | null)) close(false);
  });
  // WebKit can blur the input before a click on an unfocusable-by-pointer button.
  // Keep focus inside the row until Save or Cancel runs. Keyboard focus stays native.
  edit.addEventListener("mousedown", (event) => {
    if (event.button === 0 && (event.target === save || event.target === cancel)) {
      event.preventDefault();
    }
  });
  save.addEventListener("click", commit);
  cancel.addEventListener("click", () => close(true));
  return row;
}

export function propertyButton(doc: Document, label: string): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.tabIndex = -1;
  button.className = "cm-md-property-button";
  button.textContent = label;
  return button;
}
