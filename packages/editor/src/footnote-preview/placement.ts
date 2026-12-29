import type { EditorView } from "@codemirror/view";

const inset = 8;
// The selected atom's 2px outline and 1px offset sit outside its layout box.
const anchorGap = 3 + 4;
const maximumWidth = 336;
const maximumHeight = 240;
const returnHeight = 28;

interface Placement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly side: "above" | "below" | "right";
}

interface ReturnLayerSize {
  readonly availableWidth: number;
  readonly width: number;
  readonly height: number;
}

function atomTextRight(atom: Element, fallback: number): number {
  const primary = atom.firstElementChild?.getBoundingClientRect().right;
  const secondary = atom.querySelector(".cm-md-default-atom__secondary:not([hidden])");
  // A wrapped footnote can have a wider label above a short body.
  return Math.max(primary ?? fallback, secondary?.getBoundingClientRect().right ?? 0);
}

/** The nearest rows can contain prose even when there is room above/below the definition itself. */
function rightmostInk(view: EditorView, anchor: HTMLElement, y: number, rowHeight: number): number {
  let row: Element = anchor;
  while (row.parentElement && row.parentElement !== view.contentDOM) row = row.parentElement;
  const range = view.dom.ownerDocument.createRange();
  let right = 0;
  const scan = (first: Element | null, forward: boolean) => {
    const next = (element: Element) =>
      forward ? element.nextElementSibling : element.previousElementSibling;
    for (let candidate = first; candidate; candidate = next(candidate)) {
      const rect = candidate.getBoundingClientRect();
      if (forward ? rect.top >= y + rowHeight : rect.bottom <= y) break;
      if (rect.bottom <= y || rect.top >= y + rowHeight) continue;
      if (candidate.contains(anchor) || !candidate.textContent?.trim()) continue;
      if (candidate.classList.contains("cm-md-default-atom--block")) {
        right = Math.max(right, atomTextRight(candidate, rect.right));
      } else if (!candidate.classList.contains("cm-line")) {
        right = Math.max(right, rect.right);
      } else {
        range.selectNodeContents(candidate);
        for (const glyphs of range.getClientRects()) {
          if (glyphs.bottom > y && glyphs.top < y + rowHeight)
            right = Math.max(right, glyphs.right);
        }
      }
    }
  };
  scan(row.nextElementSibling, true);
  scan(row.previousElementSibling, false);
  return right;
}

