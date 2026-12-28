import type { EditorView } from "@codemirror/view";

const inset = 8;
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
      if (!candidate.classList.contains("cm-line")) {
        right = Math.max(right, rect.right);
        continue;
      }
      range.selectNodeContents(candidate);
      for (const glyphs of range.getClientRects()) {
        if (glyphs.bottom > y && glyphs.top < y + rowHeight) right = Math.max(right, glyphs.right);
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
  layer: HTMLElement,
  returning: boolean,
): Placement | null {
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
  if (
    rect.bottom <= viewport.top ||
    rect.top >= viewport.bottom ||
    rect.right <= viewport.left ||
    rect.left >= viewport.right ||
    anchor.closest("[inert]")
  )
    return null;

  const left = viewport.left + inset;
  const right = viewport.right - inset;
  const top = viewport.top + inset;
  const bottom = viewport.bottom - inset;
  layer.style.maxWidth = "";
  layer.style.maxHeight = "";
  // +1px avoids subpixel flex-wrap on integer scrollWidth vs fractional layout widths (notably WebKit).
  const naturalWidth = returning
    ? Math.max(layer.scrollWidth, Math.ceil(layer.getBoundingClientRect().width)) + 1
    : maximumWidth;
  const width = Math.min(right - left, naturalWidth);
  if (width <= 0) return null;
  if (returning) {
    if (width < naturalWidth) {
      layer.style.maxWidth = `${width}px`;
    }
    const rowHeight = Math.max(
      returnHeight,
      layer.scrollHeight,
      Math.ceil(layer.getBoundingClientRect().height),
    );
    // The definition widget fills its line. Place the button after its actual text when
    // that row has room, including any blank right margin outside the writing column.
    const last =
      anchor.querySelector(".cm-md-default-atom__secondary:not([hidden])") ??
      anchor.firstElementChild;
    const textRight = last?.getBoundingClientRect().right ?? rect.right;
    const rooms = [
      { side: "right", y: rect.top, x: textRight + inset },
      { side: "below", y: rect.bottom, x: rect.left },
      { side: "above", y: rect.top - rowHeight, x: rect.left },
    ] as const;
    for (const room of rooms) {
      if (room.y < top || room.y + rowHeight > bottom) continue;
      const x = Math.max(left, room.x, rightmostInk(view, anchor, room.y, rowHeight) + inset);
      if (x + width > right) continue;
      return {
        x: x - root.left,
        y: room.side === "above" ? root.bottom - rect.top : room.y - root.top,
        width,
        height: rowHeight,
        side: room.side,
      };
    }
    return null;
  }

  const below = bottom - rect.bottom;
  const above = rect.top - top;
  const side = below >= maximumHeight || below >= above ? "below" : "above";
  const height = Math.min(side === "below" ? below : above, maximumHeight);
  if (height < 64) return null;
  const x = Math.max(left, Math.min(rect.left, right - width)) - root.left;
  // Anchor the upper card by its bottom edge so its natural height can shrink with content.
  const y = side === "below" ? rect.bottom - root.top : root.bottom - rect.top;
  return { x, y, width, height, side };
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
