"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { SiteLiveEditorModeController } from "./site-live-editor";
import {
  clamp,
  isElementOutOfView,
  stickyScrollProgress,
  type LocalScrollMode,
} from "./use-local-scroll";

const HINT_START = 0.35;
const HINT_END = 0.6;
const SHOW_TYPESET = 0.5;
const SHOW_SOURCE = 0.44;

/** A deadband keeps fractional scroll reversals from repeatedly rebuilding the view. */
export function nextWritingMode(mode: LocalScrollMode, progress: number): LocalScrollMode {
  if (progress >= SHOW_TYPESET) return "preview";
  if (progress <= SHOW_SOURCE) return "source";
  return mode;
}

export function writingHintProgress(progress: number): number | undefined {
  if (progress <= HINT_START || progress >= HINT_END) return undefined;
  return (progress - HINT_START) / (HINT_END - HINT_START);
}

export function useWritingScroll(
  trackRef: RefObject<HTMLDivElement | null>,
  pinRef: RefObject<HTMLDivElement | null>,
  rootRef: RefObject<HTMLDivElement | null>,
) {
  const [mode, setMode] = useState<LocalScrollMode>("source");
  const modeRef = useRef<LocalScrollMode>("source");
  const controller = useRef<SiteLiveEditorModeController | null>(null);
  const scheduleRef = useRef<(() => void) | null>(null);
  const userInControl = useRef(false);
  const pendingManual = useRef<LocalScrollMode | null>(null);

  const applyMode = useCallback((next: LocalScrollMode) => {
    if (!controller.current?.switchMode(next === "source" ? "source" : "wysiwyg")) return false;
    if (modeRef.current !== next) {
      modeRef.current = next;
      setMode(next);
    }
    return true;
  }, []);

  const registerModeController = useCallback((next: SiteLiveEditorModeController | null) => {
    controller.current = next;
    if (next) scheduleRef.current?.();
  }, []);

  const takeOver = useCallback(() => {
    userInControl.current = true;
    if (rootRef.current) delete rootRef.current.dataset.writingProgress;
  }, [rootRef]);

  const selectManual = useCallback(
    (next: LocalScrollMode) => {
      takeOver();
      pendingManual.current = applyMode(next) ? null : next;
      if (pendingManual.current) scheduleRef.current?.();
    },
    [applyMode, takeOver],
  );

  useEffect(() => {
    const track = trackRef.current;
    const pin = pinRef.current;
    const root = rootRef.current;
    if (!track || !pin || !root) return;
    const events = new AbortController();
    const passive = { passive: true, signal: events.signal };
    let frame = 0;

    const evaluate = () => {
      frame = 0;
      const rect = track.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      if (pendingManual.current && applyMode(pendingManual.current)) pendingManual.current = null;
      if (isElementOutOfView(rect, viewportHeight)) {
        userInControl.current = false;
        delete root.dataset.writingProgress;
        return;
      }
      if (userInControl.current || pendingManual.current || root.contains(document.activeElement))
        return;

      const pinned = pin.getBoundingClientRect();
      const hasRunway = rect.height > pinned.height;
      // In a short or narrow viewport the same handoff uses the normal passage of the toolbar.
      const progress = hasRunway
        ? stickyScrollProgress(rect, pinned)
        : clamp(1 - rect.top / viewportHeight, 0, 1);
      const hint = hasRunway && controller.current ? writingHintProgress(progress) : undefined;
      if (hint === undefined) delete root.dataset.writingProgress;
      else if (root.dataset.writingProgress !== String(hint))
        root.dataset.writingProgress = String(hint);

      const next = nextWritingMode(modeRef.current, progress);
      if (next !== modeRef.current) applyMode(next);
    };

    function schedule() {
      if (!frame) frame = window.requestAnimationFrame(evaluate);
    }

    scheduleRef.current = schedule;
    const resize = new ResizeObserver(schedule);
    resize.observe(track);
    resize.observe(pin);
    schedule();
    window.addEventListener("scroll", schedule, passive);
    window.addEventListener("resize", schedule, passive);
    root.addEventListener("focusin", takeOver, passive);
    root.addEventListener("focusout", schedule, passive);
    root.addEventListener("compositionend", schedule, passive);
    root.addEventListener("pointerdown", takeOver, passive);
    root.addEventListener(
      "wheel",
      (event) => {
        const scroller =
          event.target instanceof Element && event.target.closest<HTMLElement>(".cm-scroller");
        if (!scroller || !event.deltaY) return;
        const available =
          event.deltaY > 0
            ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
            : scroller.scrollTop;
        // Inner reading owns the demo until it leaves the screen, including when the next wheel chains.
        if (available > 1) takeOver();
      },
      passive,
    );
    return () => {
      events.abort();
      resize.disconnect();
      window.cancelAnimationFrame(frame);
      scheduleRef.current = null;
      delete root.dataset.writingProgress;
    };
  }, [applyMode, pinRef, rootRef, takeOver, trackRef]);

  return { mode, selectManual, registerModeController };
}
