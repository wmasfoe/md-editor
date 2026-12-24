import type { EditorState } from "@codemirror/state";
import { normalizeLineEndings } from "@md-editor/shared";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import {
  containerPrefixComponentsWithRecordsAt,
  hasVisibleDocumentContent,
} from "../../markdown/line-break-container-prefix.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { isWysiwygChangeAllowed } from "../state/change-protection.ts";
import { serializeTableRow } from "./table-editing.ts";

export type InsertBlockInput =
  | {
      readonly kind: "table";
      /** Total rows, including the header. */
      readonly rows: number;
      readonly columns: number;
      /** Optional header labels in the host's language. Omitted labels stay blank. */
      readonly headers?: readonly string[];
    }
  | { readonly kind: "markdown"; readonly markdown: string };

const MAX_TABLE_DIMENSION = 100;

const UNSPLITTABLE_BLOCKS: ReadonlySet<string> = new Set([
  "deferred-code",
  "deferred-table",
  "table",
  "frontmatter",
  "html",
  "mdx-jsx",
  "heading-setext",
]);

const CONTAINERS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-ordered",
  "list-item-unordered",
]);

function renderBlock(block: InsertBlockInput): string | null {
  if (!block || typeof block !== "object") return null;
  switch (block.kind) {
    case "markdown": {
      if (typeof block.markdown !== "string") return null;
      const markdown = normalizeLineEndings(block.markdown).replace(/^\n+|\n+$/gu, "");
      return markdown.trim() ? markdown : null;
    }
    case "table": {
      const { rows, columns, headers } = block;
      if (
        ![rows, columns].every(
          (size) => Number.isInteger(size) && size >= 1 && size <= MAX_TABLE_DIMENSION,
        ) ||
        (headers !== undefined &&
          (!Array.isArray(headers) ||
            headers.length > columns ||
            headers.some((label) => typeof label !== "string")))
      )
        return null;
      const labels = Array.from({ length: columns }, (_, index) =>
        (headers?.[index] ?? "").replace(/[\r\n]+/gu, " "),
      );
      const delimiter = serializeTableRow(Array<string>(columns).fill("---"), true);
      const body = serializeTableRow(Array<string>(columns).fill(""), true);
      return [
        serializeTableRow(labels, true),
        delimiter,
        ...Array<string>(rows - 1).fill(body),
      ].join("\n");
    }
    default:
      return null;
  }
}

type BlockPlan =
  | { readonly status: "invalid-block" | "unsupported-position" }
  | { readonly status: "planned"; readonly insert: string; readonly anchor: number };

function includesBlock(from: number, to: number, record: MarkdownRangeRecord): boolean {
  return from <= record.fullRange.from && to >= record.fullRange.to;
}

function cutsBlock(from: number, to: number, record: MarkdownRangeRecord): boolean {
  const range = record.codeBlock?.sourceBlockRange ?? record.fullRange;
  const intersects =
    from === to
      ? range.from < from &&
        (from < range.to || (from === range.to && record.codeBlock?.blockStatus === "unclosed"))
      : from < range.to && to > range.from;
  // A leading edit would turn YAML frontmatter into ordinary Markdown.
  if (record.kind === "frontmatter" && from <= range.from && to < range.to) return true;
  return intersects && !(from <= range.from && to >= range.to);
}

const isBlankText = (value: string) => /^[ \t]*$/u.test(value);

function topLevelBoundaries(state: EditorState, from: number, to: number): [string, string] {
  const { doc } = state;
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  const left = doc.sliceString(first.from, from);
  const right = doc.sliceString(to, last.to);
  const prefix =
    from === 0
      ? ""
      : !isBlankText(left)
        ? "\n\n"
        : left.length > 0 || (first.number > 1 && !isBlankText(doc.line(first.number - 1).text))
          ? "\n"
          : "";
  const suffix =
    to === doc.length
      ? ""
      : !isBlankText(right)
        ? "\n\n"
        : right.length > 0 ||
            (last.number < doc.lines && !isBlankText(doc.line(last.number + 1).text))
          ? "\n"
          : "";
  return [prefix, suffix];
}

export function planBlockInsertion(
  state: EditorState,
  from: number,
  to: number,
  block: InsertBlockInput,
): BlockPlan {
  const body = renderBlock(block);
  if (body === null) return { status: "invalid-block" };
  const index = state.field(markdownRangeIndexField);
  const { doc } = state;
  const line = doc.lineAt(from);
  const endLine = doc.lineAt(to);
  if (index.coverage.to < endLine.to) return { status: "unsupported-position" };
  const records = index.touching(from, to);
  if (
    records.some((record) => UNSPLITTABLE_BLOCKS.has(record.kind) && cutsBlock(from, to, record))
  ) {
    return { status: "unsupported-position" };
  }

  // A local block insertion must not split container markers or move unrelated items.
  // Inside a single text line, indent the inserted block using the real parsed containers.
  const containers = records.filter(
    (record) =>
      CONTAINERS.has(record.kind) &&
      !includesBlock(from, to, record) &&
      record.fullRange.from <= from &&
      from <= record.fullRange.to,
  );
  let [prefix, suffix] = topLevelBoundaries(state, from, to);
  let markdown = body;
  if (containers.length) {
    const chain = containerPrefixComponentsWithRecordsAt(state, from);
    if (
      line.number !== endLine.number ||
      chain.length !== containers.length ||
      chain.some(
        ({ record }) => from < (record.contentRange?.from ?? from) || to > record.fullRange.to,
      )
    )
      return { status: "unsupported-position" };
    const indent = chain.map(({ contribution }) => contribution).join("");
    const blankLine = indent.trimEnd();
    const hasBefore = hasVisibleDocumentContent(state, line.from, from);
    prefix = hasBefore ? `\n${blankLine}\n${indent}` : "";
    markdown = body.split("\n").join(`\n${indent}`);
    if (to < line.to) suffix = `\n${blankLine}\n${indent}`;
  } else if (records.some((record) => CONTAINERS.has(record.kind) && cutsBlock(from, to, record))) {
    return { status: "unsupported-position" };
  }

  const insert = prefix + markdown + suffix;
  // Check the captured range, even when UI focus has moved the current selection.
  const target = state.update({ selection: { anchor: from, head: to }, filter: false }).state;
  if (!isWysiwygChangeAllowed(target.update({ changes: { from, to, insert }, filter: false }))) {
    return { status: "unsupported-position" };
  }
  return { status: "planned", insert, anchor: from + prefix.length + markdown.length };
}
