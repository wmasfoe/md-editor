"use client";

import { useState } from "react";
import type { SiteFeaturesCopy } from "./copy";
import { SegmentedControl } from "./segmented-control";

type MarkdownMode = "preview" | "source";

export interface MarkdownDemoProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * #features 核心演示：同一篇文章在即时排版与 Markdown 源码之间切换。
 * 不挂载真实编辑器内核，保持首屏轻量；交互只改变视图状态，不改变滚动位置。
 */
export function MarkdownDemo({ copy }: MarkdownDemoProps) {
  const [mode, setMode] = useState<MarkdownMode>("preview");
  const section = copy.sections.features;
  const { article } = copy;

  return (
    <div className="sf-demo sf-markdown" data-mode={mode}>
      <div className="sf-demo__bar">
        <div className="sf-demo__file">
          <span className="sf-demo__dot" aria-hidden="true" />
          <span>{article.filename}</span>
        </div>
        <SegmentedControl
          ariaLabel={section.toggleAria}
          value={mode}
          onChange={setMode}
          options={[
            { value: "preview", label: section.previewTab },
            { value: "source", label: section.sourceTab },
          ]}
        />
      </div>

      <div className="sf-markdown__stage">
        {mode === "preview" ? (
          <article
            key="preview"
            id="sf-markdown-panel"
            className="sf-paper sf-paper--prose"
            aria-label={section.previewAria}
          >
            <p className="sf-paper__title">{article.title}</p>
            <blockquote className="sf-paper__quote">{article.quote}</blockquote>
            <p className="sf-paper__paragraph">{article.paragraph}</p>
            <ul className="sf-paper__list">
              {article.list.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </article>
        ) : (
          <pre
            key="source"
            id="sf-markdown-panel"
            className="sf-paper sf-paper--source"
            aria-label={section.sourceAria}
            tabIndex={0}
          >
            <code>{article.source}</code>
          </pre>
        )}
      </div>

      <p className="sf-demo__note" aria-live="polite">
        {mode === "preview" ? section.previewNote : section.sourceNote}
      </p>
    </div>
  );
}
