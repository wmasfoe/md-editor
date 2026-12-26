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

// Use the element's own realm (including SVG links and iframe hosts).
function focus(element: Element | null) {
  if (element && "focus" in element && typeof element.focus === "function") {
    element.focus({ preventScroll: true });
  }
}

interface ViewerLayer {
  readonly dialog: HTMLDialogElement;
  readonly host: HTMLElement;
  returnTo: Element | null;
}

const layers = new WeakMap<Document, ViewerLayer[]>();

/** A same-host replacement must remember the original opener across teardown. */
export function viewerOpener(doc: Document, host: HTMLElement): Element | null {
  const top = layers.get(doc)?.at(-1);
  return top?.host === host ? top.returnTo : doc.activeElement;
}

export function showViewerModal(doc: Document, layer: ViewerLayer, backgroundRoot?: HTMLElement) {
  const { dialog, host } = layer;
  const stack = layers.get(doc) ?? [];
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

  return {
    owns(event: KeyboardEvent) {
      // Leave a later, unrelated native modal (and its Escape) alone.
      return (
        stack.at(-1) === layer &&
        dialog.contains((event.target as Node | null) ?? doc.activeElement)
      );
    },
    remove() {
      const index = stack.indexOf(layer);
      const child = stack[index + 1];
      stack.splice(index, 1);
      if (child) child.returnTo = layer.returnTo;
      // Removing the native modal drops its top-layer membership without the
      // automatic focus restoration of close(), including on widget teardown.
      dialog.remove();
      unlock();
      const parent = stack.at(-1);
      if (!child && parent) {
        focus(parent.dialog.contains(layer.returnTo) ? layer.returnTo : parent.dialog);
      }
    },
    restoreFocus(restore?: () => void) {
      if (stack.length) return;
      if (restore) restore();
      else focus(layer.returnTo);
    },
  };
}
