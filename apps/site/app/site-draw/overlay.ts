import { bottom, clamp, right, type Box, type Point, type Viewport } from "./geometry";
import styles from "./draw-overlay.module.css";

export type Tool = "arrow" | "crosshair" | "text" | "resize" | "pen";

// Each silhouette is drawn around the tool's working point, at (0, 0).
const silhouettes: Record<Tool, string> = {
  arrow: "M0 0 17 7 10.1 9.6 13.5 15.7 10.2 17.4 6.8 11.4 2.2 16.8Z",
  crosshair: "M-1-9H1V-2H8V1H1V8H-1V1H-8V-2H-1Z",
  text: "M-4-8H4V-6H1V6H4V8H-4V6H-1V-6H-4Z",
  resize: "M-8-8H-1V-6H-4.5L5.8 4.3V1H8V8H1V5.8H4.3L-6-4.5V-1H-8Z",
  pen: "M0 0 3.6-9.5 10.3-13.2 13.4-10.1 9.7-3.5 0 0ZM2.9-2.8 7.5-5.2 6-6.8Z",
};

function svg<K extends keyof SVGElementTagNameMap>(parent: SVGElement, tag: K, className?: string) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (className) node.setAttribute("class", className);
  parent.append(node);
  return node;
}

function place(node: SVGElement, { x, y }: Point) {
  node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

function badge(parent: SVGElement) {
  const group = svg(parent, "g", styles.badge);
  const background = svg(group, "rect");
  const text = svg(group, "text");
  background.setAttribute("rx", "4");
  background.setAttribute("height", "19");
  text.setAttribute("x", "6");
  text.setAttribute("y", "13");
  let width = 0;
  return {
    paint(value: string, point: Point, opacity: number, viewport: Viewport) {
      group.style.opacity = String(opacity);
      if (!opacity) return;
      if (text.textContent !== value) {
        text.textContent = value;
        // Monospaced numerals and short labels keep badge sizing independent of layout reads.
        width = Math.ceil(
          Array.from(value).reduce(
            (sum, char) => sum + (char.charCodeAt(0) > 255 && char !== "×" ? 12 : 7),
            12,
          ),
        );
        background.setAttribute("width", String(width));
      }
      place(group, {
        x: clamp(point.x, 4, viewport.width - width - 4),
        y: clamp(point.y, viewport.top + 4, viewport.height - 23),
      });
    },
  };
}

export function makeCursor(parent: SVGElement, ink: number, label: string) {
  const group = svg(parent, "g");
  group.dataset.drawCursor = "";
  group.dataset.ink = String(ink % 6);
  const path = svg(group, "path", styles.cursor);
  path.setAttribute("fill-rule", "evenodd");
  const tag = badge(group);
  let tool: Tool | undefined;
  return {
    paint(point: Point, nextTool: Tool, opacity: number, nameOpacity: number, viewport: Viewport) {
      group.style.opacity = String(opacity);
      if (!opacity) return;
      if (tool !== nextTool) {
        tool = nextTool;
        path.setAttribute("d", silhouettes[tool]);
      }
      place(path, point);
      tag.paint(label, { x: point.x + 12, y: point.y + 13 }, nameOpacity, viewport);
    },
    remove: () => group.remove(),
  };
}

export function makeSelection(parent: SVGElement) {
  const group = svg(parent, "g");
  group.dataset.drawSelection = "";
  const guides = svg(group, "path", styles.guides);
  const frame = svg(group, "path", styles.box);
  const handles = svg(group, "path", styles.handles);
  const size = badge(group);
  group.dataset.ink = "0";
  return {
    paint(box: Box, opacity: number, alignment: number, viewport: Viewport) {
      group.style.opacity = String(opacity);
      if (!opacity) return;
      const x = Math.round(box.left) + 0.5;
      const y = Math.round(box.top) + 0.5;
      const w = Math.round(box.width);
      const h = Math.round(box.height);
      frame.setAttribute("d", `M${x} ${y}h${w}v${h}h${-w}Z`);
      handles.setAttribute(
        "d",
        [
          [x, y],
          [x + w, y],
          [x, y + h],
          [x + w, y + h],
        ]
          .map(([cx, cy]) => `M${cx - 2.5} ${cy - 2.5}h5v5h-5Z`)
          .join(""),
      );
      guides.style.opacity = String(alignment);
      if (alignment) {
        const mid = x + w / 2;
        guides.setAttribute(
          "d",
          `M${x - 26} ${y + h}H${x + w + 26}M${mid} ${y - 16}V${y + h + 16}`,
        );
      }
      const placeAbove = bottom(box) + 28 > viewport.height;
      size.paint(
        `${w} × ${h}`,
        { x: right(box) - 77, y: placeAbove ? y - 23 : bottom(box) + 5 },
        opacity,
        viewport,
      );
    },
  };
}

export function makeStroke(parent: SVGElement, ink: number) {
  const path = svg(parent, "path", styles.stroke);
  path.dataset.ink = String(ink % 6);
  return {
    paint(from: Point, tip: Point, opacity: number) {
      path.style.opacity = String(opacity);
      if (opacity) path.setAttribute("d", `M${from.x} ${from.y}L${tip.x} ${tip.y}`);
    },
  };
}

export function makeTypeCover(parent: SVGElement) {
  const cover = svg(parent, "path", styles.typeCover);
  cover.dataset.drawTypeCover = "";
  return {
    paint(
      box: Box,
      lines: { left: number; right: number; top: number; bottom: number }[],
      row: number,
      x: number,
      visible: boolean,
    ) {
      cover.style.opacity = visible ? "1" : "0";
      if (!visible) return;
      const path = lines.slice(row).map((line, index) => {
        const left = index === 0 ? x : line.left;
        return `M${box.left + left} ${box.top + line.top}H${box.left + line.right}V${box.top + line.bottom}H${box.left + left}Z`;
      });
      cover.setAttribute("d", path.join(""));
    },
  };
}
