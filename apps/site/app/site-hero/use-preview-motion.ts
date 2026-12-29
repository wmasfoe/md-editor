import { useEffect, type RefObject } from "react";

const MOTION_QUERY =
  "(min-width: 760px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";
const ENTER_RATIO = 0.56;
const EXIT_RATIO = 0.12;

// Each caret approaches, sets one part of the typography, then stays briefly at its endpoint.
const timings = [
  { enter: 0, land: 325, finish: 490, fade: 1010, end: 1280 },
  { enter: 155, land: 495, finish: 735, fade: 1080, end: 1370 },
  { enter: 325, land: 638, finish: 900, fade: 1140, end: 1460 },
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
  const quoteRect = quote.getBoundingClientRect();
  const markRect = mark.getBoundingClientRect();
  const titleEnd = { x: titleRect.right - origin.left + 4, y: titleRect.bottom - origin.top - 4 };
  const titleStart = offset(titleEnd, -42, -7);
  const quoteStart = { x: quoteRect.left - origin.left, y: quoteRect.top - origin.top };
  const quoteEnd = offset(quoteStart, 0, quoteRect.height);
  const markStart = { x: markRect.left - origin.left, y: markRect.bottom - origin.top };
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
        offset(markStart, -24, 71),
        offset(markStart, 59, 65),
        offset(markStart, -52, 16),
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

export function usePreviewMotion(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const paper = ref.current;
    if (!paper) return;
    const motion = window.matchMedia(MOTION_QUERY);
    if (!motion.matches || !window.IntersectionObserver || document.hidden) {
      paper.dataset.heroMotion = "complete";
      return;
    }

    const title = paper.querySelector<HTMLElement>("[data-hero-title]");
    const quote = paper.querySelector<HTMLElement>("[data-hero-quote]");
    const mark = paper.querySelector<HTMLElement>("[data-hero-mark]");
    const cursors = paper.querySelectorAll<SVGGElement>("[data-hero-cursor]");
    if (!title || !quote || !mark) return;

    const events = new AbortController();
    let frame = 0;
    let started = false;
    let complete = false;
    paper.dataset.heroMotion = "pending";

    const finish = () => {
      if (complete) return;
      complete = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      theme.disconnect();
      events.abort();
      paper.dataset.heroMotion = "complete";
      for (const node of [title, quote, mark, ...cursors]) {
        node.style.removeProperty("transform");
        node.style.removeProperty("opacity");
      }
    };

    const play = () => {
      const gestures = getGestures(paper, title, quote, mark);
      const start = performance.now();
      started = true;
      paper.dataset.heroMotion = "running";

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

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || complete) return;
        if (
          entry.boundingClientRect.bottom <= 0 ||
          (started && entry.intersectionRatio < EXIT_RATIO)
        ) {
          finish();
        } else if (!started && entry.intersectionRatio >= ENTER_RATIO) {
          play();
        }
      },
      { threshold: [0, EXIT_RATIO, ENTER_RATIO] },
    );
    const theme = new MutationObserver(finish);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    observer.observe(paper);

    const options = { capture: true, signal: events.signal };
    window.addEventListener("pointerdown", finish, options);
    window.addEventListener("keydown", finish, options);
    window.addEventListener("resize", finish, options);
    motion.addEventListener("change", finish, options);
    document.addEventListener("visibilitychange", finish, options);
    return finish;
  }, [ref]);
}
