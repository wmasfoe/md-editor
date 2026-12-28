import type { EditorState } from "@codemirror/state";
import { parser } from "@lezer/markdown";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { type MarkdownRangeIndex, markdownRangeIndexField } from "../markdown/range-index.ts";

function currentIndex(state: EditorState): MarkdownRangeIndex | null {
  const index = state.field(markdownRangeIndexField, false);
  // A partial index cannot prove that a label has no other definition.
  return index?.coverage.complete ? index : null;
}

function isFootnote(
  record: MarkdownRangeRecord | null,
  node: string,
): record is MarkdownRangeRecord {
  return (
    record?.nodeName === node &&
    record.kind === "footnote" &&
    record.parserCoverage === "complete" &&
    record.renderPolicy === "source-only-atom"
  );
}

function labelOf(state: EditorState, record: MarkdownRangeRecord): string {
  // FootnoteMark already denotes the exact accepted label and, for definitions, the colon.
  const marker = record.markerRanges[0];
  return marker
    ? state.sliceDoc(
        marker.from + 2,
        marker.to - (record.nodeName === "FootnoteDefinition" ? 2 : 1),
      )
    : "";
}

function blockedByContainer(index: MarkdownRangeIndex, record: MarkdownRangeRecord): boolean {
  const { from, to } = record.fullRange;
  return index.overlapping(from, to).some(({ kind }) => {
    switch (kind) {
      case "mdx-jsx":
      case "table":
      case "html":
      case "deferred-code":
        return true;
      case "link":
      case "reference-link":
      case "image":
      case "reference-image":
      case "autolink":
        return record.nodeName === "Footnote";
      default:
        return false;
    }
  });
}

export function footnoteById(
  state: EditorState,
  id: string,
  node: "Footnote" | "FootnoteDefinition" = "Footnote",
): MarkdownRangeRecord | null {
  const index = currentIndex(state);
  const record = index?.get(id) ?? null;
  if (!index || !isFootnote(record, node) || blockedByContainer(index, record)) return null;
  if (node === "FootnoteDefinition") return record;

  const { from, to } = record.fullRange;
  // The footnote extension runs before the inline-link parser. Ask the standard parser
  // about this ambiguous form without changing the existing syntax or atom projection.
  if (state.sliceDoc(to, to + 1) === "(") {
    const source = state.sliceDoc(from, record.blockRange.to);
    const link = parser.parse(source).topNode.firstChild?.firstChild;
    if (link?.name === "Link" && link.from === 0 && link.to > to - from) return null;
  }
  return record;
}

export function selectedFootnote(
  state: EditorState,
  node: "Footnote" | "FootnoteDefinition" = "Footnote",
): MarkdownRangeRecord | null {
  const { main, ranges } = state.selection;
  if (ranges.length !== 1 || main.empty) return null;
  const record = currentIndex(state)
    ?.overlapping(main.from, main.to)
    .find(
      (item) =>
        isFootnote(item, node) &&
        item.fullRange.from === main.from &&
        item.fullRange.to === main.to,
    );
  return record ? footnoteById(state, record.id, node) : null;
}

const definitionsByIndex = new WeakMap<
  MarkdownRangeIndex,
  ReadonlyMap<string, readonly MarkdownRangeRecord[]>
>();

export function resolveFootnote(
  state: EditorState,
  reference: MarkdownRangeRecord,
):
  | { readonly status: "missing" | "conflict" }
  | { readonly status: "ready"; readonly definition: MarkdownRangeRecord } {
  const index = currentIndex(state);
  if (!index) return { status: "missing" };
  let definitions = definitionsByIndex.get(index);
  if (!definitions) {
    const grouped = new Map<string, MarkdownRangeRecord[]>();
    // Only visit definitions. The existing Markdown index owns incremental syntax parsing.
    for (const record of index.footnoteDefinitions) {
      if (!isFootnote(record, "FootnoteDefinition") || blockedByContainer(index, record)) continue;
      const label = labelOf(state, record);
      if (!label) continue;
      const matches = grouped.get(label);
      if (matches) matches.push(record);
      else grouped.set(label, [record]);
    }
    definitionsByIndex.set(index, (definitions = grouped));
  }
  const matches = definitions.get(labelOf(state, reference));
  if (matches?.length === 1) return { status: "ready", definition: matches[0] };
  return { status: matches ? "conflict" : "missing" };
}

export function definitionText(state: EditorState, record: MarkdownRangeRecord): string {
  // Body text is read for display only, never retained by the navigation session or index.
  return state
    .sliceDoc(record.markerRanges[0]?.to ?? record.fullRange.to, record.fullRange.to)
    .replace(/^[ \t]+/u, "");
}
