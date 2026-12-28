import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { parseMdxJsxElements, type MdxCalloutLiteral } from "./mdx-parse.ts";

/** Resolve the exact parsed element in its document context, including Markdown containers. */
export function readMdxCalloutProperties(
  source: string,
  range: SourceRange,
): readonly MdxCalloutLiteral[] {
  const element = parseMdxJsxElements(source).find(
    ({ from, to, calloutLiterals }) => calloutLiterals && from === range.from && to === range.to,
  );
  return element?.calloutLiterals ?? [];
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
  "\t": "&#9;",
  "\n": "&#10;",
  "\r": "&#13;",
};

function encodeLiteral(value: string, quote: MdxCalloutLiteral["quote"]): string | null {
  // MDX normalizes NUL and cannot round-trip unpaired UTF-16 surrogates through a UTF-8 file.
  if (value.includes("\0") || /[\uD800-\uDFFF]/u.test(value)) return null;
  return value.replace(/[&<>"'\t\n\r]/gu, (character) => {
    if ((character === '"' || character === "'") && character !== quote) return character;
    return ENTITIES[character] ?? character;
  });
}

/** Preserve the original entity spelling when the literal's decoded value is unchanged. */
export function encodeMdxCalloutProperty(
  literal: MdxCalloutLiteral,
  value: string,
): { readonly insert: string } | "invalid" | "unchanged" {
  if (value === literal.value) return "unchanged";
  const insert = encodeLiteral(value, literal.quote);
  return insert === null ? "invalid" : { insert };
}
