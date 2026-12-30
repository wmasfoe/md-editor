"use client";

import dynamic from "next/dynamic";
import { useRef } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { NearViewport } from "./near-viewport";
import { SegmentedControl } from "./segmented-control";
import { getSampleFilename, MDX_SHOWCASE_SAMPLE } from "./showcase-samples";
import { useLocalScrollMode, type MdxScrollTrack } from "./use-local-scroll";

const MDX_SAMPLES = [MDX_SHOWCASE_SAMPLE] as const;
const SiteLiveEditor = dynamic(() => import("./site-live-editor").then((m) => m.SiteLiveEditor), {
  ssr: false,
});

export function EditorFeatureDemo({
  copy,
  mdxScroll,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly mdxScroll?: MdxScrollTrack;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const mdx = !!mdxScroll;
  const section = mdx ? copy.sections.mdx : copy.sections.features;
  const { mode, selectManual } = useLocalScrollMode({ rootRef, mdxScroll });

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
          drawTarget={mdx ? undefined : "stroke"}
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
        data-draw="frame"
        data-draw-mdx-stage={mdx ? "true" : undefined}
      >
        <NearViewport className="sf-editor-demo__body">
          <SiteLiveEditor
            locale={copy.locale}
            layout={mdx ? "document" : "workspace"}
            mdxMode={mdx}
            samples={mdx ? MDX_SAMPLES : undefined}
            requestedMode={mode === "source" ? "source" : "wysiwyg"}
            ariaLabel={mdx ? copy.sections.mdx.ariaLabel : copy.sections.features.workspaceLabel}
          />
        </NearViewport>
      </div>
    </div>
  );
}
