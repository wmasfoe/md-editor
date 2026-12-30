"use client";

import { useCallback, useEffect, useRef } from "react";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { SiteFeaturesCopy } from "./copy";
import { FocusDetailShell } from "./focus-detail-shell";
import { FOCUS_DETAIL_SAMPLE } from "./showcase-samples";
import { SiteLiveEditor } from "./site-live-editor";
import { localScrollProgress, usePrefersReducedMotion } from "./use-local-scroll";

const FOCUS_SAMPLES = [FOCUS_DETAIL_SAMPLE] as const;

export interface FocusDetailEditorProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * 页面滚动只更新外层的预览墨色，编辑时由 CodeMirror 的专注模式接管。
 */
export function FocusDetailEditor({ copy }: FocusDetailEditorProps) {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.focus;
  const stageRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();

  const handlePortsChange = useCallback((ports: CodeMirrorEditorPorts | null) => {
    // Setting a selection requests scrollIntoView, which can scroll the page
    // back to this editor if its lazy mount finishes after the visitor leaves.
    if (ports && !ports.getViewModeState().focus) ports.toggleFocusMode();
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || reducedMotion) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const progress = localScrollProgress(stage.getBoundingClientRect(), window.innerHeight);
      // Divide the card's natural passage through the viewport into three reading beats.
      const paragraph = String(Math.min(3, 1 + Math.floor(progress * 3)));
      if (stage.dataset.focusParagraph !== paragraph) stage.dataset.focusParagraph = paragraph;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    update();

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [reducedMotion]);

  return (
    <FocusDetailShell copy={copy} mounted stageRef={stageRef}>
      <SiteLiveEditor
        locale={locale}
        layout="document"
        ariaLabel={visual.ariaLabel}
        samples={FOCUS_SAMPLES}
        onPortsChange={handlePortsChange}
      />
    </FocusDetailShell>
  );
}
