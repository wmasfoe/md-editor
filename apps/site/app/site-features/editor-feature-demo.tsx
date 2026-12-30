"use client";

import dynamic from "next/dynamic";
import { useRef, type RefObject } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { NearViewport } from "./near-viewport";
import { SegmentedControl } from "./segmented-control";
import { getSampleFilename, MDX_SHOWCASE_SAMPLE } from "./showcase-samples";
import type { SiteLiveEditorModeController } from "./site-live-editor";
import { useLocalScrollMode, type LocalScrollMode, type MdxScrollTrack } from "./use-local-scroll";
import { useWritingScroll } from "./use-writing-scroll";
import "./writing-scroll.css";

const MDX_SAMPLES = [MDX_SHOWCASE_SAMPLE] as const;
const SiteLiveEditor = dynamic(() => import("./site-live-editor").then((m) => m.SiteLiveEditor), {
  ssr: false,
});

export function WritingFeatureDemo({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const track = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { mode, selectManual, registerModeController } = useWritingScroll(track, pin, rootRef);

  return (
    <div className="sf-writing__track" ref={track}>
      <div className="sf-writing__pin" ref={pin}>
        <EditorDemo
          copy={copy}
          rootRef={rootRef}
          mode={mode}
          selectManual={selectManual}
          onModeControllerChange={registerModeController}
        />
      </div>
    </div>
  );
}

export function MdxFeatureDemo({
  copy,
  mdxScroll,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly mdxScroll: MdxScrollTrack;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { mode, selectManual } = useLocalScrollMode({ rootRef, mdxScroll });
  return <EditorDemo copy={copy} rootRef={rootRef} mode={mode} selectManual={selectManual} mdx />;
}

function EditorDemo({
  copy,
  rootRef,
  mode,
  selectManual,
  onModeControllerChange,
  mdx = false,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly mode: LocalScrollMode;
  readonly selectManual: (mode: LocalScrollMode) => void;
  readonly onModeControllerChange?: (controller: SiteLiveEditorModeController | null) => void;
  readonly mdx?: boolean;
}) {
  const section = mdx ? copy.sections.mdx : copy.sections.features;

  return (
    <div className="sf-editor-demo" ref={rootRef} data-draw-scene={mdx ? "mdx" : "writing"}>
      <div className="sf-demo__bar">
        <span className="sf-demo__file">
          {mdx
            ? getSampleFilename(MDX_SHOWCASE_SAMPLE, copy.locale)
            : copy.sections.features.workspaceLabel}
        </span>
        <SegmentedControl
          ariaLabel={section.toggleAria}
          value={mode}
          onChange={selectManual}
          keepFocusOnMouseDown
          options={[
            { value: "preview", label: section.previewTab },
            { value: "source", label: section.sourceTab },
          ]}
        />
      </div>
      {/* MDX 仍复用单画布：stage 暴露真实容器位置，由引擎只读解析段落与组件矩形。 */}
      <div
        className="sf-editor-demo__stage"
        data-mdx={mdx || undefined}
        data-draw={mdx ? "frame" : undefined}
        data-draw-mdx-stage={mdx ? "true" : undefined}
      >
        <NearViewport className="sf-editor-demo__body">
          <SiteLiveEditor
            locale={copy.locale}
            layout={mdx ? "document" : "workspace"}
            mdxMode={mdx}
            samples={mdx ? MDX_SAMPLES : undefined}
            requestedMode={mdx && mode === "preview" ? "wysiwyg" : "source"}
            onModeControllerChange={onModeControllerChange}
            ariaLabel={mdx ? copy.sections.mdx.ariaLabel : copy.sections.features.workspaceLabel}
          />
        </NearViewport>
      </div>
    </div>
  );
}
