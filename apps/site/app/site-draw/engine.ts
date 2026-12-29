import { fitPoint, phase, visibleHeight, type Point, type Viewport } from "./geometry";
import { makeCursor } from "./overlay";
import { createPlayback, isAction, type Action, type Playback, type Target } from "./timeline";

const mediaQuery =
  "(min-width: 768px) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
const dwell = { writing: 175, details: 205, theme: 230, mdx: 260, ai: 305 } as const;
type SceneName = keyof typeof dwell | "hero";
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
  if (value === "hero" || (value && Object.hasOwn(dwell, value))) return value as SceneName;
}

type Scene = {
  element: HTMLElement;
  name: SceneName;
  played: WeakSet<HTMLElement>;
  projected: WeakSet<HTMLElement>;
  interacted?: boolean;
  since?: number;
  position?: string;
};

function drawTargets({ element, name, played, projected }: Scene, viewport: Viewport): Target[] {
  if (name === "hero") {
    return heroShots.flatMap(([id, action, start, end]) => {
      const node = element.querySelector<HTMLElement>(`[data-hero-draw="${id}"]`);
      return node && node.getBoundingClientRect().width ? [{ node, action, start, end }] : [];
    });
  }
  const targets = [...element.querySelectorAll<HTMLElement>("[data-draw]")].flatMap((node) => {
    const action = node.dataset.draw;
    if (!isAction(action) || node.closest(".cm-editor") || node.closest(sceneSelector) !== element)
      return [];
    if (visibleHeight(node.getBoundingClientRect(), viewport) < 12) return [];
    const needsProjection =
      name === "mdx" && node.hasAttribute("data-draw-mdx-stage") && !projected.has(node);
    return played.has(node) && !needsProjection ? [] : [{ node, action, needsProjection }];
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
    const scrollport = editor?.querySelector(".cm-scroller")?.getBoundingClientRect();
    if (!editor || !scrollport) return outer;
    const contentView = {
      ...viewport,
      top: Math.max(viewport.top, scrollport.top),
      height: Math.min(viewport.height, scrollport.bottom),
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
  scene.since = undefined;
  scene.position = undefined;
}

export function mountDrawing(root: HTMLElement, layer: SVGSVGElement) {
  const motion = window.matchMedia(mediaQuery);
  const events = new AbortController();
  const options = { signal: events.signal, passive: true, capture: true };
  const header = document.querySelector(".site-header");
  const scenes = new Map<HTMLElement, Scene>();
  const near = new Set<HTMLElement>();
  let active: { scene: Scene; playback: Playback; targets: Target[] } | undefined;
  let heroPlayed = false;
  let heroCompleted = false;
  let frame = 0;
  let dirty = true;
  let lastScroll = -Infinity;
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

  function showStatus(value: boolean) {
    for (const replay of root.querySelectorAll<HTMLButtonElement>("[data-draw-replay]"))
      replay.hidden = !value;
  }

  function stopBonus() {
    bonus?.cursor.remove();
    bonus = undefined;
  }

  function finish(completed = false) {
    if (!active) return;
    const { scene, playback, targets } = active;
    active = undefined;
    for (const { node } of targets) resize?.unobserve(node);
    playback.finish();
    markComplete(scene);
    if (scene.name === "hero" && completed) heroCompleted = true;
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
    for (const [element] of scenes) {
      if (root.contains(element)) continue;
      if (active?.scene.element === element) finish();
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
    active = { scene, playback, targets };
    scene.element.dataset.drawState = "running";
    playback.paint(now);
  }

  function consider(now: number, view: Viewport) {
    let waiting = false;
    for (const scene of scenes.values()) {
      if (scene.interacted || (scene.name === "hero" && heroPlayed)) continue;
      if (!near.has(scene.element)) continue;
      const box = scene.element.getBoundingClientRect();
      const visible = visibleHeight(box, view);
      if (visible < (scene.name === "hero" ? 1 : Math.max(1, Math.min(96, box.height * 0.25)))) {
        scene.since = undefined;
        continue;
      }
      const position = `${Math.round(box.left)}:${Math.round(box.top)}:${Math.round(box.width)}:${Math.round(box.height)}`;
      if (scene.position !== position) {
        scene.position = position;
        scene.since = now;
      }
      scene.since ??= now;
      const delay = scene.name === "hero" ? 0 : dwell[scene.name];
      if (delay && now - Math.max(lastScroll, scene.since) < delay) {
        waiting = true;
        continue;
      }
      const targets = drawTargets(scene, view);
      if (!targets.length) continue;
      begin(scene, targets, view, now);
      return true;
    }
    return waiting;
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
    if (active) {
      // CodeMirror can replace a projected node without changing the surrounding layout.
      if (
        active.targets.some(({ node, projection }) => projection && !node.closest(formattedEditor))
      )
        finish();
      if (
        active &&
        dirty &&
        (!visibleHeight(active.scene.element.getBoundingClientRect(), view) ||
          active.targets.some(({ node }) => !node.isConnected) ||
          !active.targets.some(({ node }) => visibleHeight(node.getBoundingClientRect(), view) > 0))
      )
        finish();
      if (active) {
        if (dirty) active.playback.measure(view);
        if (!active.playback.paint(now)) finish(true);
      }
    }
    dirty = false;
    const more = active ? true : consider(now, view);
    const following = drawBonus(now, view);
    if (more || following) request();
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
              if (scene) scene.since = undefined;
              if (active?.scene.element === element) finish();
            }
          }
          refresh();
        })
      : undefined;
  const structure = new MutationObserver((mutations) => {
    // Ignore editor row churn. Lazy mounts replace or populate an annotated stage outside CM.
    if (
      mutations.some(({ target }) => !(target instanceof Element) || !target.closest(".cm-editor"))
    )
      register();
  });
  structure.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-draw", "data-draw-mdx-stage", "data-draw-scene"],
  });
  let theme = document.documentElement.dataset.theme;
  const watchTheme = new MutationObserver(() => {
    const next = document.documentElement.dataset.theme;
    if (next === theme) return;
    theme = next;
    finish();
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
    finish();
    stopBonus();
    for (const scene of scenes.values()) scene.since = undefined;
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
      showStatus(motion.matches);
      if (motion.matches) refresh();
    },
    { signal: events.signal },
  );
  window.addEventListener(
    "scroll",
    (event) => {
      if (event.target !== document && event.target !== window) {
        if (
          active &&
          event.target instanceof Element &&
          active.scene.element.contains(event.target) &&
          isControl(event.target)
        )
          finish();
        return;
      }
      lastScroll = performance.now();
      stopBonus();
      refresh();
    },
    options,
  );
  window.addEventListener("resize", refresh, options);
  document.fonts?.addEventListener("loadingdone", refresh, { signal: events.signal });

  function stopForInteraction(event: Event) {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-draw-replay]") &&
      event.type !== "focusin"
    )
      return;
    finish();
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
  root.addEventListener(
    "wheel",
    (event) => {
      if (event.target instanceof Element && isControl(event.target)) stopForInteraction(event);
    },
    options,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key !== "Escape" &&
        event.target instanceof Element &&
        event.target.closest("[data-draw-replay]")
      )
        return;
      stopForInteraction(event);
    },
    options,
  );
  root.addEventListener(
    "click",
    (event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest("[data-draw-replay]") ||
        !motion.matches
      )
        return;
      finish();
      const hero = root.querySelector<HTMLElement>('[data-draw-scene="hero"]');
      if (!hero) return;
      heroPlayed = false;
      if (hero.getBoundingClientRect().top < viewport().top)
        hero.scrollIntoView({ block: "start", behavior: "instant" });
      near.add(hero);
      refresh();
    },
    options,
  );

  root.addEventListener(
    "pointermove",
    (event) => {
      if (
        event.pointerType !== "mouse" ||
        !motion.matches ||
        !heroCompleted ||
        active ||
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
  showStatus(motion.matches);
  return () => {
    events.abort();
    still();
    resize?.disconnect();
    intersection?.disconnect();
    structure.disconnect();
    watchTheme.disconnect();
    showStatus(false);
  };
}
