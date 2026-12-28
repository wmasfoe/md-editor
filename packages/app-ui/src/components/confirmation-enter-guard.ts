import { isComposingKeyboardEvent } from "../keyboard";

/** The physical key can outlive the dialog, so the opener's document owns its cleanup. */
export function guardConfirmationEnterReturn(
  activatingButton: HTMLButtonElement,
  opener: Element,
  activation: Pick<KeyboardEvent, "code" | "location">,
): void {
  const document = activatingButton.ownerDocument;
  const ownerWindow = document.defaultView;
  if (!ownerWindow || !opener.isConnected || opener.ownerDocument !== document) return;

  const lifetime = new ownerWindow.AbortController();
  const capture = { capture: true, signal: lifetime.signal };
  const release = () => lifetime.abort();
  const sameEnter = (event: KeyboardEvent) =>
    event.key === "Enter" &&
    event.code === activation.code &&
    event.location === activation.location;

  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.repeat || !sameEnter(event) || isComposingKeyboardEvent(event)) {
        release();
        return;
      }
      // The open panel still owns repeats on its own button.
      if (event.target === activatingButton && document.activeElement === activatingButton) return;
      if (event.target !== opener || document.activeElement !== opener || !opener.isConnected) {
        release();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    capture,
  );
  document.addEventListener(
    "keyup",
    (event) => {
      if (sameEnter(event)) release();
    },
    capture,
  );
  document.addEventListener(
    "focusin",
    (event) => {
      if (event.target !== opener && event.target !== activatingButton) release();
    },
    capture,
  );
  document.addEventListener("pointerdown", release, capture);
  document.addEventListener("compositionstart", release, capture);
  opener.addEventListener("blur", release, { signal: lifetime.signal });
  ownerWindow.addEventListener("blur", release, { signal: lifetime.signal });
  ownerWindow.addEventListener("pagehide", release, { signal: lifetime.signal });

  const observer = new ownerWindow.MutationObserver(() => {
    if (!opener.isConnected) release();
  });
  observer.observe(document, { childList: true, subtree: true });
  lifetime.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
}
