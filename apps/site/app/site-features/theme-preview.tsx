"use client";

import { builtInThemeCss } from "@md-editor/app-ui";
import { getSiteFeaturesCopy, type SiteFeaturesArticle, type SiteFeaturesCopy } from "./copy";
import { SegmentedControl } from "./segmented-control";
import type { ShowcaseSample } from "./showcase-samples";
import { SiteLiveEditor } from "./site-live-editor";
import { useSiteThemePreview } from "./use-site-theme";

// Scope the app's actual theme tokens to this canvas. The shell's compiled
// light-dark() variables have already resolved before inheriting into it.
const PREVIEW_THEME_CSS = [
  builtInThemeCss("paper-light").replaceAll(":root", '.sf-preview[data-preview-theme="paper"]'),
  builtInThemeCss("charcoal-dark").replaceAll(
    ":root",
    '.sf-preview[data-preview-theme="charcoal"]',
  ),
].join("\n");

function toMarkdown({ title, quote, paragraph, list }: SiteFeaturesArticle) {
  return [`# ${title}`, `> ${quote}`, paragraph, list.map((item) => `- ${item}`).join("\n")].join(
    "\n\n",
  );
}

const zh = getSiteFeaturesCopy("zh").article;
const en = getSiteFeaturesCopy("en").article;
const THEME_SAMPLES: readonly ShowcaseSample[] = [
  {
    id: "theme",
    filenameZh: zh.filename,
    filenameEn: en.filename,
    titleZh: zh.title,
    titleEn: en.title,
    markdownZh: toMarkdown(zh),
    markdownEn: toMarkdown(en),
    iconKey: "document",
  },
];

export function ThemePreview({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const section = copy.sections.preview;
  const [scheme, setScheme] = useSiteThemePreview();

  return (
    <div className="sf-theme-preview" data-draw-scene="theme">
      <style>{PREVIEW_THEME_CSS}</style>
      <div className="sf-theme-preview__head">
        <SegmentedControl
          ariaLabel={section.themeAria}
          value={scheme}
          onChange={setScheme}
          keepFocusOnMouseDown
          options={[
            { value: "light", label: section.themes.paper },
            { value: "dark", label: section.themes.charcoal },
          ]}
        />
      </div>
      <div
        className="sf-preview"
        data-preview-theme={scheme === "dark" ? "charcoal" : "paper"}
        data-draw="frame"
      >
        <SiteLiveEditor
          locale={copy.locale}
          layout="document"
          ariaLabel={section.ariaLabel}
          samples={THEME_SAMPLES}
          palette="inherited"
        />
      </div>
    </div>
  );
}
