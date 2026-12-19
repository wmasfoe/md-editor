import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { getM3TableFixture } from "../../src/markdown/fixtures.ts";
import {
  markdownRangeIndexField,
  type MarkdownRangeIndex,
} from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  inspectWysiwygProjection,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { serializeTableRow } from "../../src/wysiwyg/editing/table-editing.ts";
import {
  escapeTableCellText,
  splitTableRowCells,
} from "../../src/wysiwyg/widgets/table/cell-text.ts";
import { findLayoutDecorationsForTesting } from "../../src/testing.ts";

interface ProjectionHarness {
  readonly state: EditorState;
  readonly index: MarkdownRangeIndex;
  readonly diagnostics: WysiwygDiagnostics;
}

function createTableHarness(
  doc: string,
  features: readonly ("tables" | "blocks" | "frontmatter")[] = ["tables", "blocks"],
): ProjectionHarness {
  const diagnostics = new WysiwygDiagnostics();
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures([...features, "default-atoms", "headings"]),
      wysiwygProjectionField,
    ],
  });
  return { state, index: state.field(markdownRangeIndexField), diagnostics };
}

describe("M3 table projection", () => {
  it("always replaces a table with a single grid widget decoration", () => {
    const fixture = getM3TableFixture("M3T-F01");
    const { state, index } = createTableHarness(fixture.markdown);
    const projection = inspectWysiwygProjection(state);

    const table = index.byKind("table")[0];
    expect(table).toBeDefined();
    expect(projection.layoutDecorationCount).toBeGreaterThan(0);
    expect(projection.atomicRangeCount).toBeGreaterThan(0);
    expect(projection.protectedRanges).toContainEqual({ ...table.fullRange, kind: "table" });
  });

  it("routes the table widget through the whole-line replacement contract", () => {
    const fixture = getM3TableFixture("M3T-F01");
    const { state, index } = createTableHarness(fixture.markdown);
    const table = index.byKind("table")[0];
    const [probe] = findLayoutDecorationsForTesting(state, "table-widget");

    // 不对称 Inclusivity：起点覆盖避免上方幽灵空行，终点不覆盖避免吞并下方换行。
    expect(probe?.spec).toMatchObject({
      block: true,
      inclusiveStart: true,
      inclusiveEnd: false,
    });
    // 整行替换的起点必须落在行首，否则 CM6 仍会合成幽灵空行。
    expect(state.doc.lineAt(probe.from).from).toBe(probe.from);
    expect(probe.to).toBe(table.fullRange.to + 1);
  });

  it("keeps the full table protected even when the cursor is inside the table range", () => {
    const fixture = getM3TableFixture("M3T-F01");
    const { state, index } = createTableHarness(fixture.markdown);
    const table = index.byKind("table")[0];
    const inside = state.update({
      selection: EditorSelection.cursor(table.fullRange.from + 1),
    }).state;
    const projection = inspectWysiwygProjection(inside);

    expect(projection.activeSyntaxIds).not.toContain(table.id);
    expect(projection.protectedRanges).toContainEqual({ ...table.fullRange, kind: "table" });
    expect(projection.layoutDecorationCount).toBeGreaterThan(0);
  });

  it("does not project tables when the tables feature is disabled", () => {
    const fixture = getM3TableFixture("M3T-F01");
    const { state, index } = createTableHarness(fixture.markdown, ["blocks"]);
    const projection = inspectWysiwygProjection(state);

    const table = index.byKind("table")[0];
    expect(table).toBeDefined();
    expect(projection.atomicRangeCount).toBe(0);
  });

  it("projects a table whose body row is missing the closing pipe", () => {
    const source = "| a | b |\n| - | - |\n| 1 |";
    const { state, index } = createTableHarness(source);
    const projection = inspectWysiwygProjection(state);

    const table = index.byKind("table")[0];
    expect(table).toBeDefined();
    expect(projection.protectedRanges).toContainEqual({ ...table.fullRange, kind: "table" });
    expect(projection.layoutDecorationCount).toBeGreaterThan(0);
  });

  it("refuses to add range index records for non-table syntax", () => {
    const incomplete = "Just a header\n| --- |\nno body";
    const { index } = createTableHarness(incomplete);
    expect(index.byKind("table")).toEqual([]);
  });

  it("keeps unrelated records stable when only a body row text is edited", () => {
    const fixture = getM3TableFixture("M3T-F01");
    const { state } = createTableHarness(fixture.markdown);
    const beforeTable = state.field(markdownRangeIndexField).byKind("table")[0];

    const editAt = fixture.markdown.indexOf("a | b") + 1;
    const next = state.update({ changes: { from: editAt, insert: "X" } }).state;
    const afterTable = next.field(markdownRangeIndexField).byKind("table")[0];

    expect(afterTable).toBeDefined();
    expect(afterTable.id).not.toBe(beforeTable.id);
    expect(afterTable.tableBlock?.columnCount).toBe(beforeTable.tableBlock?.columnCount);
    expect(afterTable.tableBlock?.alignments).toEqual(beforeTable.tableBlock?.alignments);
  });
});

describe("M3 table row cell splitting", () => {
  it("splits a leading-pipes row into trimmed cells", () => {
    expect(splitTableRowCells("| a | b | c |")).toEqual(["a", "b", "c"]);
  });

  it("keeps escaped pipes inside a cell", () => {
    expect(splitTableRowCells("| a\\|b | c |")).toEqual(["a\\|b", "c"]);
  });

  it("handles a row without leading pipes", () => {
    expect(splitTableRowCells("a | b")).toEqual(["a", "b"]);
  });

  it("trims surrounding whitespace from cells", () => {
    expect(splitTableRowCells("|  a  |  b  |")).toEqual(["a", "b"]);
  });

  it("preserves empty cells in row splitting", () => {
    expect(splitTableRowCells("|  |  |")).toEqual(["", ""]);
    expect(splitTableRowCells("| |")).toEqual([""]);
    expect(splitTableRowCells("| a | | b |")).toEqual(["a", "", "b"]);
  });

  it("两端管道逐行判定：表头无首管道时，带首管道的 body 行不得多出幽灵列", () => {
    // GFM 允许前后管道混用；`hasLeadingPipes` 只取自表头/分隔行。
    const source = "A | B\n--- | ---\n| a\\|b | 2 |\nx | y";
    const { state, index } = createTableHarness(source);
    const table = index.byKind("table")[0];
    expect(table).toBeDefined();
    expect(table.tableBlock?.columnCount).toBe(2);
    expect(table.tableBlock?.hasLeadingPipes).toBe(false);

    const bodyRows = table.tableBlock!.bodyRowRanges.map((range) =>
      splitTableRowCells(state.sliceDoc(range.from, range.to)),
    );
    // 首行带首管道 → 2 格；末行无首管道 → 同样 2 格。任一行都不得出现空首列。
    expect(bodyRows).toEqual([
      ["a\\|b", "2"],
      ["x", "y"],
    ]);
  });
});

describe("M3 table editing serialization", () => {
  it("serializes leading-pipe rows and escapes cell pipes", () => {
    expect(serializeTableRow(["a", "b|c", "d"], true)).toBe("| a | b\\|c | d |");
    expect(escapeTableCellText("x|y\nz")).toBe("x\\|y z");
  });

  it("serializes rows without leading pipes", () => {
    expect(serializeTableRow(["a", "b"], false)).toBe("a | b");
  });
});
