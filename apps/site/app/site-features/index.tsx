"use client";

import dynamic from "next/dynamic";
import { useRef } from "react";
import "./site-features.css";
import { getSiteFeaturesCopy, resolveSiteFeaturesLocale } from "./copy";
import { FeatureDetails } from "./feature-details";
import { NearViewport } from "./near-viewport";
import { SectionHeading } from "./section-heading";

function DemoSkeleton({ variant }: { readonly variant: "editor" | "theme" | "mdx" | "ai" }) {
  return <div className={`sf-skeleton sf-skeleton--${variant}`} aria-hidden="true" />;
}

// 交互与真实编辑器全部按需加载，静态标题与正文先进入首屏。
const DynamicEditorFeatureDemo = dynamic(
  () => import("./editor-feature-demo").then((module) => module.EditorFeatureDemo),
  { ssr: false, loading: () => <DemoSkeleton variant="editor" /> },
);

const DynamicMdxFeatureDemo = dynamic(
  () => import("./editor-feature-demo").then((module) => module.EditorFeatureDemo),
  { ssr: false, loading: () => <DemoSkeleton variant="mdx" /> },
);

const DynamicThemePreview = dynamic(
  () => import("./theme-preview").then((module) => module.ThemePreview),
  { ssr: false, loading: () => <DemoSkeleton variant="theme" /> },
);

const DynamicAiFeatureDemo = dynamic(
  () => import("./ai-feature-demo").then((module) => module.AiFeatureDemo),
  { ssr: false, loading: () => <DemoSkeleton variant="ai" /> },
);

export interface SiteFeaturesProps {
  /** 壳层传入的 locale；仅 zh 前缀使用中文，其余使用英文。 */
  readonly locale: string;
}

/**
 * 官网功能展区：自然滚动、无首屏重复、无卡片墙、无滚动锁定。
 * 展区顺序固定为 #features → 细节 → 主题局部预览 → #mdx → #ai。
 */
export default function SiteFeatures({ locale }: SiteFeaturesProps) {
  const uiLocale = resolveSiteFeaturesLocale(locale);
  const copy = getSiteFeaturesCopy(locale);
  const { features, details, preview, mdx, ai } = copy.sections;
  const mdxTrack = useRef<HTMLDivElement>(null);
  const mdxPin = useRef<HTMLDivElement>(null);

  return (
    <div className="site-features" data-locale={uiLocale}>
      <section id="features" className="sf-section" aria-labelledby="sf-features-title">
        <div className="sf-container">
          <SectionHeading id="sf-features-title" title={features.title} lead={features.lead} />
          <NearViewport placeholder={<DemoSkeleton variant="editor" />}>
            <DynamicEditorFeatureDemo key={`editor-${uiLocale}`} copy={copy} />
          </NearViewport>
        </div>
      </section>

      <section id="details" className="sf-section" aria-labelledby="sf-details-title">
        <div className="sf-container">
          <SectionHeading id="sf-details-title" title={details.title} />
          <FeatureDetails copy={copy} />
        </div>
      </section>

      <section id="themes" className="sf-section" aria-labelledby="sf-themes-title">
        <div className="sf-container">
          <SectionHeading id="sf-themes-title" title={preview.title} lead={preview.lead} />
          <NearViewport placeholder={<DemoSkeleton variant="theme" />}>
            <DynamicThemePreview key={`theme-${uiLocale}`} copy={copy} />
          </NearViewport>
        </div>
      </section>

      <section id="mdx" className="sf-section sf-mdx" aria-labelledby="sf-mdx-title">
        <div className="sf-container">
          <SectionHeading id="sf-mdx-title" title={mdx.title} lead={mdx.lead} />
          <div className="sf-mdx__track" ref={mdxTrack}>
            <div className="sf-mdx__pin" ref={mdxPin}>
              <NearViewport placeholder={<DemoSkeleton variant="mdx" />}>
                <DynamicMdxFeatureDemo
                  key={`mdx-${uiLocale}`}
                  copy={copy}
                  mdxScroll={{ track: mdxTrack, pin: mdxPin }}
                />
              </NearViewport>
            </div>
          </div>
        </div>
      </section>

      <section id="ai" className="sf-section" aria-labelledby="sf-ai-title">
        <div className="sf-container">
          <SectionHeading id="sf-ai-title" title={ai.title} lead={ai.lead} />
          <NearViewport placeholder={<DemoSkeleton variant="ai" />}>
            <DynamicAiFeatureDemo key={`ai-${uiLocale}`} copy={copy} />
          </NearViewport>
        </div>
      </section>
    </div>
  );
}
