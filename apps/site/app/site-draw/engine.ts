import { fitPoint, phase, visibleHeight, type Point, type Viewport } from "./geometry";
import { makeCursor } from "./overlay";
import { createPlayback, isAction, type Action, type Playback, type Target } from "./timeline";
import { createWritingCursors } from "./writing-cursors";

const mediaQuery =
  "(min-width: 768px) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
const sceneNames = ["hero", "details", "theme", "mdx", "ai"] as const;
const viewportDelay = 100;
type SceneName = (typeof sceneNames)[number];
const controls =
  "a, button, input, textarea, select, summary, [role='button'], [role='tab'], [contenteditable], .cm-editor";
const sceneSelector = "[data-draw-scene]";
const formattedEditor = ".cm-md-editor--wysiwyg";

// The hero has a directed sequence. Subsequent scenes are driven solely by their markers.
const heroShots = [
  ["wordmark", "resize", 520, 775],
  ["headline", "resize", 615, 1010],
  ["button", "frame", 727, 1035],
  ["window", "frame", 880, 1310],
  ["sidebar", "frame", 1070, 1450],
  ["document-title", "type", 1150, 1500],
  ["opening", "reveal", 1280, 1640],
  ["outline", "frame", 1370, 1710],
  ["quote", "stroke", 1410, 1760],
  ["highlight", "stroke", 1550, 1880],
  ["ending", "reveal", 1630, 1930],
] as const satisfies readonly (readonly [string, Action, number, number])[];
const heroPriority = [
  "wordmark",
  "headline",
  "window",
  "button",
  "sidebar",
  "quote",
  "document-title",
  "highlight",
  "outline",
  "opening",
  "ending",
];

function sceneName(value: string | undefined): SceneName | undefined {
  return sceneNames.find((name) => name === value);
}

type Scene = {
  element: HTMLElement;
  name: SceneName;
  played: WeakSet<HTMLElement>;
  projected: WeakSet<HTMLElement>;
  interacted?: boolean;
  enteredAt?: number;
};

function drawTargets({ element, name, played, projected }: Scene, viewport: Viewport): Target[] {
  if (name === "hero") {
    const targets = heroShots.flatMap(([id, action, start, end]) => {
      const node = element.querySelector<HTMLElement>(`[data-hero-draw="${id}"]`);
      return node && node.getBoundingClientRect().width ? [{ node, action, start, end }] : [];
    });
    return targets.some(({ node }) => visibleHeight(node.getBoundingClientRect(), viewport) > 0)
      ? targets
      : [];
  }
  const targets = [...element.querySelectorAll<HTMLElement>("[data-draw]")].flatMap((node) => {
    const action = node.dataset.draw;
    if (!isAction(action) || node.closest(".cm-editor") || node.closest(sceneSelector) !== element)
      return [];
    const needsProjection =
      name === "mdx" && node.hasAttribute("data-draw-mdx-stage") && !projected.has(node);
    if (played.has(node) && !needsProjection) return [];
    if (visibleHeight(node.getBoundingClientRect(), viewport) < 12) return [];
    return [{ node, action, needsProjection }];
  });
  return targets.flatMap(({ node, action, needsProjection }, index) => {
    const start = 215 + Math.floor(index / 3) * 150 + (index % 3) * 50;
    const end = start + (action === "type" ? 335 : 295);
    const outer = played.has(node) ? [] : [{ node, action, start, end }];
    if (!needsProjection) return outer;
    const innerStart = outer.length ? end : start;

    // A projected line must belong to the formatted editor and be exposed by its scrollport.
    // A line outside that clip can still report an on-screen client rectangle.
    const editor = node.querySelector(formattedEditor);
    const scrollport = editor?.querySelector(".cm-scroller");
    if (!editor || !scrollport) return outer;
    const clip = scrollport.getBoundingClientRect();
    const contentView = {
      ...viewport,
      top: Math.max(viewport.top, clip.top),
      height: Math.min(viewport.height, clip.bottom),
    };
    const paragraph = [
      ...editor.querySelectorAll<HTMLElement>(".cm-line:not(.cm-md-heading, .cm-md-code-line)"),
    ].find((line) => {
      const bounds = line.getBoundingClientRect();
      return (
        line.textContent?.trim() &&
        bounds.height > 0 &&
        visibleHeight(bounds, contentView) >= Math.min(bounds.height, 24)
      );
    });
    const callout = [...editor.querySelectorAll<HTMLElement>(".cm-md-mdx-widget--callout")].find(
      (widget) => visibleHeight(widget.getBoundingClientRect(), contentView) >= 24,
    );
    return [
      ...outer,
      ...(paragraph
        ? [
            {
              node: paragraph,
              action: "type" as const,
              start: innerStart + 35,
              end: innerStart + 405,
              projection: node,
              scrollport,
            },
          ]
        : []),
      ...(callout
        ? [
            {
              node: callout,
              action: "frame" as const,
              start: innerStart + 145,
              end: innerStart + 485,
              projection: node,
              scrollport,
            },
          ]
        : []),
    ];
  });
}

