export interface SectionHeadingProps {
  readonly id: string;
  readonly title: string;
  readonly lead?: string;
}

/** 展区共用的标题块：大标题 + 一句说明，保持同一留白节奏。 */
export function SectionHeading({ id, title, lead }: SectionHeadingProps) {
  return (
    <header className="sf-heading">
      <h2 id={id} className="sf-heading__title">
        {title}
      </h2>
      {lead ? <p className="sf-heading__lead">{lead}</p> : null}
    </header>
  );
}
