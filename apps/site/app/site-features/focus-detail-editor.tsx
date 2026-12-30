"use client";

import { useCallback } from "react";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { SiteFeaturesCopy } from "./copy";
import { FocusDetailShell } from "./focus-detail-shell";
import { FOCUS_DETAIL_SAMPLE } from "./showcase-samples";
import { SiteLiveEditor } from "./site-live-editor";

const FOCUS_SAMPLES = [FOCUS_DETAIL_SAMPLE] as const;

export interface FocusDetailEditorProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * 专注细节：嵌入无文件树的真实小编辑器，并开启编辑器自带的专注模式。
 * 保留编辑器初始选区，首次点击或键盘进入后由用户决定焦点段落。
 */
export function FocusDetailEditor({ copy }: FocusDetailEditorProps) {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.focus;

  const handlePortsChange = useCallback((ports: CodeMirrorEditorPorts | null) => {
    // Setting a selection requests scrollIntoView, which can scroll the page
    // back to this editor if its lazy mount finishes after the visitor leaves.
    if (ports && !ports.getViewModeState().focus) ports.toggleFocusMode();
  }, []);

  return (
    <FocusDetailShell copy={copy} mounted>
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
