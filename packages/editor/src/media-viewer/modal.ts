/**
 * Native dialogs isolate the whole document without changing unrelated DOM.
 * Keep the host's explicit inert contract separately: several widgets can share
 * a mount, and the application may have already locked it before we arrived.
 */
const locks = new WeakMap<HTMLElement, number>();

function mountRoot(doc: Document, host: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = host;
  while (node && node.parentElement !== doc.body) node = node.parentElement;
  return node;
}

function lockBackground(background: HTMLElement | null, dialog: HTMLDialogElement): () => void {
  if (
    !background ||
    background.contains(dialog) ||
    background.ownerDocument !== dialog.ownerDocument
  ) {
    return () => {};
  }
  const count = locks.get(background) ?? 0;
  if (!count) {
    if (background.hasAttribute("inert")) return () => {};
    background.setAttribute("inert", "");
  }
  locks.set(background, count + 1);
  return () => {
    const remaining = (locks.get(background) ?? 1) - 1;
    if (remaining) {
      locks.set(background, remaining);
    } else {
      locks.delete(background);
      background.removeAttribute("inert");
    }
  };
}

// WebKit can focus SVG descendants of display:none groups. Conversely,
// focus() can silently do nothing when a different native modal is on top.
export function tryFocus(doc: Document, element: Element | null): boolean {
  if (
    !element ||
    element === doc.body ||
    element.ownerDocument !== doc ||
    !("focus" in element) ||
    typeof element.focus !== "function" ||
    element.checkVisibility?.({ visibilityProperty: true }) === false
  ) {
    return false;
  }
  // Plugin-provided controls can also reject focus by throwing.
  try {
    element.focus({ preventScroll: true });
  } catch {
    return false;
  }
  return doc.activeElement === element;
}

interface ViewerRequest {
  readonly dialog: HTMLDialogElement;
  readonly host: HTMLElement;
  returnTo: Element | null;
}

interface ViewerLayer extends ViewerRequest {
  resumeOnKey: boolean;
}

const layers = new WeakMap<Document, ViewerLayer[]>();

// A dialog already open below us can only move above us by opening again.
// Track new openings so reusing a node starts a fresh modal lifetime.
function observeCoveringDialogs(doc: Document, viewer: HTMLDialogElement) {
  const above = new Set<Element>();
  const Observer = doc.defaultView?.MutationObserver;
  const observer = Observer && new Observer(update);
  // Only observe removals while there are covering dialogs to release.
  function observe() {
    observer?.observe(doc, {
      subtree: true,
      childList: above.size > 0,
      attributeFilter: ["open"],
      attributeOldValue: true,
    });
  }
  function update(records: MutationRecord[]) {
    const wasCovered = above.size > 0;
    for (const record of records) {
      // A null old value distinguishes a new opening from rewriting [open].
      if (record.attributeName !== "open" || record.oldValue !== null) continue;
      const target = record.target as Element;
      // A host opened in beforetoggle is below the viewer. The viewer's
      // [open] mutation marks the boundary, even if another dialog opens
      // above it in the same batch.
      if (target === viewer) above.clear();
      else if (target.matches("dialog:modal")) above.add(target);
    }
    // Removing a dialog or its ancestor can leave [open] intact. Check only
    // tracked dialogs, including when close and showModal share a batch.
    for (const modal of above) {
      if (!modal.isConnected || modal.ownerDocument !== doc || !modal.matches(":modal")) {
        above.delete(modal);
      }
    }
    const isCovered = above.size > 0;
    if (wasCovered !== isCovered) observe();
  }
  observe();
  return {
    covered() {
      // Host code can dispatch a key before the observer callback runs.
      const pending = observer?.takeRecords();
      if (pending?.length) update(pending);
      return above.size > 0;
    },
    dispose() {
      observer?.disconnect();
      above.clear();
    },
  };
}

/** A same-host replacement must remember the original opener across teardown. */
export function viewerOpener(doc: Document, host: HTMLElement): Element | null {
  const top = layers.get(doc)?.at(-1);
  return top?.host === host ? top.returnTo : doc.activeElement;
}

export function showViewerModal(
  doc: Document,
  request: ViewerRequest,
  backgroundRoot?: HTMLElement,
) {
  const { dialog, host, returnTo } = request;
  const stack = layers.get(doc) ?? [];
  // Capture the opener's owner before locking the background can blur it.
  const modals = [...doc.querySelectorAll("dialog:modal")];
  const openerModal = modals.findLast((modal) => modal.contains(returnTo));
  const layer: ViewerLayer = { ...request, resumeOnKey: false };
  layers.set(doc, stack);
  stack.push(layer);
  const unlock = lockBackground(backgroundRoot ?? mountRoot(doc, host), dialog);
  const covering = observeCoveringDialogs(doc, dialog);
  try {
    dialog.showModal();
  } catch (error) {
    // An inactive document can reject showModal before a session exists.
    covering.dispose();
    stack.splice(stack.indexOf(layer), 1);
    unlock();
    dialog.remove();
    throw error;
  }

  let wasTop = false;
  return {
    owns(event: KeyboardEvent, canResume: boolean) {
      // WebKit can briefly focus a covered viewer. Check the modal order
      // before trusting even an event targeted inside this viewer.
      if (stack.at(-1) !== layer || covering.covered()) return false;
      const target = (event.target as Node | null) ?? doc.activeElement;
      if (dialog.contains(target)) {
        layer.resumeOnKey = false;
        return true;
      }
      // Host keys do not cancel recovery. After a host loses its opener and
      // closes, the next key may still target a control inside the closed
      // dialog for one frame before the browser resets focus to BODY.
      const active = doc.activeElement;
      if (
        !layer.resumeOnKey ||
        !canResume ||
        event.defaultPrevented ||
        target !== active ||
        (active !== doc.body && !active?.closest("dialog:not([open])"))
      ) {
        return false;
      }
      if (!dialog.matches(":modal") || !tryFocus(doc, dialog)) return false;
      layer.resumeOnKey = false;
      return true;
    },
    remove() {
      covering.dispose();
      const index = stack.indexOf(layer);
      const child = stack[index + 1];
      stack.splice(index, 1);
      wasTop = !child;
      // A host dialog may sit between two viewers and own the child's opener.
      if (child && dialog.contains(child.returnTo)) child.returnTo = layer.returnTo;
      // Removing the native modal drops its top-layer membership without the
      // automatic focus restoration of close(), including on widget teardown.
      dialog.remove();
      unlock();
      // Teardown skips restoreFocus. Defer recovery until a navigation key,
      // without keeping the destroyed widget or its callback alive.
      const parent = stack.at(-1);
      if (wasTop && parent) parent.resumeOnKey = true;
    },
    restoreFocus(restore?: () => void) {
      // The session skips this step on teardown. A normal close out of order
      // must also leave focus with the active layer.
      if (!wasTop) return;
      const parent = stack.at(-1);
      if (parent) parent.resumeOnKey = false;
      if (!stack.length && restore) return restore();
      if (tryFocus(doc, layer.returnTo)) return;
      // A removed opener can leave its host modal intact. Prefer that modal
      // even if an older viewer appears first in document order.
      const remaining = [...doc.querySelectorAll("dialog:modal")];
      if (openerModal && remaining.includes(openerModal) && tryFocus(doc, openerModal)) return;
      for (const candidate of remaining) {
        if (candidate !== openerModal && tryFocus(doc, candidate)) return;
      }
    },
  };
}
