"use client";

import { useCallback } from "react";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { SiteFeaturesCopy } from "./copy";
import { FOCUS_DETAIL_SAMPLE, getSampleFilename, getSampleMarkdown } from "./showcase-samples";
import { SiteLiveEditor } from "./site-live-editor";

const FOCUS_SAMPLES = [FOCUS_DETAIL_SAMPLE] as const;

export interface FocusDetailEditorProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * 专注细节：嵌入无文件树的真实小编辑器，并开启编辑器自带的专注模式。
 * 光标落在中间段落上以形成真实的明暗对比；不自动聚焦，不抢走页面焦点。
 */
export function FocusDetailEditor({ copy }: FocusDetailEditorProps) {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.focus;
  const sample = FOCUS_DETAIL_SAMPLE;

  const handlePortsChange = useCallback(
    (ports: CodeMirrorEditorPorts | null) => {
      if (!ports) return;
      if (!ports.getViewModeState().focus) ports.toggleFocusMode();
      const markdown = getSampleMarkdown(sample, locale);
      const marker =
        locale === "zh" ? "只留下正在编辑的段落" : "Only the paragraph you are editing";
      const position = markdown.indexOf(marker);
      if (position >= 0) ports.setSelection(position, position);
    },
    [locale, sample],
  );

  return (
    <div
      className="sf-stage sf-stage--focus-editor"
      role="group"
      aria-label={visual.ariaLabel}
      data-focus-editor="true"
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
        <div className="sf-focus-editor__body">
          <SiteLiveEditor
            locale={locale}
            layout="document"
            ariaLabel={visual.ariaLabel}
            samples={FOCUS_SAMPLES}
            onPortsChange={handlePortsChange}
          />
        </div>
      </div>
    </div>
  );
}
