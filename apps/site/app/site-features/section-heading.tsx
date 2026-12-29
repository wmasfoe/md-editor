import type { ReactNode } from "react";

export interface SectionHeadingProps {
  readonly id: string;
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  readonly children?: ReactNode;
}

/** 展区共用的标题块：小标签 + 大标题 + 一句说明，保持同一留白节奏。 */
export function SectionHeading({ id, eyebrow, title, lead, children }: SectionHeadingProps) {
  return (
    <header className="sf-heading">
      <p className="sf-heading__eyebrow">{eyebrow}</p>
      <h2 id={id} className="sf-heading__title">
        {title}
      </h2>
      <p className="sf-heading__lead">{lead}</p>
      {children}
    </header>
  );
}
