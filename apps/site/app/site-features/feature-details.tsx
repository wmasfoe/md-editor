import type { SiteFeaturesCopy } from "./copy";
import { DetailVisual } from "./detail-visuals";

export interface FeatureDetailsProps {
  readonly copy: SiteFeaturesCopy;
}

/**
 * 已发布功能的错落宽幅展示。
 * 奇数行文案在左、偶数行文案在右，移动端统一回到单列并保持「文案 → 界面」顺序。
 */
export function FeatureDetails({ copy }: FeatureDetailsProps) {
  const section = copy.sections.details;

  return (
    <div className="sf-details">
      {section.items.map((item, index) => (
        <article
          key={item.id}
          className="sf-detail"
          data-id={item.id}
          data-align={index % 2 === 0 ? "copy-left" : "copy-right"}
        >
          <div className="sf-detail__copy">
            <p className="sf-detail__index">{item.index}</p>
            <h3 className="sf-detail__title">{item.title}</h3>
            <p className="sf-detail__description">{item.description}</p>
          </div>
          <div className="sf-detail__visual">
            <DetailVisual id={item.id} visuals={section.visuals} />
          </div>
        </article>
      ))}
      <p className="sf-details__footnote">{section.footnote}</p>
    </div>
  );
}
