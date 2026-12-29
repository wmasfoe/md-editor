import React from "react";
import type { SiteFeaturesCopy } from "./copy";

export interface MdxCompareProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * #mdx 源码与效果对照。
 * 源码与渲染内容共用 copy.sections.mdx.rendered，保证两边始终是同一篇组件文档。
 */
export function MdxCompare({ copy }: MdxCompareProps) {
  const section = copy.sections.mdx;
  const { rendered } = section;

  return (
    <div className="sf-mdx" role="region" aria-label={section.ariaLabel}>
      <div className="sf-demo__bar">
        <div className="sf-demo__file">
          <span className="sf-demo__dot" aria-hidden="true" />
          <span>{section.filename}</span>
        </div>
        <p className="sf-demo__note">{section.eyebrow}</p>
      </div>

      <div className="sf-mdx__grid">
        <div className="sf-mdx__pane sf-mdx__pane--source" data-mdx-pane="source">
          <p className="sf-mdx__pane-label">{section.sourceLabel}</p>
          <pre className="sf-code" aria-label={section.sourceLabel} tabIndex={0}>
            <code>
              <span className="sf-code__heading"># {rendered.heading}</span>
              {"\n\n"}
              <span className="sf-code__text">{rendered.paragraph}</span>
              {"\n\n"}
              <span className="sf-code__punct">{"<"}</span>
              <span className="sf-code__tag">Callout</span>
              <span className="sf-code__attr"> type</span>
              <span className="sf-code__punct">=</span>
              <span className="sf-code__string">&quot;info&quot;</span>
              <span className="sf-code__attr"> title</span>
              <span className="sf-code__punct">=</span>
              <span className="sf-code__string">&quot;{rendered.calloutTitle}&quot;</span>
              <span className="sf-code__punct">{">"}</span>
              {"\n  "}
              <span className="sf-code__text">{rendered.calloutBody}</span>
              {"\n"}
              <span className="sf-code__punct">{"</"}</span>
              <span className="sf-code__tag">Callout</span>
              <span className="sf-code__punct">{">"}</span>
            </code>
          </pre>
        </div>

        <div className="sf-mdx__pane sf-mdx__pane--effect" data-mdx-pane="effect">
          <p className="sf-mdx__pane-label">{section.effectLabel}</p>
          <div className="sf-mdx__doc">
            <p className="sf-mdx__doc-title">{rendered.heading}</p>
            <p className="sf-mdx__doc-text">{rendered.paragraph}</p>
            <div className="sf-callout">
              <p className="sf-callout__title">{rendered.calloutTitle}</p>
              <p className="sf-callout__body">{rendered.calloutBody}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
