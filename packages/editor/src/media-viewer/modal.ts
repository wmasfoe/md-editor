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
  readonly below: WeakSet<Element>;
  resumeOnKey: boolean;
}

const layers = new WeakMap<Document, ViewerLayer[]>();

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
  // Native dialogs already showing when we enter the top layer are below us.
  // Capture the opener's owner before locking the background can blur it.
  const modals = [...doc.querySelectorAll("dialog:modal")];
  const openerModal = modals.findLast((modal) => modal.contains(returnTo));
  const layer: ViewerLayer = { ...request, below: new WeakSet(modals), resumeOnKey: false };
  layers.set(doc, stack);
  stack.push(layer);
  const unlock = lockBackground(backgroundRoot ?? mountRoot(doc, host), dialog);
  try {
    dialog.showModal();
  } catch (error) {
    // An inactive document can reject showModal before a session exists.
    stack.splice(stack.indexOf(layer), 1);
    unlock();
    dialog.remove();
    throw error;
  }

  let wasTop = false;
  return {
    owns(event: KeyboardEvent, canResume: boolean) {
      if (stack.at(-1) !== layer) return false;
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
      // WebKit can briefly focus a covered viewer. Check live modal ownership
      // before attempting focus, including a host opened above the child.
      for (const modal of doc.querySelectorAll("dialog:modal")) {
        if (modal !== dialog && !layer.below.has(modal)) return false;
      }
      if (!dialog.matches(":modal") || !tryFocus(doc, dialog)) return false;
      layer.resumeOnKey = false;
      return true;
    },
    remove() {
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
      if (wasTop && parent) {
        // An older host dialog can close and reopen above the parent. Its
        // ownership of the child's opener supersedes the earlier ordering.
        if (openerModal) parent.below.delete(openerModal);
        parent.resumeOnKey = true;
      }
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
