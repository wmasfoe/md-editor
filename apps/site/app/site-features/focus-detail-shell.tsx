"use client";

import type { ReactNode, RefObject } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { StaticDocumentPreview } from "./document-preview";
import styles from "./focus-detail-editor.module.css";
import { FOCUS_DETAIL_SAMPLE, getSampleFilename, getSampleMarkdown } from "./showcase-samples";

export interface FocusDetailShellProps {
  readonly copy: SiteFeaturesCopy;
  readonly children: ReactNode;
  readonly mounted: boolean;
  /** Live editor attaches this ref so page scroll can advance the preview ink. */
  readonly stageRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Shared responsive shell for the focus card. Both the live editor and its
 * loading mirror use this frame, so header wrapping and body growth agree.
 */
export function FocusDetailShell({ copy, children, mounted, stageRef }: FocusDetailShellProps) {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.focus;
  const sample = FOCUS_DETAIL_SAMPLE;

  return (
    <div
      ref={stageRef}
      className={`sf-stage sf-stage--focus-editor${mounted ? ` ${styles.stage}` : ""}`}
      role="group"
      aria-label={visual.ariaLabel}
      aria-hidden={mounted ? undefined : "true"}
      data-focus-editor={mounted ? "true" : undefined}
      data-focus-placeholder={mounted ? undefined : "true"}
      data-focus-paragraph={mounted ? "1" : undefined}
    >
      <div className="sf-focus-editor">
        <div className="sf-focus-editor__bar">
          <span className="sf-demo__file">
            <span>{getSampleFilename(sample, locale)}</span>
          </span>
          <span className="sf-focus-editor__status">
            {visual.label} · {visual.state}
          </span>
        </div>
        <div className="sf-focus-editor__body">{children}</div>
      </div>
    </div>
  );
}

/** Static mirror of the focus document: same shell, typography tokens, and wrapping. */
export function FocusDetailPlaceholder({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const markdown = getSampleMarkdown(FOCUS_DETAIL_SAMPLE, copy.locale);
  return (
    <FocusDetailShell copy={copy} mounted={false}>
      <div className="sf-live-editor sf-editor-theme">
        <div className="sf-live-editor__document">
          <div className="sf-live-editor__doc-body">
            <StaticDocumentPreview markdown={markdown} showHeadingMarker />
          </div>
        </div>
      </div>
    </FocusDetailShell>
  );
}
