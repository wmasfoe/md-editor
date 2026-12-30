import {
  arc,
  between,
  bottom,
  center,
  clamp,
  easeInOut,
  easeOut,
  edgePoint,
  fitPoint,
  heroCursorCount,
  phase,
  right,
  scaleBox,
  visibleHeight,
  type Box,
  type Point,
  type Viewport,
} from "./geometry";
import { makeCursor, makeSelection, makeStroke, makeTypeCover, type Tool } from "./overlay";

const tools = {
  frame: "crosshair",
  resize: "resize",
  type: "text",
  stroke: "pen",
  reveal: "arrow",
} as const;
export type Action = keyof typeof tools;
export type Target = {
  node: HTMLElement;
  action: Action;
  start: number;
  end: number;
  projection?: HTMLElement;
  scrollport?: Element;
};

type Mark = "quote" | "highlight";
type Line = { left: number; right: number; top: number; bottom: number };
export type Playback = ReturnType<typeof createPlayback>;

export function isAction(value: string | undefined): value is Action {
  return value !== undefined && Object.hasOwn(tools, value);
}

const labels: Record<Action, [string, string]> = {
  frame: ["Frame", "框选"],
  resize: ["Size", "调字号"],
  type: ["Type", "录入"],
  stroke: ["Mark", "落笔"],
  reveal: ["Set", "定位"],
};

function readLines(node: HTMLElement, box: Box): Line[] {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const lines: Line[] = [];
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent?.trim()) continue;
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const top = rect.top - box.top;
      const left = rect.left - box.left;
      const lineRight = rect.right - box.left;
      const lineBottom = rect.bottom - box.top;
      const previous = lines.at(-1);
      if (previous && Math.abs(previous.top - top) < 3) {
        previous.left = Math.min(left, previous.left);
        previous.right = Math.max(lineRight, previous.right);
        previous.bottom = Math.max(previous.bottom, lineBottom);
      } else {
        lines.push({ left, right: lineRight, top, bottom: lineBottom });
      }
    }
  }
  return lines.length ? lines : [{ left: 0, right: box.width, top: 0, bottom: box.height }];
}

function typeAt(lines: Line[], progress: number) {
  const step = progress * lines.length;
  const index = Math.min(lines.length - 1, Math.floor(step));
  const line = lines[index];
  const x = between(line.left, line.right, step - index);
  return {
    row: index,
    point: { x, y: (line.top + line.bottom) / 2 },
    clip: `polygon(0 0, 100% 0, 100% ${line.top}px, ${x}px ${line.top}px, ${x}px ${line.bottom}px, 0 ${line.bottom}px)`,
  };
}

