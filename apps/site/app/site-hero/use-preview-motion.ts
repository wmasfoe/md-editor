import { useEffect, useRef, useState, type RefObject } from "react";

const MOTION_QUERY =
  "(min-width: 760px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
// Wait through brief drive-by exposure during a scroll or foreground transition.
const VISIBLE_DWELL_MS = 400;

// Each caret approaches, sets one part of the typography, then stays briefly at its endpoint.
const timings = [
  { enter: 0, land: 410, finish: 610, fade: 1280, end: 1610 },
  { enter: 195, land: 620, finish: 890, fade: 1400, end: 1740 },
  { enter: 390, land: 810, finish: 1110, fade: 1510, end: 1870 },
] as const;
const DURATION = timings[2].end;

type Point = { x: number; y: number };
type Curve = readonly [Point, Point, Point, Point];

function offset({ x, y }: Point, dx: number, dy: number): Point {
  return { x: x + dx, y: y + dy };
}

function fraction(time: number, from: number, to: number) {
  return Math.max(0, Math.min(1, (time - from) / (to - from)));
}

function ease(t: number) {
  return t * t * (3 - 2 * t);
}

function pointOnCurve([from, first, second, to]: Curve, t: number): Point {
  const u = 1 - t;
  return {
    x: u ** 3 * from.x + 3 * u ** 2 * t * first.x + 3 * u * t ** 2 * second.x + t ** 3 * to.x,
    y: u ** 3 * from.y + 3 * u ** 2 * t * first.y + 3 * u * t ** 2 * second.y + t ** 3 * to.y,
  };
}

function getGestures(
  paper: HTMLElement,
  title: HTMLElement,
  quote: HTMLElement,
  mark: HTMLElement,
) {
  const origin = paper.getBoundingClientRect();
  const titleRect = title.getBoundingClientRect();
  const quoteRect = quote.parentElement!.getBoundingClientRect();
  const markRect = mark.parentElement!.getBoundingClientRect();
  // Measure untransformed layout so resizing does not move the animated targets away from the text.
  const titleEnd = {
    x: titleRect.right - origin.left + 4,
    y: title.offsetTop + title.offsetHeight - 4,
  };
  const titleStart = offset(titleEnd, -42, -7);
  const quoteStart = { x: quoteRect.left - origin.left, y: quoteRect.top - origin.top };
  const quoteEnd = offset(quoteStart, 0, quoteRect.height);
  const markStart = { x: markRect.left - origin.left, y: markRect.bottom - origin.top - 6 };
  const markEnd = offset(markStart, markRect.width, 0);

  // Geometry is read once, before any writes. The strokes follow real DOM bounds in either language.
  return [
    {
      approach: [
        offset(titleStart, 148, -26),
        offset(titleStart, 109, -55),
        offset(titleStart, -34, -28),
        titleStart,
      ],
      stroke: [titleStart, offset(titleStart, 10, 8), offset(titleEnd, -14, 6), titleEnd],
      tilt: -9,
    },
    {
      approach: [
        offset(quoteStart, -89, -36),
        offset(quoteStart, -131, 22),
        offset(quoteStart, -15, -25),
        quoteStart,
      ],
      stroke: [
        quoteStart,
        offset(quoteStart, 0, quoteRect.height / 3),
        offset(quoteStart, 0, (quoteRect.height * 2) / 3),
        quoteEnd,
      ],
      tilt: 6,
    },
    {
      approach: [
        offset(markStart, -28, -49),
        offset(markStart, 56, -40),
        offset(markStart, -56, -9),
        markStart,
      ],
      stroke: [
        markStart,
        offset(markStart, markRect.width / 3, 0),
        offset(markStart, (markRect.width * 2) / 3, 0),
        markEnd,
      ],
      tilt: -5,
    },
  ] satisfies { approach: Curve; stroke: Curve; tilt: number }[];
}

function targetIsVisible(paper: HTMLElement, { left, right, top, bottom }: DOMRect) {
  if (right <= left || bottom <= top || top < 0 || bottom > window.innerHeight) return false;
  const x = (left + right) / 2;
  // Hit testing accounts for the site's sticky header and other foreground surfaces.
  return [top + 1, bottom - 1].every((y) => paper.contains(document.elementFromPoint(x, y)));
}

