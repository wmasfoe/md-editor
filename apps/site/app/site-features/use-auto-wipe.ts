"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { usePrefersReducedMotion, type LocalScrollMode } from "./use-local-scroll";

/** A window's center crosses this viewport line on the way up. */
export const AUTO_WIPE_VIEWPORT_LINE = 0.6;

type WipeOrigin = "auto" | "manual";
type Visit = "waiting" | "crossed" | "settled";

interface WipeState {
  readonly mode: LocalScrollMode;
  readonly animating: boolean;
  readonly animationKey: number;
  readonly origin: WipeOrigin;
  readonly autoPlayed: boolean;
}

const INITIAL_WIPE: WipeState = {
  mode: "source",
  animating: false,
  animationKey: 0,
  origin: "auto",
  autoPlayed: false,
};

/** 查找文档中首个普通正文段落的字符起点，用于移开首行标题光标而不暴露 `#`。 */
export function findFirstPlainProseOffset(markdown: string): number {
  let offset = 0;
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !/^(?:#{1,6}\s|>|[-*+]\s|\d+\.\s|```|~~~|<|:::)/u.test(trimmed)) {
      return offset;
    }
    offset += line.length + 1;
  }
  return markdown.length;
}

export function useAutoWipe(rootRef: RefObject<HTMLDivElement | null>, editorReady: boolean) {
  const reducedMotion = usePrefersReducedMotion();
  const [wipe, setWipe] = useState(INITIAL_WIPE);
  const current = useRef(INITIAL_WIPE);
  const userOwned = useRef(false);
  const visit = useRef<Visit>("waiting");
  const position = useRef<{ y: number; center: number; down: boolean } | null>(null);

  const update = useCallback((next: WipeState) => {
    current.current = next;
    setWipe(next);
  }, []);

  const finishAnimation = useCallback(() => {
    if (current.current.animating) update({ ...current.current, animating: false });
  }, [update]);

  const interrupt = useCallback(() => {
    userOwned.current = true;
    const state = current.current;
    if (state.animating && state.origin === "auto") {
      // The source editor still owns focus during the sweep.
      update({ ...state, mode: "source", animating: false });
    }
  }, [update]);

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      userOwned.current = true;
      const state = current.current;
      const takingOverAuto = state.animating && state.origin === "auto";
      update({
        ...state,
        mode: next,
        origin: "manual",
        animating: editorReady && !reducedMotion && !takingOverAuto && state.mode !== next,
        animationKey: state.animationKey + 1,
      });
    },
    [editorReady, reducedMotion, update],
  );

  const measure = useCallback(
    (fromScroll: boolean) => {
      const root = rootRef.current;
      if (!root) return;
      const { top, bottom } = root.getBoundingClientRect();
      const height = window.innerHeight;
      const y = Math.max(0, window.scrollY);
      const center = (top + bottom) / 2 / height;
      const previous = position.current;
      const down = fromScroll && previous && y !== previous.y ? y > previous.y : !!previous?.down;
      position.current = { y, center, down };

      const visible = top < height && bottom > 0;
      if (userOwned.current || reducedMotion) return;

      if (top >= height) {
        // Rearm only after the entire window goes back below the viewport.
        visit.current = "waiting";
        if (current.current.mode !== "source") {
          update({ ...INITIAL_WIPE, animationKey: current.current.animationKey });
        }
        return;
      }
      if (visit.current === "settled") return;

      if (center > AUTO_WIPE_VIEWPORT_LINE) {
        visit.current = "waiting";
      } else if (
        fromScroll &&
        previous &&
        y > previous.y &&
        previous.center > AUTO_WIPE_VIEWPORT_LINE
      ) {
        visit.current = "crossed";
      }
      if (visit.current !== "crossed") return;
      if (!visible || document.hidden) {
        // A skipped window must not play later on the reverse pass or when a chunk resolves.
        visit.current = "settled";
        return;
      }
      if (!down || !editorReady || root.contains(document.activeElement)) return;

      visit.current = "settled";
      const state = current.current;
      update({
        mode: "preview",
        origin: "auto",
        animating: true,
        autoPlayed: true,
        animationKey: state.animationKey + 1,
      });
    },
    [editorReady, reducedMotion, rootRef, update],
  );

  useLayoutEffect(() => {
    if (reducedMotion) {
      const state = current.current;
      update({ ...state, mode: userOwned.current ? state.mode : "preview", animating: false });
    } else if (
      !userOwned.current &&
      !current.current.autoPlayed &&
      current.current.mode === "preview"
    ) {
      update(INITIAL_WIPE);
    }

    const onScroll = () => measure(true);
    const onGeometryChange = () => measure(false);
    // This also retries a crossed line when the editors finish mounting. It always reads live geometry.
    onGeometryChange();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onGeometryChange);
    document.addEventListener("visibilitychange", onGeometryChange);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onGeometryChange);
      document.removeEventListener("visibilitychange", onGeometryChange);
    };
  }, [measure, reducedMotion, update]);

  return { ...wipe, selectManual, interrupt, finishAnimation };
}
