import { arc, easeInOut, fitPoint, phase, visibleHeight, type Viewport } from "./geometry";
import { makeCursor } from "./overlay";

function readTitle(scene: HTMLElement, view: Viewport) {
  const editor = scene.querySelector(".cm-editor");
  if (!editor) return;
  const scrollport = editor.querySelector(".cm-scroller")?.getBoundingClientRect();
  if (!scrollport) return;
  const clip = {
    ...view,
    top: Math.max(view.top, scrollport.top),
    height: Math.min(view.height, scrollport.bottom),
  };
  // Read the live heading in either projection without adding a decoration to the document.
  const title = [...editor.querySelectorAll(".cm-line")].find(
    (line) => line.classList.contains("cm-md-heading") || /^#{1,6}\s/.test(line.textContent ?? ""),
  );
  if (!title) return;
  const range = document.createRange();
  range.selectNodeContents(title);
  return [...range.getClientRects()].find((box) => box.width > 12 && visibleHeight(box, clip) > 8);
}

/** Scroll-scrubbed pointers. They never modify the button or the editor under them. */
export function createWritingCursors(layer: SVGSVGElement) {
  let stage: SVGGElement | undefined;
  let cursors: ReturnType<typeof makeCursor>[] = [];

  function finish() {
    stage?.remove();
    stage = undefined;
    cursors = [];
  }

  function paint(scene: HTMLElement | null, view: Viewport) {
    const progress = Number(scene?.dataset.writingProgress);
    if (!scene || !(progress > 0 && progress < 1)) {
      finish();
      return;
    }
    const control = scene.querySelector('[role="radiogroup"] [role="radio"]');
    const button = control?.getBoundingClientRect();
    const title = readTitle(scene, view);
    if (!stage) {
      stage = document.createElementNS("http://www.w3.org/2000/svg", "g");
      stage.dataset.drawPlayback = "writing";
      layer.append(stage);
      cursors = [makeCursor(stage, 0, ""), makeCursor(stage, 1, "")];
    }

    const targets = [button, title];
    targets.forEach((box, index) => {
      const cursor = cursors[index];
      if (!box || visibleHeight(box, view) < 8) {
        cursor.paint({ x: 0, y: 0 }, "arrow", 0, 0, view);
        return;
      }
      const target = {
        x: box.left + (index === 0 ? box.width * 0.48 : 3),
        y: box.top + box.height * 0.72,
      };
      const offset = index === 0 ? 48 : -45;
      const approach = easeInOut(phase(progress, index * 0.05, 0.52));
      const leave = easeInOut(phase(progress, 0.72, 1));
      const point = arc({ x: target.x + offset, y: target.y + 38 }, target, approach, -14);
      const opacity = phase(progress, index * 0.05, 0.18) * (1 - leave);
      cursor.paint(
        fitPoint({ x: point.x + offset * leave * 0.3, y: point.y + 12 * leave }, view, 4),
        "arrow",
        opacity,
        0,
        view,
      );
    });
  }

  return { paint, finish };
}
