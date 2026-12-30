"use client";

import { builtInThemeCss } from "@md-editor/app-ui";
import dynamic from "next/dynamic";
import { useId } from "react";
import { getSiteFeaturesCopy, type SiteFeaturesArticle, type SiteFeaturesCopy } from "./copy";
import { SiteFeaturesCopyProvider, useSiteFeaturesCopy } from "./copy-context";
import { StaticDocumentPreview } from "./document-preview";
import { NearViewport } from "./near-viewport";
import { getSampleMarkdown, type ShowcaseSample } from "./showcase-samples";
import "./theme-preview.css";
import { useSiteThemePreview } from "./use-site-theme";

// The page and swatches use the same built-in palette without writing to the site shell.
const PREVIEW_THEME_CSS = [
  builtInThemeCss("paper-light").replaceAll(
    ":root",
    '.sf-theme-paper[data-preview-theme="paper"], html:not([data-theme="dark"]) .sf-theme-sheet:not([data-preview-theme])',
  ),
  builtInThemeCss("charcoal-dark").replaceAll(
    ":root",
    '.sf-theme-paper[data-preview-theme="charcoal"], html[data-theme="dark"] .sf-theme-sheet:not([data-preview-theme])',
  ),
].join("\n");

function toMarkdown({ title, quote, paragraph }: SiteFeaturesArticle, lastLine: string) {
  // Start outside the heading so the editor's initial caret doesn't reveal its Markdown.
  return `\n${[`# ${title}`, paragraph, `> ${quote}`, lastLine].join("\n\n")}`;
}

const zh = getSiteFeaturesCopy("zh").article;
const en = getSiteFeaturesCopy("en").article;
const THEMES = [
  { scheme: "light", name: "paper" },
  { scheme: "dark", name: "charcoal" },
] as const;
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
  const [scheme, setScheme] = useSiteThemePreview();
  // Until hydration, CSS inherits the already resolved shell palette for this paper.
  const paper = scheme && (scheme === "dark" ? "charcoal" : "paper");
  const groupId = useId();

  return (
    <div className="sf-theme-preview" data-draw-scene="theme">
      <style>{PREVIEW_THEME_CSS}</style>
      <fieldset className="sf-theme-options" aria-label={section.themeAria}>
        {THEMES.map((theme) => (
          <label className="sf-theme-option" key={theme.name}>
            <input
              type="radio"
              name={groupId}
              checked={scheme === theme.scheme}
              onChange={() => setScheme(theme.scheme)}
              onMouseDown={(event) => event.preventDefault()}
            />
            <span
              className="sf-theme-swatch sf-theme-paper"
              data-preview-theme={theme.name}
              aria-hidden
            />
            <span>{section.themes[theme.name]}</span>
          </label>
        ))}
      </fieldset>
      <div className="sf-theme-sheet sf-theme-paper" data-preview-theme={paper} data-draw="frame">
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
