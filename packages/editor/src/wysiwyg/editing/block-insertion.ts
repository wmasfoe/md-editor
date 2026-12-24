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
// Match the desktop table template: empty cells keep a three-space placeholder.
const EMPTY_TABLE_CELL = "   ";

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
      const serializeRow = (cells: readonly string[]): string =>
        `| ${cells
          .map((cell) => (cell === "" ? EMPTY_TABLE_CELL : serializeTableRow([cell], false)))
          .join(" | ")} |`;
      const labels = Array.from({ length: columns }, (_, index) =>
        (headers?.[index] ?? "").replace(/[\r\n]+/gu, " "),
      );
      const delimiter = serializeTableRow(Array<string>(columns).fill("---"), true);
      const body = serializeRow(Array<string>(columns).fill(""));
      return [serializeRow(labels), delimiter, ...Array<string>(rows - 1).fill(body)].join("\n");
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

interface FencedBlockInfo {
  readonly unclosed: boolean;
}

function closingFenceMatches(text: string, fenceCharacter: string, fenceLength: number): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(text);
  return Boolean(match && match[1]![0] === fenceCharacter && match[1]!.length >= fenceLength);
}

/**
 * Identify fenced blocks from parsed metadata and real fence structure instead
 * of a fixed business kind. Custom syntax plugins (e.g. a plugin-owned diagram
 * fence) may expose neither standard codeBlock metadata nor a graphical editor
 * boundary for nested blocks, so fall back to the parsed marker ranges.
 */
function fencedBlockInfo(state: EditorState, record: MarkdownRangeRecord): FencedBlockInfo | null {
  if (record.codeBlock?.blockKind === "fenced") {
    return {
      unclosed:
        record.codeBlock.blockStatus === "unclosed" || record.codeBlock.closingFenceRange === null,
    };
  }
  if (record.graphicalCodeBlock) {
    return {
      unclosed:
        !record.graphicalCodeBlock.isClosed || record.graphicalCodeBlock.closingFenceRange === null,
    };
  }
  const { doc } = state;
  const openingLine = doc.lineAt(record.fullRange.from);
  const openingText = doc.sliceString(record.fullRange.from, openingLine.to);
  const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(openingText);
  if (!opening) return null;
  const fence = opening[1]!;
  const fenceCharacter = fence[0]!;
  const fenceLength = fence.length;
  if (fenceCharacter === "`" && opening[2]!.includes("`")) return null;
  // Parsed marker children can be materialised as standalone raw-fallback
  // records on the same fence line. Only treat the record as the fence block
  // when it owns the opening marker or spans beyond that single line.
  const fenceStart = record.fullRange.from + opening[1]!.length;
  const fenceEnd = fenceStart + fenceLength;
  const parsedOpeningMarker = record.markerRanges.some(
    (range) => range.from <= fenceStart && range.to >= fenceEnd && range.to <= openingLine.to,
  );
  const spansBeyondOpeningLine = record.fullRange.to > openingLine.to;
  if (!parsedOpeningMarker && !spansBeyondOpeningLine) return null;
  const closingMarker = record.markerRanges
    .toReversed()
    .find(
      (range) =>
        doc.lineAt(range.from).number > openingLine.number &&
        closingFenceMatches(doc.sliceString(range.from, range.to), fenceCharacter, fenceLength),
    );
  let closed = closingMarker !== undefined;
  if (!closed && spansBeyondOpeningLine) {
    const lastLine = doc.lineAt(Math.max(record.fullRange.from, record.fullRange.to - 1));
    if (lastLine.number > openingLine.number) {
      const openingOffset = record.fullRange.from - openingLine.from;
      const closingText = lastLine.text.slice(Math.min(lastLine.text.length, openingOffset));
      closed = closingFenceMatches(closingText, fenceCharacter, fenceLength);
    }
  }
  return { unclosed: !closed };
}

function cutsBlock(
  from: number,
  to: number,
  record: MarkdownRangeRecord,
  unclosed = false,
): boolean {
  const range = record.codeBlock?.sourceBlockRange ?? record.fullRange;
  const intersects =
    from === to
      ? range.from < from &&
        (from < range.to ||
          (from === range.to && (unclosed || record.codeBlock?.blockStatus === "unclosed")))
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
    records.some((record) => {
      const fenced = fencedBlockInfo(state, record);
      if (!fenced && !UNSPLITTABLE_BLOCKS.has(record.kind)) return false;
      return cutsBlock(from, to, record, fenced?.unclosed ?? false);
    })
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
      from <= record.fullRange.to &&
      // A position before the container's content (for example the physical
      // line head before its marker) is a top-level boundary, not content
      // inside the container; positions strictly inside the marker prefix stay
      // rejected by cutsBlock / the chain check below.
      from >= (record.contentRange?.from ?? record.fullRange.from),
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
  } else if (
    records.some((record) => {
      if (!CONTAINERS.has(record.kind)) return false;
      const contentFrom = record.contentRange?.from ?? record.fullRange.from;
      // The physical line head and the content boundary are valid insertion
      // boundaries for containers. Prefix positions remain valid unless they
      // fall strictly inside one of the parsed marker ranges.
      if (from === to && from < contentFrom && from >= record.fullRange.from) {
        return record.markerRanges.some(({ from: start, to: end }) => start < from && from < end);
      }
      return cutsBlock(from, to, record);
    })
  ) {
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
