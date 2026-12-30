import { Fragment, type ReactNode } from "react";

/**
 * Static document mirror used by lazy editor placeholders.
 *
 * The samples shown in the focus card and the theme paper only use a small
 * Markdown subset. Rendering the same lines with the same theme typography
 * tokens lets the browser wrap them identically to the live editor, so the
 * placeholder reserves the real responsive height instead of a fixed guess.
 */
export type DocumentPreviewLine =
  | { readonly kind: "blank" }
  | { readonly kind: "paragraph-separator" }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "list-item"; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string };

export function parseDocumentPreviewLines(markdown: string): DocumentPreviewLine[] {
  const lines = markdown.split(/\r?\n/u).map((line): DocumentPreviewLine => {
    if (line.trim().length === 0) return { kind: "blank" };

    const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (heading) {
      return { kind: "heading", level: heading[1].length, text: heading[2] };
    }

    const quote = /^>\s?(.*)$/u.exec(line);
    if (quote) return { kind: "quote", text: quote[1] };

    const listItem = /^-\s+(.*)$/u.exec(line);
    if (listItem) return { kind: "list-item", text: listItem[1] };

    return { kind: "paragraph", text: line };
  });

  // The editor projects the last blank line between two prose paragraphs to half
  // line-height (see paragraph-separator-projection); mirror it so loading heights agree.
  for (let start = 0; start < lines.length;) {
    if (lines[start].kind !== "blank") {
      start += 1;
      continue;
    }
    let end = start;
    while (end < lines.length && lines[end].kind === "blank") end += 1;
    if (
      end < lines.length &&
      start > 0 &&
      lines[start - 1].kind === "paragraph" &&
      lines[end].kind === "paragraph"
    ) {
      lines[end - 1] = { kind: "paragraph-separator" };
    }
    start = end;
  }
  return lines;
}

/** Renders inline code spans; sample paragraphs intentionally stay otherwise plain. */
function renderInline(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`)/gu);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code key={index} className="sf-doc-reserve__inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export interface StaticDocumentPreviewProps {
  readonly markdown: string;
  /** Focus's initial caret sits on the heading, so its ATX marker stays visible. */
  readonly showHeadingMarker?: boolean;
}

export function StaticDocumentPreview({
  markdown,
  showHeadingMarker = false,
}: StaticDocumentPreviewProps) {
  return (
    <div className="sf-doc-reserve" aria-hidden="true">
      {parseDocumentPreviewLines(markdown).map((line, index) => {
        switch (line.kind) {
          case "blank":
          case "paragraph-separator":
            return (
              <div
                key={index}
                className={`sf-doc-reserve__line${
                  line.kind === "paragraph-separator" ? " sf-doc-reserve__paragraph-separator" : ""
                }`}
              >
                <br />
              </div>
            );
          case "heading":
            return (
              <div
                key={index}
                className={`sf-doc-reserve__line sf-doc-reserve__heading sf-doc-reserve__heading--${line.level}`}
              >
                <span className="sf-doc-reserve__fold-toggle" aria-hidden="true" />
                <span className="sf-doc-reserve__widget-buffer" aria-hidden="true" />
                {showHeadingMarker ? (
                  <>
                    <span className="sf-doc-reserve__marker">{"#".repeat(line.level)}</span>
                    <span> {renderInline(line.text)}</span>
                  </>
                ) : (
                  renderInline(line.text)
                )}
              </div>
            );
          case "quote":
            return (
              <div key={index} className="sf-doc-reserve__line sf-doc-reserve__quote">
                {renderInline(line.text)}
              </div>
            );
          case "list-item":
            return (
              <div key={index} className="sf-doc-reserve__line sf-doc-reserve__list-item">
                <span className="sf-doc-reserve__list-marker" aria-hidden="true">
                  •
                </span>
                {renderInline(line.text)}
              </div>
            );
          case "paragraph":
            return (
              <div key={index} className="sf-doc-reserve__line">
                {renderInline(line.text)}
              </div>
            );
        }
      })}
    </div>
  );
}
