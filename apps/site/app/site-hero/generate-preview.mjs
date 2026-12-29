// Run from the workspace root:
// pnpm --filter @md-editor/compiler exec node --input-type=module -e 'import { renderStaticHtml } from "@md-editor/compiler"; import { generatePreview } from "../../apps/site/app/site-hero/generate-preview.mjs"; generatePreview(renderStaticHtml);'
import { writeFileSync } from "node:fs";
import { heroCopy } from "./copy.ts";

export function generatePreview(renderStaticHtml) {
  const html = Object.fromEntries(
    Object.entries(heroCopy).map(([locale, copy]) => {
      const markdown = [
        `## ${copy.title}`,
        copy.opening,
        `> ${copy.quote}`,
        `${copy.beforeMark}==${copy.mark}==${copy.afterMark}`,
        `### ${copy.section}`,
        copy.ending,
      ].join("\n\n");
      // Keep the compiler's markup and add only the three animation anchors.
      const document = renderStaticHtml(markdown, {
        includeMarkers: false,
        customRenderer: {
          heading: (token, next) =>
            token.level === 2
              ? next().replace(/(<h2\b[^>]*>)(.*)(<\/h2>)/, "$1<span data-hero-title>$2</span>$3")
              : next(),
          blockquote: (_, next) =>
            next().replace(
              "<blockquote>",
              '<blockquote><span data-hero-quote aria-hidden="true"></span>',
            ),
          highlight: (_, next) =>
            next().replace("<mark>", '<mark><span data-hero-mark aria-hidden="true"></span>'),
        },
      }).html;
      for (const anchor of ["title", "quote", "mark"]) {
        if (!document.includes(`data-hero-${anchor}`)) {
          throw new Error(`Missing ${anchor} anchor for the ${locale} preview`);
        }
      }
      return [locale, document];
    }),
  );
  writeFileSync(
    new URL("./preview-html.json", import.meta.url),
    `${JSON.stringify(html, null, 2)}\n`,
  );
}
