"use client";

import { CheckIcon } from "@heroicons/react/24/outline";
import dynamic from "next/dynamic";
import { useId } from "react";
import { getSiteFeaturesCopy, type SiteFeaturesArticle, type SiteFeaturesCopy } from "./copy";
import { SiteFeaturesCopyProvider, useSiteFeaturesCopy } from "./copy-context";
import { StaticDocumentPreview } from "./document-preview";
import { NearViewport } from "./near-viewport";
import { getSampleMarkdown, type ShowcaseSample } from "./showcase-samples";
import { PREVIEW_THEME_CSS, PREVIEW_THEMES } from "./theme-preview-palettes";
import "./theme-preview.css";
import { useSiteThemePreview } from "./use-site-theme";

function toMarkdown({ title, quote, paragraph }: SiteFeaturesArticle, lastLine: string) {
  // Start outside the heading so the editor's initial caret doesn't reveal its Markdown.
  return `\n${[`# ${title}`, paragraph, `> ${quote}`, lastLine].join("\n\n")}`;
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
    markdownZh: toMarkdown(zh, `给这篇存成 \`${zh.filename}\`，明天再接着写。`),
    markdownEn: toMarkdown(en, `Save this as \`${en.filename}\` and pick it up tomorrow.`),
    iconKey: "document",
  },
];

/** Static paper content that mirrors the live editor's document typography. */
function ThemeDocumentPlaceholder({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const markdown = getSampleMarkdown(THEME_SAMPLES[0], copy.locale);
  return (
    <div className="sf-live-editor" aria-hidden="true">
      <div className="sf-live-editor__document">
        <div className="sf-live-editor__doc-body">
          <StaticDocumentPreview markdown={markdown} />
        </div>
      </div>
    </div>
  );
}

/** Locale-aware fallback rendered while the lazy theme editor chunk loads. */
function ThemeEditorFallback() {
  const copy = useSiteFeaturesCopy();
  return <ThemeDocumentPlaceholder copy={copy} />;
}

const SiteLiveEditor = dynamic(() => import("./site-live-editor").then((m) => m.SiteLiveEditor), {
  ssr: false,
  loading: ThemeEditorFallback,
});

export function ThemePreview({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const section = copy.sections.preview;
  const { selected, hovered, select, setHovered } = useSiteThemePreview();
  const groupId = useId();

  return (
    <div className="sf-theme-preview" data-draw-scene="theme">
      <style>{PREVIEW_THEME_CSS}</style>
      <fieldset className="sf-theme-options" aria-label={section.themeAria}>
        {PREVIEW_THEMES.map((theme) => (
          <label
            className="sf-theme-option"
            key={theme}
            data-hovered={hovered === theme || undefined}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse" && event.buttons === 0) setHovered(theme);
            }}
            onPointerLeave={() => setHovered(undefined)}
          >
            <input
              type="radio"
              name={groupId}
              checked={selected === theme}
              onChange={() => select(theme)}
              // Keep the live editor focused when the palette is picked with a pointer.
              onMouseDown={(event) => event.preventDefault()}
            />
            <span className="sf-theme-swatch" data-preview-theme={theme} aria-hidden />
            <span className="sf-theme-option__name">{section.themes[theme]}</span>
            <CheckIcon className="sf-theme-option__check" aria-hidden />
          </label>
        ))}
      </fieldset>
      <div className="sf-theme-sheet" data-preview-theme={hovered ?? selected} data-draw="frame">
        <NearViewport
          className="sf-theme-sheet__body"
          placeholder={<ThemeDocumentPlaceholder copy={copy} />}
        >
          <SiteFeaturesCopyProvider copy={copy}>
            <SiteLiveEditor
              locale={copy.locale}
              layout="document"
              ariaLabel={section.ariaLabel}
              samples={THEME_SAMPLES}
              palette="inherited"
            />
          </SiteFeaturesCopyProvider>
        </NearViewport>
      </div>
    </div>
  );
}
