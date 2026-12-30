"use client";

import dynamic from "next/dynamic";
import { useRef, type RefObject } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { NearViewport } from "./near-viewport";
import { SegmentedControl } from "./segmented-control";
import { getSampleFilename, MDX_SHOWCASE_SAMPLE } from "./showcase-samples";
import type { LocalScrollMode, MdxScrollTrack } from "./use-local-scroll";
import {
  MDX_WIPE_END,
  MDX_WIPE_START,
  useWipeScroll,
  WRITING_WIPE_END,
  WRITING_WIPE_START,
  type WipeController,
} from "./use-wipe-scroll";
import "./writing-scroll.css";

const MDX_SAMPLES = [MDX_SHOWCASE_SAMPLE] as const;
const WipeLiveEditor = dynamic(() => import("./wipe-live-editor").then((m) => m.WipeLiveEditor), {
  ssr: false,
});

export function WritingFeatureDemo({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const track = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const { mode, selectManual, controller } = useWipeScroll({
    trackRef: track,
    pinRef: pin,
    rootRef,
    stageRef,
    startSplit: WRITING_WIPE_START,
    endSplit: WRITING_WIPE_END,
  });

  return (
    <div className="sf-writing__track" ref={track}>
      <div className="sf-writing__pin" ref={pin}>
        <EditorDemo
          copy={copy}
          rootRef={rootRef}
          stageRef={stageRef}
          mode={mode}
          selectManual={selectManual}
          controller={controller}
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
  const stageRef = useRef<HTMLDivElement>(null);
  const { mode, selectManual, controller } = useWipeScroll({
    trackRef: mdxScroll.track,
    pinRef: mdxScroll.pin,
    rootRef,
    stageRef,
    startSplit: MDX_WIPE_START,
    endSplit: MDX_WIPE_END,
  });
  return (
    <EditorDemo
      copy={copy}
      rootRef={rootRef}
      stageRef={stageRef}
      mode={mode}
      selectManual={selectManual}
      controller={controller}
      mdx
    />
  );
}

function EditorDemo({
  copy,
  rootRef,
  stageRef,
  mode,
  selectManual,
  controller,
  mdx = false,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly mode: LocalScrollMode;
  readonly selectManual: (mode: LocalScrollMode) => void;
  readonly controller: WipeController;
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
      {/* stage 承载 --sf-wipe-x 与 data-wipe-* 契约，并保留 MDX 绘制投影标记。 */}
      <div
        ref={stageRef}
        className="sf-editor-demo__stage"
        data-mdx={mdx || undefined}
        data-draw={mdx ? "frame" : undefined}
        data-draw-mdx-stage={mdx ? "true" : undefined}
        data-wipe-split="100"
        data-wipe-state="preview"
      >
        <NearViewport className="sf-editor-demo__body">
          <WipeLiveEditor
            locale={copy.locale}
            layout={mdx ? "document" : "workspace"}
            mdxMode={mdx}
            samples={mdx ? MDX_SAMPLES : undefined}
            controller={controller}
            ariaLabel={mdx ? copy.sections.mdx.ariaLabel : copy.sections.features.workspaceLabel}
            handleAriaLabel={section.wipeHandleAria}
          />
        </NearViewport>
      </div>
    </div>
  );
}