export function usePreviewMotion(ref: RefObject<HTMLElement | null>, html: string) {
  const replay = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const paper = ref.current;
    if (!paper) return;
    const title = paper.querySelector<HTMLElement>("[data-hero-title]");
    const quote = paper.querySelector<HTMLElement>("[data-hero-quote]");
    const mark = paper.querySelector<HTMLElement>("[data-hero-mark]");
    const cursors = paper.querySelectorAll<SVGGElement>("[data-hero-cursor]");
    if (!title || !quote || !mark || cursors.length !== timings.length) return;

    const motion = window.matchMedia(MOTION_QUERY);
    const root = document.documentElement;
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    let frame = 0;
    let visibilityFrame = 0;
    let visibleSince: number | undefined;
    let lastPosition = "";
    let manual = false;
    let gestures: ReturnType<typeof getGestures>;
    let fontsReady = false;
    let wantsPlayback = true;
    let running = false;
    let theme = root.dataset.theme;

    const showState = () => {
      paper.dataset.heroMotion = running
        ? "running"
        : wantsPlayback && motion.matches
          ? "pending"
          : "complete";
    };

    const finish = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      running = false;
      visibleSince = undefined;
      showState();
      for (const node of [title, quote, mark, ...cursors]) {
        node.style.removeProperty("transform");
        node.style.removeProperty("opacity");
      }
    };

    const play = (start: number) => {
      wantsPlayback = false;
      running = true;
      showState();
      gestures = getGestures(paper, title, quote, mark);

      const draw = (now: number) => {
        const elapsed = now - start;
        if (elapsed >= DURATION) {
          finish();
          return;
        }

        for (const [index, gesture] of gestures.entries()) {
          const cursor = cursors[index];
          const { enter, land, finish: strokeEnd, fade, end } = timings[index];
          const arrival = fraction(elapsed, enter, land);
          const stroke = ease(fraction(elapsed, land, strokeEnd));
          const point =
            arrival < 1
              ? pointOnCurve(gesture.approach, ease(arrival))
              : pointOnCurve(gesture.stroke, stroke);
          const tilt = gesture.tilt * (1 - stroke);
          cursor.style.transform = `translate(${point.x}px, ${point.y}px) rotate(${tilt}deg)`;
          cursor.style.opacity = String(
            ease(fraction(elapsed, enter, enter + 92)) * (1 - ease(fraction(elapsed, fade, end))),
          );
        }

        const typeset = ease(fraction(elapsed, timings[0].land, timings[0].finish));
        const quoteLine = ease(fraction(elapsed, timings[1].land, timings[1].finish));
        const underline = ease(fraction(elapsed, timings[2].land, timings[2].finish));
        title.style.transform = `translateY(${(1 - typeset) * 3}px)`;
        title.style.opacity = String(0.78 + typeset * 0.22);
        quote.style.transform = `scaleY(${quoteLine})`;
        mark.style.transform = `scaleX(${underline})`;
        frame = requestAnimationFrame(draw);
      };

      draw(start);
    };

    const isForeground = () => document.visibilityState === "visible" && document.hasFocus();

    const check = (now: number) => {
      visibilityFrame = 0;
      if (!isForeground() || !motion.matches) {
        if (running) finish();
        visibleSince = undefined;
        return;
      }

      const titleRect = title.getBoundingClientRect();
      const markRect = mark.getBoundingClientRect();
      if (running) {
        // Modest scrolls may clip one target briefly. Stop only when the scene leaves view.
        if (markRect.bottom <= 0 || titleRect.top >= window.innerHeight) finish();
        return;
      }

      const targets = [titleRect, quote.getBoundingClientRect(), markRect];
      const showAll =
        markRect.bottom + 16 <= window.innerHeight &&
        targets.every((rect) => targetIsVisible(paper, rect));
      // An explicit replay remains usable even when the entire scene cannot fit.
      const showPart = manual && targets.some((rect) => targetIsVisible(paper, rect));
      if (!wantsPlayback || !fontsReady || (!showAll && !showPart)) {
        visibleSince = undefined;
        return;
      }
      const position = targets
        .map(({ left, top }) => `${Math.round(left)},${Math.round(top)}`)
        .join(";");
      if (position !== lastPosition) {
        lastPosition = position;
        visibleSince = now;
      }
      visibleSince ??= now;
      if (now - visibleSince >= VISIBLE_DWELL_MS) play(now);
      else schedule();
    };

    const schedule = () => {
      if (!events.signal.aborted && !visibilityFrame && (wantsPlayback || running)) {
        visibilityFrame = requestAnimationFrame(check);
      }
    };

    replay.current = () => {
      if (!motion.matches) return;
      wantsPlayback = true;
      manual = true;
      finish();
      const top = title.getBoundingClientRect().top;
      const bottom = mark.getBoundingClientRect().bottom + 16;
      if (
        top < 0 ||
        bottom > window.innerHeight ||
        !targetIsVisible(paper, title.getBoundingClientRect())
      ) {
        window.scrollBy({ top: (top + bottom - window.innerHeight) / 2, behavior: "instant" });
      }
      schedule();
    };
    setReady(true);
    showState();

    const onForegroundChange = () => {
      if (!isForeground()) {
        visibleSince = undefined;
        if (running) finish();
      } else {
        schedule();
      }
    };
    const watchTheme = new MutationObserver(() => {
      const next = root.dataset.theme;
      if (theme === next) return; // Hydration may write the already resolved theme again.
      theme = next;
      if (running) finish();
      else schedule();
    });
    watchTheme.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    const resize = new ResizeObserver(() => {
      if (running) gestures = getGestures(paper, title, quote, mark);
      schedule();
    });
    resize.observe(paper);
    window.addEventListener("scroll", schedule, { ...options, capture: true });
    window.addEventListener("resize", schedule, options);
    window.addEventListener("focus", onForegroundChange, options);
    window.addEventListener("blur", onForegroundChange, options);
    document.addEventListener("visibilitychange", onForegroundChange, options);
    paper.addEventListener(
      "selectstart",
      () => {
        if (running) finish();
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && running) finish();
      },
      options,
    );
    motion.addEventListener(
      "change",
      () => {
        finish();
        schedule();
      },
      options,
    );
    void document.fonts.ready.then(() => {
      fontsReady = true;
      schedule();
    });

    return () => {
      replay.current = null;
      cancelAnimationFrame(visibilityFrame);
      watchTheme.disconnect();
      resize.disconnect();
      events.abort();
      finish();
    };
  }, [ref, html]);

  return ready ? () => replay.current?.() : undefined;
}
