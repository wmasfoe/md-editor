export type Point = { x: number; y: number };
export type Box = { left: number; top: number; width: number; height: number };
export type Viewport = { width: number; height: number; top: number };

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
export const phase = (time: number, start: number, end: number) =>
  clamp((time - start) / (end - start));
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeInOut = (t: number) => t * t * (3 - 2 * t);
export const between = (a: number, b: number, t: number) => a + (b - a) * t;

export function right(box: Box) {
  return box.left + box.width;
}

export function bottom(box: Box) {
  return box.top + box.height;
}

export function center(box: Box): Point {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

export function visibleHeight(box: Box, viewport: Viewport) {
  if (!box.width || right(box) <= 0 || box.left >= viewport.width) return 0;
  return Math.max(0, Math.min(bottom(box), viewport.height) - Math.max(box.top, viewport.top));
}

export function fitPoint(point: Point, viewport: Viewport, inset = 12): Point {
  return {
    x: clamp(point.x, inset, viewport.width - inset),
    y: clamp(point.y, viewport.top + inset, viewport.height - inset),
  };
}

export function arc(a: Point, b: Point, t: number, bend: number): Point {
  const lift = 3 * (1 - t) * t * bend;
  return { x: between(a.x, b.x, t) + lift * 0.22, y: between(a.y, b.y, t) + lift };
}

/** Alternate screen edges so count changes preserve a spread of starting positions. */
export function edgePoint(index: number, count: number, { width, height, top }: Viewport): Point {
  const edge = index % 4;
  const slot = (Math.floor(index / 4) + 0.5) / Math.ceil(count / 4);
  const y = between(top, height, slot);
  switch (edge) {
    case 0:
      return { x: -24, y };
    case 1:
      return { x: width + 24, y };
    case 2:
      return { x: width * slot, y: height + 24 };
    default:
      return { x: width * (1 - slot), y: top - 20 };
  }
}

export function heroCursorCount({ width, height, top }: Viewport) {
  return clamp(Math.round((width * (height - top)) / 106_000), 6, 12);
}

export function scaleBox(box: Box, scale: number): Box {
  const anchor = center(box);
  return {
    left: anchor.x - (box.width * scale) / 2,
    top: anchor.y - (box.height * scale) / 2,
    width: box.width * scale,
    height: box.height * scale,
  };
}