function createDrawing(target: Target, stage: SVGElement, ink: number) {
  const { node, action, start, end, projection, scrollport } = target;
  const mark: Mark | undefined = node.hasAttribute("data-hero-quote")
    ? "quote"
    : node.hasAttribute("data-hero-mark")
      ? "highlight"
      : undefined;
  const marks = group(stage);
  const selection = action === "frame" || action === "resize" ? makeSelection(marks) : undefined;
  const stroke = action === "stroke" ? makeStroke(marks, ink) : undefined;
  const typeCover = projection && action === "type" ? makeTypeCover(marks) : undefined;
  let box: Box;
  let view: Viewport;
  let lines: Line[] = [];
  let scale = 1;
  let primed = false;
  let settled = false;
  let visible = false;
  let retired = false;

  function measure(viewport: Viewport, scene: HTMLElement, layoutChanged: boolean) {
    if (retired) return false;
    if (!scene.contains(node) || (scrollport && !scrollport.contains(node))) {
      retired = true;
      visible = false;
      return false;
    }
    const previous = box;
    const rect = node.getBoundingClientRect();
    // Undo only our own transform so resize and font changes can retarget while drawing.
    box = scaleBox(rect, 1 / scale);
    if (mark) box = node.parentElement?.getBoundingClientRect() ?? rect;
    const clip = scrollport?.getBoundingClientRect();
    view = clip
      ? {
          ...viewport,
          top: Math.max(viewport.top, clip.top),
          height: Math.min(viewport.height, clip.bottom),
        }
      : viewport;
    const inView = visibleHeight(box, view) > 0;
    // Once a target leaves, retire its ink and cursor together for the rest of this pass.
    retired = visible && !inView;
    visible = inView;
    if (
      visible &&
      action === "type" &&
      (layoutChanged ||
        !lines.length ||
        Math.abs(previous.width - box.width) > 0.5 ||
        Math.abs(previous.height - box.height) > 0.5)
    )
      lines = readLines(node, box);
    return visible;
  }

  function frameAt(progress: number, viewport: Viewport): Box {
    const left = clamp(box.left, 5, viewport.width - 5);
    const top = clamp(box.top, viewport.top + 2, viewport.height - 4);
    const width = Math.max(1, Math.min(right(box), viewport.width - 5) - left);
    const height = Math.max(1, Math.min(bottom(box), viewport.height - 4) - top);
    return {
      left,
      top,
      width: between(Math.min(27, width), width, progress),
      height: between(Math.min(18, height), height, progress),
    };
  }

  function resizeAt(progress: number) {
    return between(node.hasAttribute("data-draw-wordmark") ? 0.66 : 0.77, 1, progress);
  }

  function strokeAt(progress: number) {
    if (mark === "quote")
      return {
        from: { x: box.left + 1, y: box.top },
        tip: { x: box.left + 1, y: between(box.top, bottom(box), progress) },
      };
    const y = bottom(box) - (mark ? 4 : 1);
    return { from: { x: box.left, y }, tip: { x: between(box.left, right(box), progress), y } };
  }

  function tip(progress: number): Point {
    if (action === "stroke") return strokeAt(progress).tip;
    if (action === "type") {
      const { point } = typeAt(lines, progress);
      return { x: box.left + point.x, y: box.top + point.y };
    }
    if (action === "frame" || action === "resize") {
      const frame =
        action === "frame" ? frameAt(progress, view) : scaleBox(box, resizeAt(progress));
      return { x: right(frame), y: bottom(frame) };
    }
    return { x: box.left + 10, y: box.top + box.height * 0.5 };
  }

  function settle() {
    if (!primed || settled) return;
    settled = true;
    delete node.dataset.drawing;
    node.style.removeProperty("--draw-opacity");
    node.style.removeProperty("--draw-scale");
    node.style.removeProperty("--draw-clip");
    scale = 1;
  }

  function paint(time: number) {
    if (retired) {
      settle();
      marks.remove();
      return;
    }
    if (!visible) return;
    const linear = phase(time, start, end);
    const progress = action === "type" ? linear : easeInOut(linear);
    const feedback =
      easeOut(phase(time, start - 42, start + 88)) * (1 - phase(time, end + 65, end + 250));
    if (selection) {
      const drawBox =
        action === "frame" ? frameAt(progress, view) : scaleBox(box, resizeAt(progress));
      selection.paint(drawBox, feedback, 0.75 * phase(linear, 0.6, 0.96), view);
    }
    if (stroke) {
      const { from, tip: endPoint } = strokeAt(progress);
      stroke.paint(from, endPoint, feedback * (mark ? 0.68 : 0.9));
    }
    if (typeCover) {
      const { row, point } = typeAt(lines, progress);
      typeCover.paint(box, lines, row, point.x, time >= start - 110 && linear < 1);
    }
    if (settled || projection) return;
    if (linear >= 1) {
      settle();
      return;
    }
    if (primed && time < start) return;
    if (!primed) node.dataset.drawing = action;
    primed = true;
    if (action === "type") {
      node.style.setProperty("--draw-clip", typeAt(lines, between(0.05, 1, progress)).clip);
    } else if (action === "resize" || mark) {
      if (!mark) scale = resizeAt(progress);
      node.style.setProperty("--draw-scale", String(mark ? between(0.02, 1, progress) : scale));
      if (!mark) node.style.setProperty("--draw-opacity", String(between(0.46, 1, progress)));
    } else {
      const silhouette = action === "frame" ? 0.31 : 0.27;
      node.style.setProperty("--draw-opacity", String(between(silhouette, 1, progress)));
    }
  }

  return {
    target,
    tip,
    measure,
    paint,
    settle,
    visible: () => visible,
  };
}

function gatherAt(anchor: Point, index: number, count: number) {
  const angle = (index / count) * Math.PI * 2 + Math.PI * 0.12;
  return {
    x: anchor.x + Math.cos(angle) * (78 + 13 * (index % 3)),
    y: anchor.y + Math.sin(angle) * (33 + 8 * (index % 2)),
  };
}

function group(parent: SVGElement) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "g");
  parent.append(node);
  return node;
}

