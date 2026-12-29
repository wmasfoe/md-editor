"use client";

import { useState } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { SegmentedControl } from "./segmented-control";

type PreviewTheme = "paper" | "charcoal";

export interface ThemePreviewProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * 同篇文章的局部主题预览。
 * 主题变量只作用于 .sf-preview 容器内部，不写入 html[data-theme]，也不改动全局样式。
 */
export function ThemePreview({ copy }: ThemePreviewProps) {
  const [theme, setTheme] = useState<PreviewTheme>("paper");
  const section = copy.sections.preview;
  const { article } = copy;
  const separator = copy.locale === "zh" ? "：" : ": ";

  return (
    <div className="sf-theme-preview">
      <div className="sf-theme-preview__toolbar">
        <p className="sf-theme-preview__excerpt-note">{section.excerptNote}</p>
        <SegmentedControl
          ariaLabel={section.themeAria}
          value={theme}
          onChange={setTheme}
          options={[
            { value: "paper", label: section.themes.paper },
            { value: "charcoal", label: section.themes.charcoal },
          ]}
        />
      </div>

      <div className="sf-preview-well">
        <div className="sf-preview-well__head">
          <p className="sf-preview-well__label" aria-live="polite">
            {section.themePrefix}
            {separator}
            {section.themes[theme]}
          </p>
          <p className="sf-preview-well__note">{section.isolationNote}</p>
        </div>

        <article className="sf-preview" data-preview-theme={theme} aria-label={section.ariaLabel}>
          <div className="sf-preview__bar">
            <span>{article.filename}</span>
            <span>{section.themes[theme]}</span>
          </div>
          <div className="sf-preview__paper">
            <p className="sf-preview__title">{article.title}</p>
            <blockquote className="sf-preview__quote">{article.quote}</blockquote>
            <p className="sf-preview__paragraph">{article.paragraph}</p>
            <ul className="sf-preview__list">
              {article.list.slice(0, 2).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="sf-preview__partial" aria-hidden="true">
              {section.partialMark}
            </p>
          </div>
        </article>
      </div>
    </div>
  );
}
