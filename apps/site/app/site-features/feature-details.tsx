"use client";

import dynamic from "next/dynamic";
import type { SiteFeaturesCopy, SiteFeaturesDetailItem } from "./copy";
import { SiteFeaturesCopyProvider, useSiteFeaturesCopy } from "./copy-context";
import { OutlineVisual, TableVisual } from "./detail-visuals";
import { FocusDetailPlaceholder } from "./focus-detail-shell";
import { NearViewport } from "./near-viewport";
import { SearchDetailPlaceholder } from "./search-detail-view";

export interface FeatureDetailsProps {
  readonly copy: SiteFeaturesCopy;
}

/** Locale-aware fallback rendered while the lazy search demo chunk loads. */
function SearchDetailFallback() {
  const copy = useSiteFeaturesCopy();
  return <SearchDetailPlaceholder copy={copy} />;
}

/** Locale-aware fallback rendered while the lazy focus editor chunk loads. */
function FocusDetailFallback() {
  const copy = useSiteFeaturesCopy();
  return <FocusDetailPlaceholder copy={copy} />;
}

const DynamicSearchDetailDemo = dynamic(
  () => import("./search-detail-demo").then((module) => module.SearchDetailDemo),
  { ssr: false, loading: SearchDetailFallback },
);

const DynamicFocusDetailEditor = dynamic(
  () => import("./focus-detail-editor").then((module) => module.FocusDetailEditor),
  { ssr: false, loading: FocusDetailFallback },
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
        <NearViewport placeholder={<SearchDetailPlaceholder copy={copy} />}>
          <SiteFeaturesCopyProvider copy={copy}>
            <DynamicSearchDetailDemo key={copy.locale} copy={copy} />
          </SiteFeaturesCopyProvider>
        </NearViewport>
      );
    case "outline":
      return <OutlineVisual visual={copy.sections.details.visuals.outline} />;
    case "focus":
      return (
        <NearViewport placeholder={<FocusDetailPlaceholder copy={copy} />}>
          <SiteFeaturesCopyProvider copy={copy}>
            <DynamicFocusDetailEditor key={copy.locale} copy={copy} />
          </SiteFeaturesCopyProvider>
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
