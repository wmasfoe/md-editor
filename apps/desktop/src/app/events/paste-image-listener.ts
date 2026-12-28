import { getPastedImage, pasteImageInput, type PasteImageRuntime } from "../../lib/paste-image";

const EDITING_SURFACE = "input, textarea, select, [contenteditable]";

export function bindPasteImageListener(
  runtimeActions: PasteImageRuntime,
  getEditorContent: () => HTMLElement | null | undefined,
) {
  const listener = (event: ClipboardEvent) => {
    if (!event.clipboardData || event.defaultPrevented) return;
    const content = getEditorContent();
    if (!content?.isConnected) return;
    const focused = content.ownerDocument.activeElement;
    const target =
      event.target instanceof Node
        ? event.target instanceof Element
          ? event.target
          : event.target.parentElement
        : null;

    // Only the main editing surface or its focused table cell owns an image paste.
    if (
      !focused ||
      (focused !== content &&
        !(
          focused.matches(".cm-md-table-widget__cell-editor") &&
          focused.closest(".cm-content") === content
        )) ||
      !target ||
      target.closest(EDITING_SURFACE) !== focused
    )
      return;

    const image = getPastedImage(event.clipboardData);
    if (!image) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    void pasteImageInput(image, runtimeActions, undefined, event.target);
  };

  window.addEventListener("paste", listener, true);
  return () => window.removeEventListener("paste", listener, true);
}