function isControl(node: Element | null) {
  return Boolean(node?.closest(controls));
}

function markComplete(scene: Scene) {
  scene.element.dataset.drawState = "complete";
}

export function mountDrawing(root: HTMLElement, layer: SVGSVGElement) {
  const motion = window.matchMedia(mediaQuery);
  const events = new AbortController();
  const options = { signal: events.signal, passive: true, capture: true };
  const header = document.querySelector(".site-header");
  const scenes = new Map<HTMLElement, Scene>();
  const near = new Set<HTMLElement>();
  const active = new Map<Scene, { playback: Playback; targets: Target[] }>();
  const writingCursors = createWritingCursors(layer);
  let writing: HTMLElement | null = null;
  let heroPlayed = false;
  let heroCompleted = false;
  let frame = 0;
  let dirty = true;
  let bonusUsed = false;
  let bonus:
    | { cursor: ReturnType<typeof makeCursor>; position: Point; target: Point; started: number }
    | undefined;

  function viewport(): Viewport {
    return {
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
      top: header?.getBoundingClientRect().bottom ?? 0,
    };
  }

  function stopBonus() {
    bonus?.cursor.remove();
    bonus = undefined;
  }

  function finish(scene: Scene) {
    const drawing = active.get(scene);
    if (!drawing) return;
    const { playback, targets } = drawing;
    active.delete(scene);
    for (const { node } of targets) resize?.unobserve(node);
    playback.finish();
    markComplete(scene);
  }

  function finishAll() {
    for (const scene of active.keys()) finish(scene);
  }

  function request() {
    if (!frame && motion.matches && document.visibilityState === "visible")
      frame = requestAnimationFrame(tick);
  }

  function refresh() {
    dirty = true;
    request();
  }

  function register() {
    writing = root.querySelector('[data-draw-scene="writing"]');
    for (const [element, scene] of scenes) {
      if (root.contains(element)) continue;
      finish(scene);
      intersection?.unobserve(element);
      resize?.unobserve(element);
      near.delete(element);
      scenes.delete(element);
    }
    for (const element of root.querySelectorAll<HTMLElement>(sceneSelector)) {
      const name = sceneName(element.dataset.drawScene);
      if (!name || scenes.has(element)) continue;
      scenes.set(element, { element, name, played: new WeakSet(), projected: new WeakSet() });
      intersection?.observe(element);
      resize?.observe(element);
      // Initial paint can run before IntersectionObserver delivers its first batch.
      near.add(element);
    }
    refresh();
  }

  function begin(scene: Scene, targets: Target[], view: Viewport, now: number) {
    stopBonus();
    if (scene.name === "hero") heroPlayed = true;
    for (const { node, projection } of targets) {
      if (projection) scene.projected.add(projection);
      else scene.played.add(node);
      resize?.observe(node);
    }
    const playback = createPlayback(
      layer,
      scene.element,
      targets,
      heroPriority,
      view,
      now,
      scene.name === "hero",
    );
    active.set(scene, { playback, targets });
    scene.element.dataset.drawState = "running";
  }

  function consider(now: number, view: Viewport) {
    const starting: { scene: Scene; targets: Target[] }[] = [];
    let waiting = false;
    for (const scene of scenes.values()) {
      if (active.has(scene) || scene.interacted || (scene.name === "hero" && heroPlayed)) continue;
      if (!near.has(scene.element)) continue;
      const box = scene.element.getBoundingClientRect();
      const visible = visibleHeight(box, view);
      if (visible < (scene.name === "hero" ? 1 : Math.max(1, Math.min(96, box.height * 0.25)))) {
        scene.enteredAt = undefined;
        continue;
      }
      // The first visible frame sets the deadline, including while the page keeps moving.
      scene.enteredAt ??= now;
      if (scene.name !== "hero" && now - scene.enteredAt < viewportDelay) {
        waiting = true;
        continue;
      }
      const targets = drawTargets(scene, view);
      if (targets.length) starting.push({ scene, targets });
    }
    return { starting, waiting };
  }

  function drawBonus(now: number, view: Viewport) {
    if (!bonus) return false;
    const elapsed = now - bonus.started;
    const next = fitPoint(bonus.target, view);
    bonus.position.x += (next.x - bonus.position.x) * 0.22;
    bonus.position.y += (next.y - bonus.position.y) * 0.22;
    const under = document.elementFromPoint(bonus.position.x, bonus.position.y);
    if (
      elapsed >= 690 ||
      !under?.closest('[data-draw-scene="hero"]') ||
      under.closest("[data-hero-content]") ||
      isControl(under)
    ) {
      stopBonus();
      return false;
    }
    bonus.cursor.paint(
      bonus.position,
      "arrow",
      0.68 * phase(elapsed, 0, 95) * (1 - phase(elapsed, 390, 690)),
      0,
      view,
    );
    return true;
  }

  function tick(now: number) {
    frame = 0;
    if (!motion.matches || document.visibilityState !== "visible") {
      still();
      return;
    }
    const view = viewport();
    const { starting, waiting } = consider(now, view);
    for (const { scene, targets } of starting) begin(scene, targets, view, now);

    // Sample current geometry together before writing any frame's drawing styles.
    const hadPlayback = active.size > 0;
    for (const { playback } of active.values()) playback.measure(view, dirty);
    for (const [scene, { playback }] of active) {
      const state = playback.paint(now);
      if (state === "running") continue;
      if (scene.name === "hero" && state === "complete") heroCompleted = true;
      finish(scene);
    }
    dirty = false;
    writingCursors.paint(writing, view);
    const following = drawBonus(now, view);
    if (hadPlayback || waiting || following) request();
  }

  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(refresh) : undefined;
  const intersection =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const element = entry.target as HTMLElement;
            if (entry.isIntersecting) near.add(element);
            else {
              near.delete(element);
              const scene = scenes.get(element);
              if (scene) scene.enteredAt = undefined;
            }
          }
          refresh();
        })
      : undefined;
  const structure = new MutationObserver((mutations) => {
    // Ignore editor row churn. Lazy mounts replace or populate an annotated stage outside CM.
    if (
      mutations.some(
        ({ target, attributeName }) =>
          attributeName !== "data-writing-progress" &&
          (!(target instanceof Element) || !target.closest(".cm-editor")),
      )
    ) {
      register();
    } else if (mutations.some(({ attributeName }) => attributeName === "data-writing-progress")) {
      request();
    }
  });
  structure.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-draw",
      "data-draw-mdx-stage",
      "data-draw-scene",
      "data-writing-progress",
    ],
  });
  let theme = document.documentElement.dataset.theme;
  const watchTheme = new MutationObserver(() => {
    const next = document.documentElement.dataset.theme;
    if (next === theme) return;
    theme = next;
    finishAll();
    writingCursors.finish();
    stopBonus();
    refresh();
  });
  watchTheme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  function still() {
    cancelAnimationFrame(frame);
    frame = 0;
    finishAll();
    writingCursors.finish();
    stopBonus();
    for (const scene of scenes.values()) scene.enteredAt = undefined;
  }

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState !== "visible") still();
      else refresh();
    },
    options,
  );
  motion.addEventListener(
    "change",
    () => {
      still();
      if (motion.matches) refresh();
    },
    { signal: events.signal },
  );
  window.addEventListener(
    "scroll",
    (event) => {
      if (event.target !== document && event.target !== window) {
        if (event.target instanceof Element && isControl(event.target)) {
          const element = event.target.closest<HTMLElement>(sceneSelector);
          const scene = element && scenes.get(element);
          if (scene) finish(scene);
        }
        return;
      }
      stopBonus();
      request();
    },
    options,
  );
  window.addEventListener("resize", refresh, options);
  document.fonts?.addEventListener("loadingdone", refresh, { signal: events.signal });

  function stopForInteraction(event: Event) {
    finishAll();
    writingCursors.finish();
    stopBonus();
    if (event.target instanceof Element) {
      const element = event.target.closest<HTMLElement>(sceneSelector);
      const scene = element && scenes.get(element);
      if (!scene) return;
      if (scene.name === "hero") heroPlayed = true;
      else scene.interacted = true;
      markComplete(scene);
    }
  }

  for (const type of ["pointerdown", "focusin", "selectstart", "beforeinput"])
    root.addEventListener(type, stopForInteraction, options);
  document.addEventListener("keydown", stopForInteraction, options);

  root.addEventListener(
    "pointermove",
    (event) => {
      if (
        event.pointerType !== "mouse" ||
        !motion.matches ||
        !heroCompleted ||
        active.size > 0 ||
        event.buttons ||
        !(event.target instanceof Element) ||
        isControl(event.target)
      ) {
        stopBonus();
        return;
      }
      if (
        !event.target.closest('[data-draw-scene="hero"]') ||
        event.target.closest("[data-hero-content]")
      ) {
        stopBonus();
        return;
      }
      const x = event.clientX + 23;
      const y = event.clientY + 19;
      if (!bonus && !bonusUsed) {
        bonusUsed = true;
        bonus = {
          cursor: makeCursor(layer, 0, ""),
          position: { x: x + 17, y: y + 13 },
          target: { x, y },
          started: performance.now(),
        };
      }
      if (bonus) {
        bonus.target = { x, y };
        request();
      }
    },
    options,
  );
  root.addEventListener("pointerleave", stopBonus, { signal: events.signal, passive: true });

  register();
  return () => {
    events.abort();
    still();
    resize?.disconnect();
    intersection?.disconnect();
    structure.disconnect();
    watchTheme.disconnect();
  };
}