export function measureFootnoteLayer(
  view: EditorView,
  anchor: HTMLElement,
  returning: boolean,
  returnSize: ReturnLayerSize | null,
): Placement | { readonly availableWidth: number } | null {
  const root = view.dom.getBoundingClientRect();
  const scroller = view.scrollDOM.getBoundingClientRect();
  const doc = view.dom.ownerDocument.documentElement;
  const rect = anchor.getBoundingClientRect();
  const viewport = {
    left: Math.max(0, root.left, scroller.left),
    right: Math.min(doc.clientWidth, root.right, scroller.right),
    top: Math.max(0, root.top, scroller.top),
    bottom: Math.min(doc.clientHeight, root.bottom, scroller.bottom),
  };
  // A viewport can be clipped by a scroll container outside the editor's shadow root.
  let ancestor: Element | null = view.dom;
  while (ancestor) {
    const parent: Element | null =
      ancestor.assignedSlot ??
      ancestor.parentElement ??
      (ancestor.getRootNode() as ShadowRoot).host ??
      null;
    if (!parent || parent === doc) break;
    const style = doc.ownerDocument.defaultView?.getComputedStyle(parent);
    const clipX = style && clipsOverflow(style.overflowX || style.overflow);
    const clipY = style && clipsOverflow(style.overflowY || style.overflow);
    if (clipX || clipY) {
      const clip = parent.getBoundingClientRect();
      if (clipX) {
        const start = clip.left + parent.clientLeft;
        viewport.left = Math.max(viewport.left, start);
        viewport.right = Math.min(viewport.right, start + parent.clientWidth);
      }
      if (clipY) {
        const start = clip.top + parent.clientTop;
        viewport.top = Math.max(viewport.top, start);
        viewport.bottom = Math.min(viewport.bottom, start + parent.clientHeight);
      }
    }
    ancestor = parent;
  }
  if (
    rect.bottom <= viewport.top ||
    rect.top >= viewport.bottom ||
    rect.right <= viewport.left ||
    rect.left >= viewport.right ||
    anchor.closest("[inert]")
  )
    return null;

  const horizontalInset = Math.min(inset, (viewport.right - viewport.left) / 4);
  const verticalInset = Math.min(inset, (viewport.bottom - viewport.top) / 4);
  const left = viewport.left + horizontalInset;
  const right = viewport.right - horizontalInset;
  const top = viewport.top + verticalInset;
  const bottom = viewport.bottom - verticalInset;
  const availableWidth = right - left;
  if (availableWidth <= 0 || bottom <= top) return null;
  const below = rect.bottom + anchorGap;
  const above = rect.top - anchorGap;
  if (returning) {
    if (returnSize?.availableWidth !== availableWidth) return { availableWidth };
    const { width, height: rowHeight } = returnSize;
    // The definition widget fills its line. Place the button after its actual text when
    // that row has room, including any blank right margin outside the writing column.
    const rooms = [
      { side: "right", y: rect.top, x: atomTextRight(anchor, rect.right) + inset },
      { side: "below", y: below, x: rect.left },
      { side: "above", y: above - rowHeight, x: rect.left },
    ] as const;
    for (const room of rooms) {
      if (room.y < top || room.y + rowHeight > bottom) continue;
      const x = Math.max(left, room.x, rightmostInk(view, anchor, room.y, rowHeight) + inset);
      if (x + width > right) continue;
      return {
        x: x - root.left,
        y: room.side === "above" ? root.bottom - above : room.y - root.top,
        width,
        height: rowHeight,
        side: room.side,
      };
    }
    // Keep the only return action reachable even when the neighboring lines are full.
    const side = bottom - below >= rowHeight || bottom - below >= above - top ? "below" : "above";
    const height = Math.min(rowHeight, bottom - top);
    const preferredTop = side === "below" ? below : above - height;
    const y = Math.max(top, Math.min(preferredTop, bottom - height));
    return {
      x: Math.max(left, Math.min(rect.left, right - width)) - root.left,
      y: side === "above" ? root.bottom - (y + height) : y - root.top,
      width,
      height,
      side,
    };
  }

  const roomBelow = bottom - below;
  const roomAbove = above - top;
  const side = roomBelow >= maximumHeight || roomBelow >= roomAbove ? "below" : "above";
  const height = Math.min(side === "below" ? roomBelow : roomAbove, maximumHeight);
  if (height < 64) return null;
  const width = Math.min(availableWidth, maximumWidth);
  const x = Math.max(left, Math.min(rect.left, right - width)) - root.left;
  // Anchor the upper card by its bottom edge so its natural height can shrink with content.
  const y = side === "below" ? below - root.top : root.bottom - above;
  return { x, y, width, height, side };
}

function clipsOverflow(value: string): boolean {
  return /^(?:auto|scroll|hidden|clip|overlay)$/u.test(value);
}

/** Measure intrinsic size in the write phase, only when the cache is invalidated. */
export function measureReturnLayer(layer: HTMLElement, availableWidth: number): ReturnLayerSize {
  layer.style.maxWidth = "";
  layer.style.maxHeight = "";
  // +1px avoids flex wrapping from fractional layout widths in WebKit.
  const naturalWidth =
    Math.max(layer.scrollWidth, Math.ceil(layer.getBoundingClientRect().width)) + 1;
  const width = Math.min(availableWidth, naturalWidth);
  if (width < naturalWidth) layer.style.maxWidth = `${width}px`;
  const height = Math.max(
    returnHeight,
    layer.scrollHeight,
    Math.ceil(layer.getBoundingClientRect().height),
  );
  return { availableWidth, width, height };
}

export function placeFootnoteLayer(layer: HTMLElement, placement: Placement): void {
  const { x, y, width, height, side } = placement;
  layer.dataset.side = side;
  layer.style.left = `${x}px`;
  layer.style.top = side === "above" ? "auto" : `${y}px`;
  layer.style.bottom = side === "above" ? `${y}px` : "auto";
  layer.style.maxWidth = `${width}px`;
  layer.style.maxHeight = `${height}px`;
  layer.style.visibility = "visible";
}
