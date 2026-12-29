"use client";

import dynamic from "next/dynamic";
import type { SiteFeaturesCopy, SiteFeaturesDetailItem } from "./copy";
import { OutlineVisual, TableVisual } from "./detail-visuals";
import { NearViewport } from "./near-viewport";

export interface FeatureDetailsProps {
  readonly copy: SiteFeaturesCopy;
}

function StageSkeleton({ variant }: { readonly variant: "search" | "focus" }) {
  return (
    <div
      className={`sf-stage sf-stage-skeleton sf-stage-skeleton--${variant}`}
      aria-hidden="true"
    />
  );
}

const DynamicSearchDetailDemo = dynamic(
  () => import("./search-detail-demo").then((module) => module.SearchDetailDemo),
  { ssr: false, loading: () => <StageSkeleton variant="search" /> },
);

const DynamicFocusDetailEditor = dynamic(
  () => import("./focus-detail-editor").then((module) => module.FocusDetailEditor),
  { ssr: false, loading: () => <StageSkeleton variant="focus" /> },
);

function DetailVisual({
  item,
  copy,
}: {
  readonly item: SiteFeaturesDetailItem;
  readonly copy: SiteFeaturesCopy;
}) {
  switch (item.id) {
    case "search":
      return (
        <NearViewport placeholder={<StageSkeleton variant="search" />}>
          <DynamicSearchDetailDemo key={copy.locale} copy={copy} />
        </NearViewport>
      );
    case "outline":
      return <OutlineVisual visual={copy.sections.details.visuals.outline} />;
    case "focus":
      return (
        <NearViewport placeholder={<StageSkeleton variant="focus" />}>
          <DynamicFocusDetailEditor key={copy.locale} copy={copy} />
        </NearViewport>
      );
    case "table":
      return <TableVisual visual={copy.sections.details.visuals.table} />;
  }
}

/**
 * 已发布功能的错落宽幅展示。
 * 奇数行文案在左、偶数行文案在右，移动端统一回到单列并保持「文案 → 界面」顺序。
 */
export function FeatureDetails({ copy }: FeatureDetailsProps) {
  const section = copy.sections.details;

  return (
    <div className="sf-details" data-draw-scene="details">
      {section.items.map((item, index) => (
        <article
          key={item.id}
          className="sf-detail"
          data-id={item.id}
          data-align={index % 2 === 0 ? "copy-left" : "copy-right"}
        >
          <div className="sf-detail__copy" data-draw="reveal">
            <h3 className="sf-detail__title">{item.title}</h3>
            <p className="sf-detail__description">{item.description}</p>
          </div>
          <div className="sf-detail__visual" data-draw="frame">
            <DetailVisual item={item} copy={copy} />
          </div>
        </article>
      ))}
    </div>
  );
}
