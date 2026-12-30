"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { NearViewport } from "./near-viewport";
import { SegmentedControl } from "./segmented-control";
import {
  getSampleFilename,
  getSampleMarkdown,
  MDX_SHOWCASE_SAMPLE,
  SHOWCASE_SAMPLES,
  type ShowcaseSample,
} from "./showcase-samples";
import { ShowcaseIcon } from "./site-live-editor";
import { useAutoWipe } from "./use-auto-wipe";
import "./wipe-live-editor.css";

const MDX_SAMPLES = [MDX_SHOWCASE_SAMPLE] as const;
const WipeLiveEditor = dynamic(() => import("./wipe-live-editor").then((m) => m.WipeLiveEditor), {
  ssr: false,
});

export function WritingFeatureDemo({ copy }: { readonly copy: SiteFeaturesCopy }) {
  return <EditorDemo copy={copy} samples={SHOWCASE_SAMPLES} />;
}

export function MdxFeatureDemo({ copy }: { readonly copy: SiteFeaturesCopy }) {
  return <EditorDemo copy={copy} samples={MDX_SAMPLES} mdx />;
}

function WindowLights({ className }: { readonly className?: string }) {
  return (
    <div
      className={className ? `sf-window__lights ${className}` : "sf-window__lights"}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
    </div>
  );
}

function EditorDemo({
  copy,
  samples,
  mdx = false,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly samples: readonly ShowcaseSample[];
  readonly mdx?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState(samples[0]?.id ?? "");
  const [editorsReady, setEditorsReady] = useState(false);
  const [mdxPreviewReady, setMdxPreviewReady] = useState(false);
  const activeSample = samples.find((item) => item.id === activeId) ?? samples[0];
  const activeFilename = activeSample ? getSampleFilename(activeSample, copy.locale) : "";
  const section = mdx ? copy.sections.mdx : copy.sections.features;

  const {
    mode,
    animating,
    animationKey,
    origin,
    autoPlayed,
    selectManual,
    interrupt,
    finishAnimation,
  } = useAutoWipe(rootRef, editorsReady && (!mdx || mdxPreviewReady));
  const activeLayer = origin === "auto" && animating ? "source" : mode;

  const handleEditorsReady = useCallback(() => {
    setEditorsReady(true);
  }, []);

  const handleMdxPreviewReady = useCallback(() => {
    setMdxPreviewReady(true);
  }, []);

  const handleSelectSample = useCallback(
    (sampleId: string) => {
      interrupt();
      setActiveId(sampleId);
    },
    [interrupt],
  );

  function renderSampleButtons(mobile: boolean) {
    return samples.map((sample) => {
      const active = sample.id === activeId;
      const filename = getSampleFilename(sample, copy.locale);
      return (
        <button
          key={sample.id}
          type="button"
          onClick={() => handleSelectSample(sample.id)}
          className={mobile ? "sf-window__mobile-tab" : "sf-window__file"}
          data-active={active || undefined}
          aria-current={active || undefined}
        >
          <ShowcaseIcon iconKey={sample.iconKey} className="sf-window__file-icon" />
          <span>{filename}</span>
        </button>
      );
    });
  }

  return (
    <div
      ref={rootRef}
      className={
        mdx ? "sf-editor-demo sf-editor-demo--document" : "sf-editor-demo sf-editor-demo--workspace"
      }
      data-draw-scene={mdx ? "mdx" : "writing"}
      data-wipe-mode={mode}
      data-wipe-animating={animating ? "true" : "false"}
      data-wipe-origin={origin}
      data-wipe-auto-played={autoPlayed ? "true" : "false"}
      data-wipe-active-layer={activeLayer}
      data-wipe-ready={editorsReady && (!mdx || mdxPreviewReady)}
    >
      {!mdx ? (
        <aside className="sf-window__sidebar">
          <div className="sf-window__sidebar-head">
            <WindowLights />
            <span className="sf-window__sidebar-label">
              {copy.sections.features.workspaceLabel}
            </span>
          </div>
          <nav className="sf-window__files" aria-label={copy.sections.features.workspaceLabel}>
            {renderSampleButtons(false)}
          </nav>
        </aside>
      ) : null}

      <div className="sf-window__pane">
        <header className="sf-window__header">
          <span className="sf-window__header-paper" aria-hidden="true" />
          {mdx ? (
            <div className="sf-window__title-group">
              <WindowLights className="sf-window__lights--doc" />
              <span className="sf-window__filename">{activeFilename}</span>
            </div>
          ) : (
            <>
              <span className="sf-window__filename">{activeFilename}</span>
              <nav
                className="sf-window__mobile-tabs"
                aria-label={copy.sections.features.workspaceLabel}
              >
                {renderSampleButtons(true)}
              </nav>
            </>
          )}
          <SegmentedControl
            compact
            ariaLabel={section.toggleAria}
            value={mode}
            onChange={selectManual}
            keepFocusOnMouseDown
            options={[
              { value: "preview", label: section.previewTab },
              { value: "source", label: section.sourceTab },
            ]}
          />
        </header>

        {/* 保留 MDX 绘制投影标记，stage 维持固定高度确保懒挂载零位移。 */}
        <div
          className="sf-editor-demo__stage"
          data-mdx={mdx || undefined}
          data-draw={mdx ? "frame" : undefined}
          data-draw-mdx-stage={mdx ? "true" : undefined}
        >
          {!editorsReady && mode === "source" && activeSample ? (
            <pre className="sf-wipe__source-reserve sf-editor-theme">
              {getSampleMarkdown(activeSample, copy.locale)}
            </pre>
          ) : null}
          <NearViewport className="sf-editor-demo__body">
            <WipeLiveEditor
              locale={copy.locale}
              samples={samples}
              activeSampleId={activeId}
              mdxMode={mdx}
              mode={mode}
              activeLayer={activeLayer}
              animating={animating}
              animationKey={animationKey}
              ariaLabel={mdx ? copy.sections.mdx.ariaLabel : copy.sections.features.workspaceLabel}
              onUserInteract={interrupt}
              onEditorsReady={handleEditorsReady}
              onMdxPreviewReady={handleMdxPreviewReady}
              onAnimationEnd={finishAnimation}
            />
          </NearViewport>
        </div>
      </div>
    </div>
  );
}