export function createPlayback(
  layer: SVGElement,
  scene: HTMLElement,
  targets: Target[],
  priority: string[],
  viewport: Viewport,
  started: number,
  hero: boolean,
) {
  const stage = group(layer);
  stage.dataset.drawPlayback = scene.dataset.drawScene;
  const marks = group(stage);
  const cursors = group(stage);
  const drawings = targets.map((target, index) => createDrawing(target, marks, index));
  const assignments = hero
    ? priority.flatMap(
        (id) => drawings.find(({ target }) => target.node.dataset.heroDraw === id) ?? [],
      )
    : drawings;
  const wordmark = scene.querySelector<HTMLElement>("[data-draw-wordmark]");
  let anchor: Point;
  let view = viewport;
  let hasVisibleDrawing = false;

  function measure(next: Viewport, layoutChanged: boolean) {
    view = next;
    const bounds = scene.getBoundingClientRect();
    hasVisibleDrawing = false;
    if (!visibleHeight(bounds, view)) return;
    for (const drawing of drawings) {
      if (drawing.measure(view, scene, layoutChanged)) hasVisibleDrawing = true;
    }
    anchor = fitPoint(center(wordmark?.getBoundingClientRect() ?? bounds), view, 64);
  }

  const locale = (scene.closest("[lang]")?.getAttribute("lang") ?? "").startsWith("zh") ? 1 : 0;
  const count = hero ? heroCursorCount(viewport) : Math.min(8, assignments.length);
  function createActors() {
    const picks = hero ? assignments.filter((drawing) => drawing.visible()) : assignments;
    return Array.from({ length: count }, (_, index) => {
      const drawing = picks[index];
      const label = drawing ? labels[drawing.target.action][locale] : "";
      return { drawing, cursor: makeCursor(cursors, index, label) };
    });
  }
  let actors: ReturnType<typeof createActors> | undefined;
  const duration = hero ? 2430 : Math.max(...targets.map(({ end }) => end)) + 420;

  function drawActor(actor: ReturnType<typeof createActors>[number], index: number, time: number) {
    const target = actor.drawing;
    if (target && !target.visible()) {
      actor.cursor.remove();
      return;
    }
    const edge = edgePoint(index, count, view);
    const approach = hero ? 0 : (target?.target.start ?? 220) - 185;
    const enter = approach + (hero ? index * 16 : 0);
    const arrived = 385 + (index % 4) * 32;
    const gather = gatherAt(anchor, index, count);
    const start = target?.target.start ?? arrived + 240 + (index % 3) * 44;
    const end = target?.target.end ?? start + 320;
    const fade = end + (hero ? 190 : 92) + (index % 3) * 38;
    const leave = fade + 235;
    let point: Point;
    let tool: Tool = "arrow";
    const bend = (index % 2 ? -1 : 1) * (64 + (index % 3) * 21);
    const tip = (progress: number) => {
      if (target) return fitPoint(target.tip(progress), view, 4);
      const direction = index % 2 ? -1 : 1;
      return fitPoint(
        { x: gather.x + direction * (170 + index * 8), y: gather.y + 75 + (index % 4) * 29 },
        view,
      );
    };
    if (hero && time <= arrived) {
      point = arc(edge, gather, easeOut(phase(time, enter, arrived)), bend);
    } else if (time < start) {
      point = arc(
        hero ? gather : edge,
        tip(0),
        easeInOut(phase(time, hero ? arrived : enter, start)),
        bend * 0.65,
      );
    } else if (time < fade) {
      const progress = phase(time, start, end);
      point = tip(target?.target.action === "type" ? progress : easeInOut(progress));
      if (target) tool = tools[target.target.action];
    } else {
      point = arc(
        tip(1),
        edgePoint(index + 1, count + 1, view),
        easeInOut(phase(time, fade, leave)),
        -bend * 0.5,
      );
    }
    const opacity =
      easeOut(phase(time, enter, enter + 105)) * (1 - easeInOut(phase(time, fade, leave)));
    const tag = target
      ? phase(time, start, start + 82) * (1 - phase(time, start + 235, start + 360))
      : 0;
    actor.cursor.paint(point, tool, opacity, tag, view);
  }

  return {
    measure,
    paint(now: number) {
      const time = now - started;
      if (!hasVisibleDrawing) return "offscreen";
      if (time >= duration) return "complete";
      actors ??= createActors();
      for (const drawing of drawings) drawing.paint(time);
      for (const [index, actor] of actors.entries()) drawActor(actor, index, time);
      return "running";
    },
    finish() {
      for (const drawing of drawings) drawing.settle();
      stage.remove();
    },
  };
}
