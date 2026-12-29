"use client";

import type { ReactNode } from "react";
import { usePrefersReducedMotion } from "../lib/parallax";

interface SceneRenderState {
  progress: number;
  isActive: boolean;
  prefersReducedMotion: boolean;
  isPinned: boolean;
}

interface PinnedSceneProps {
  id: string;
  ariaLabel?: string;
  heightVh?: number;
  className?: string;
  frameClassName?: string;
  children: (state: SceneRenderState) => ReactNode;
}

/** Existing demos use their document-flow layout while the new sections are prepared. */
export function PinnedScene({
  id,
  ariaLabel,
  className,
  frameClassName,
  children,
}: PinnedSceneProps) {
  const prefersReducedMotion = usePrefersReducedMotion();

  return (
    <section
      id={id}
      aria-label={ariaLabel}
      className={["site-demo-section", className].filter(Boolean).join(" ")}
    >
      <div className={frameClassName}>
        {children({
          progress: 1,
          // Entering a section during ordinary scrolling must not take keyboard focus.
          isActive: false,
          prefersReducedMotion,
          isPinned: false,
        })}
      </div>
    </section>
  );
}
