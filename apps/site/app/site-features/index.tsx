"use client";

import dynamic from "next/dynamic";
import "./site-features.css";
import { getSiteFeaturesCopy, resolveSiteFeaturesLocale } from "./copy";
import { FeatureDetails } from "./feature-details";
import { MdxCompare } from "./mdx-compare";
import { SectionHeading } from "./section-heading";

function DemoSkeleton({ variant }: { readonly variant: "markdown" | "theme" | "ai" }) {
  return <div className={`sf-skeleton sf-skeleton--${variant}`} aria-hidden="true" />;
}

// 交互演示全部按需加载，静态标题与正文先进入首屏，避免把首屏拉成一块大脚本。
const DynamicMarkdownDemo = dynamic(
  () => import("./markdown-demo").then((module) => module.MarkdownDemo),
  { ssr: false, loading: () => <DemoSkeleton variant="markdown" /> },
);

const DynamicThemePreview = dynamic(
  () => import("./theme-preview").then((module) => module.ThemePreview),
  { ssr: false, loading: () => <DemoSkeleton variant="theme" /> },
);

const DynamicAiDemo = dynamic(() => import("./ai-demo").then((module) => module.AiDemo), {
  ssr: false,
  loading: () => <DemoSkeleton variant="ai" />,
});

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

  return (
    <div className="site-features" data-locale={uiLocale}>
      <section id="features" className="sf-section" aria-labelledby="sf-features-title">
        <div className="sf-container">
          <SectionHeading
            id="sf-features-title"
            eyebrow={features.eyebrow}
            title={features.title}
            lead={features.lead}
          />
          <DynamicMarkdownDemo key={`markdown-${uiLocale}`} copy={copy} />
        </div>
      </section>

      <section id="details" className="sf-section" aria-labelledby="sf-details-title">
        <div className="sf-container">
          <SectionHeading
            id="sf-details-title"
            eyebrow={details.eyebrow}
            title={details.title}
            lead={details.lead}
          />
          <FeatureDetails copy={copy} />
        </div>
      </section>

      <section id="themes" className="sf-section" aria-labelledby="sf-themes-title">
        <div className="sf-container">
          <SectionHeading
            id="sf-themes-title"
            eyebrow={preview.eyebrow}
            title={preview.title}
            lead={preview.lead}
          />
          <DynamicThemePreview key={`theme-${uiLocale}`} copy={copy} />
        </div>
      </section>

      <section id="mdx" className="sf-section" aria-labelledby="sf-mdx-title">
        <div className="sf-container">
          <SectionHeading
            id="sf-mdx-title"
            eyebrow={mdx.eyebrow}
            title={mdx.title}
            lead={mdx.lead}
          />
          <MdxCompare copy={copy} />
        </div>
      </section>

      <section id="ai" className="sf-section" aria-labelledby="sf-ai-title">
        <div className="sf-container">
          <SectionHeading id="sf-ai-title" eyebrow={ai.eyebrow} title={ai.title} lead={ai.lead} />
          <DynamicAiDemo key={`ai-${uiLocale}`} copy={copy} />
        </div>
      </section>
    </div>
  );
}
