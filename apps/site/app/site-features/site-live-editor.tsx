"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BoltIcon, DocumentTextIcon, PencilSquareIcon } from "@heroicons/react/24/outline";
import { createDocumentState, switchEditorModeSafely, type EditorMode } from "@md-editor/core";
import { AppEditor, EditorUiProvider } from "@md-editor/app-ui";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import {
  containerDirectivePlugin,
  highlightPlugin,
  mathPlugin,
  mermaidPlugin,
} from "@md-editor/syntax-plugins";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { officialMdxPlugins } from "@md-editor/mdx-plugins/metadata";
import { getSiteFeaturesCopy, type SiteFeaturesUiLocale } from "./copy";
import {
  getSampleFilename,
  getSampleMarkdown,
  getSampleTitle,
  SHOWCASE_SAMPLES,
  type ShowcaseIconKey,
  type ShowcaseSample,
} from "./showcase-samples";

interface SiteLiveEditorProps {
  readonly locale: SiteFeaturesUiLocale;
  readonly samples?: readonly ShowcaseSample[];
  readonly mdxMode?: boolean;
  readonly requestedMode?: EditorMode;
  readonly layout: "workspace" | "document";
  readonly ariaLabel: string;
  readonly palette?: "site" | "inherited";
  readonly onPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
  readonly onModeControllerChange?: (controller: SiteLiveEditorModeController | null) => void;
}

export interface SiteLiveEditorModeController {
  switchMode(mode: EditorMode): boolean;
}

/** 官网真实编辑器挂载的官方语法扩展插件。 */
const SITE_SYNTAX_PLUGINS: readonly MarkdownSyntaxPlugin[] = Object.freeze([
  highlightPlugin,
  containerDirectivePlugin,
  mathPlugin,
  mermaidPlugin,
]);

/** 官方 MDX 内置组件注册表（支持 Callout 等组件在画布中以排版渲染）。 */
const SITE_MDX_REGISTRY = createBuiltInMdxRegistry(officialMdxPlugins);

function ShowcaseIcon({
  iconKey,
  className,
}: {
  readonly iconKey: ShowcaseIconKey;
  readonly className?: string;
}) {
  switch (iconKey) {
    case "pen":
      return <PencilSquareIcon className={className} aria-hidden="true" />;
    case "component":
      return <BoltIcon className={className} aria-hidden="true" />;
    default:
      return <DocumentTextIcon className={className} aria-hidden="true" />;
  }
}

const noopToast = () => {};

function openLinkTarget(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** The original site's editor, hosted entirely inside the feature showcase. */
export function SiteLiveEditor({
  locale,
  samples = SHOWCASE_SAMPLES,
  mdxMode = false,
  requestedMode = "wysiwyg",
  layout,
  ariaLabel,
  palette = "site",
  onPortsChange,
  onModeControllerChange,
}: SiteLiveEditorProps) {
  const copy = getSiteFeaturesCopy(locale).liveEditor;
  const [activeId, setActiveId] = useState(samples[0]?.id);
  const activeSample = samples.find((item) => item.id === activeId);
  const initialMarkdown = activeSample ? getSampleMarkdown(activeSample, locale) : "";
  const drafts = useRef(new Map<string, string>());
  const [documentState] = useState(() =>
    createDocumentState({ markdown: initialMarkdown, mode: requestedMode }),
  );
  const [liveMode, setLiveMode] = useState(requestedMode);
  const portsRef = useRef<CodeMirrorEditorPorts | null>(null);

  const switchMode = useCallback(
    (nextMode: EditorMode) => {
      const ports = portsRef.current;
      if (!ports || (onModeControllerChange && ports.isComposing())) return false;
      if (nextMode === documentState.getSnapshot().mode) return true;
      // The renderer carries the selection, history and viewport through its mode transaction.
      const result = switchEditorModeSafely(documentState, nextMode, { renderer: ports.mode });
      if (result.ok) setLiveMode(result.snapshot.mode);
      return result.ok;
    },
    [documentState, onModeControllerChange],
  );

  const handlePortsChange = useCallback(
    (ports: CodeMirrorEditorPorts | null) => {
      portsRef.current = ports;
      onPortsChange?.(ports);
      onModeControllerChange?.(ports ? { switchMode } : null);
    },
    [onModeControllerChange, onPortsChange, switchMode],
  );

  useEffect(() => {
    if (!onModeControllerChange) switchMode(requestedMode);
  }, [onModeControllerChange, requestedMode, switchMode]);

  function selectSample(sample: ShowcaseSample) {
    if (activeId === sample.id) return;
    const snapshot = documentState.getSnapshot();
    if (activeId) drafts.current.set(activeId, snapshot.markdown);
    const original = getSampleMarkdown(sample, locale);
    const markdown = drafts.current.get(sample.id) ?? original;
    documentState.replaceDocument(
      { markdown, savedMarkdown: original, filePath: null, mode: snapshot.mode },
      { kind: "command", commandId: "sample.switch" },
    );
    setActiveId(sample.id);
  }

  const editor = (
    <AppEditor
      document={documentState}
      plugins={SITE_SYNTAX_PLUGINS}
      theme={{ typography: { fontSize: 15 } }}
      codeBlockLineNumbers
      showInlineStyleMarkers={false}
      mdxMode={mdxMode}
      mdxComponents={mdxMode ? SITE_MDX_REGISTRY : undefined}
      className="site-live-editor-cm"
      ariaLabel={ariaLabel}
      language={locale === "zh" ? "zh-CN" : "en"}
      onRendererPortsChange={handlePortsChange}
      openLinkTarget={openLinkTarget}
    />
  );

  function sampleButtons(mobile: boolean) {
    return samples.map((sample) => {
      const active = sample.id === activeId;
      return (
        <button
          key={sample.id}
          type="button"
          onClick={() => selectSample(sample)}
          className={mobile ? "sf-live-editor__mobile-tab" : "sf-live-editor__sample"}
          data-active={active || undefined}
          aria-current={active || undefined}
        >
          <ShowcaseIcon iconKey={sample.iconKey} className="sf-live-editor__sample-icon" />
          <span>{mobile ? getSampleTitle(sample, locale) : getSampleFilename(sample, locale)}</span>
        </button>
      );
    });
  }

  return (
    <EditorUiProvider markdown={initialMarkdown} showToast={noopToast}>
      <div
        className={palette === "site" ? "sf-live-editor sf-editor-theme" : "sf-live-editor"}
        data-editor-mode={liveMode}
      >
        {layout === "document" ? (
          <div className="sf-live-editor__document">
            <div className="sf-live-editor__doc-body">{editor}</div>
          </div>
        ) : (
          <div className="sf-live-editor__workspace">
            <aside className="sf-live-editor__sidebar">
              <p className="sf-live-editor__sidebar-head">{copy.samplesTitle}</p>
              <nav className="sf-live-editor__samples" aria-label={copy.samplesTitle}>
                {sampleButtons(false)}
              </nav>
            </aside>
            <div className="sf-live-editor__main">
              <nav className="sf-live-editor__mobile-tabs" aria-label={copy.samplesTitle}>
                {sampleButtons(true)}
              </nav>
              <div className="sf-live-editor__canvas">{editor}</div>
            </div>
          </div>
        )}
      </div>
    </EditorUiProvider>
  );
}
