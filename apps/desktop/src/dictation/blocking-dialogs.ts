/**
 * @fileoverview Visibility-aware dialog detection for blocking dictation.
 *
 * Existing hidden `role="dialog"` elements must not freeze editing; only a
 * genuinely visible dialog blocks the editor. The watcher stays scoped: it
 * observes document body child additions plus attribute changes on dialogs and
 * their ancestors, never scanning the whole document on unrelated mutations
 * (such as preview text/audio-level updates).
 */
const DIALOG_SELECTOR = '[role="dialog"]';
const DICTATION_SURFACE_SELECTOR =
  '[data-dictation-overlay-root], [data-testid="dictation-control"], [data-testid="dictation-preview"]';

export function isDialogVisible(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.hidden || element.closest("[hidden]") !== null) return false;
  const style = getComputedStyle(element);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse"
  ) {
    return false;
  }
  if (typeof element.checkVisibility === "function") {
    if (!element.checkVisibility({ checkVisibilityCSS: true })) return false;
  }
  const rects = element.getClientRects();
  if (rects.length === 0) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function hasVisibleDialog(root: ParentNode = document): boolean {
  for (const element of root.querySelectorAll(DIALOG_SELECTOR)) {
    if (isDialogVisible(element)) return true;
  }
  return false;
}

function isInsideDictationSurface(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(DICTATION_SURFACE_SELECTOR) !== null && element !== null;
}

/**
 * Watch for visible dialogs appearing, or hidden dialogs becoming visible, while
 * a dictation session is active. Returns a cleanup function.
 */
export function watchVisibleDialogs(onVisible: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  if (!document.body) return () => {};
  const trackedDialogs = new Set<Element>();
  const observedAncestors = new Set<Element>();
  let stopped = false;

  const checkTrackedDialogs = () => {
    if (stopped) return;
    for (const dialog of trackedDialogs) {
      if (dialog.isConnected && isDialogVisible(dialog)) {
        onVisible();
        return;
      }
    }
  };

  const attributeObserver = new MutationObserver(checkTrackedDialogs);

  const observeAncestor = (element: Element) => {
    if (observedAncestors.has(element) || element === document.body) return;
    observedAncestors.add(element);
    attributeObserver.observe(element, {
      attributes: true,
      attributeFilter: ["style", "hidden", "class", "aria-hidden"],
    });
  };

  const trackDialog = (dialog: Element) => {
    if (trackedDialogs.has(dialog)) {
      checkTrackedDialogs();
      return;
    }
    trackedDialogs.add(dialog);
    observeAncestor(dialog);
    let parent = dialog.parentElement;
    while (parent && parent !== document.body) {
      observeAncestor(parent);
      parent = parent.parentElement;
    }
    checkTrackedDialogs();
  };

  for (const dialog of document.querySelectorAll(DIALOG_SELECTOR)) {
    trackDialog(dialog);
  }

  const bodyObserver = new MutationObserver((records) => {
    if (stopped) return;
    for (const record of records) {
      if (isInsideDictationSurface(record.target)) continue;
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (isInsideDictationSurface(node)) continue;
        if (node.matches(DIALOG_SELECTOR)) trackDialog(node);
        for (const dialog of node.querySelectorAll(DIALOG_SELECTOR)) {
          if (!isInsideDictationSurface(dialog)) trackDialog(dialog);
        }
      }
    }
  });
  bodyObserver.observe(document.body, { childList: true, subtree: true });

  return () => {
    stopped = true;
    bodyObserver.disconnect();
    attributeObserver.disconnect();
    trackedDialogs.clear();
    observedAncestors.clear();
  };
}
