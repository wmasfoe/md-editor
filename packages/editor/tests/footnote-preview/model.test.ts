import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { beforeAll, describe, expect, it } from "vitest";
import {
  definitionText,
  footnoteById,
  resolveFootnote,
  selectedFootnote,
} from "../../src/footnote-preview/model.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  MarkdownRangeIndex,
  markdownRangeIndexField,
  mdxModeFacet,
} from "../../src/markdown/range-index.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";

beforeAll(preloadOptionalModules);

function create(markdownText: string, mdx = false) {
  return EditorState.create({
    doc: markdownText,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      markdownRangeIndexField,
      mdxModeFacet.of(mdx),
    ],
  });
}

function references(state: EditorState) {
  return state
    .field(markdownRangeIndexField)
    .byKind("footnote")
    .filter((record) => record.nodeName === "Footnote");
}

describe("footnote preview resolution", () => {
  it("uses exact labels and the current plain-text body, including an empty definition", () => {
    const state = create(
      "A [^A] a [^a] Empty [^empty]\n\n[^A]: **raw** <em>markup</em>\n\n[^a]: another\n\n[^empty]:",
    );
    const results = references(state).map((record) => {
      const resolved = resolveFootnote(state, record);
      return resolved.status === "ready"
        ? definitionText(state, resolved.definition)
        : resolved.status;
    });
    expect(results).toEqual(["**raw** <em>markup</em>", "another", ""]);
  });

  it("excludes escapes, fenced/inline code and ordinary links but retains adjacent references", () => {
    const state = create(
      [
        String.raw`keep [^note][^note] and [^note][real](https://example.org)`,
        "\\[^note] and `[^note]` and [inside [^note]](https://example.org) and [^note](https://example.org)",
        "",
        "```md",
        "[^note]: code",
        "```",
        "",
        "[^note]: real",
      ].join("\n"),
    );
    const eligible = references(state).filter(({ id }) => footnoteById(state, id));
    expect(eligible).toHaveLength(3);
    const resolved = resolveFootnote(state, eligible[0]);
    expect(resolved.status === "ready" && definitionText(state, resolved.definition)).toBe("real");
  });

  it("rebuilds the resolution after definition edits change uniqueness", () => {
    let state = create("[^key]\n\n[^key]: original\n\n[^key]: also");
    const result = () => resolveFootnote(state, references(state)[0]);
    expect(result().status).toBe("conflict");
    state = state.update({ changes: { from: state.doc.line(5).from, to: state.doc.length } }).state;
    expect(result().status).toBe("ready");
    state = state.update({ changes: { from: state.doc.line(3).from, to: state.doc.length } }).state;
    expect(result().status).toBe("missing");
  });

  it("excludes angle-bracket and bare autolinks containing footnote syntax", () => {
    const state = create(
      "<https://example.org/[^note]> https://example.org/[^note] [^note]\n\n[^note]: Body",
    );
    expect(state.field(markdownRangeIndexField).byKind("autolink")).toHaveLength(2);
    const eligible = references(state).filter(({ id }) => footnoteById(state, id));
    expect(eligible.map(({ fullRange }) => fullRange.from)).toEqual([
      state.doc.line(1).text.lastIndexOf("[^note]"),
    ]);
  });

  it("excludes references and duplicate definitions inside an MDX component", () => {
    const state = create(
      "Outside [^note]\n\n<Callout>\n\nInside [^note]\n\n[^note]: Hidden\n\n</Callout>\n\n[^note]: Visible",
      true,
    );
    const index = state.field(markdownRangeIndexField);
    expect(index.byKind("mdx-jsx")).toHaveLength(1);
    const [outer, inner] = references(state);
    const [hidden, visible] = index.footnoteDefinitions;
    expect(footnoteById(state, inner.id)).toBeNull();
    expect(footnoteById(state, hidden.id, "FootnoteDefinition")).toBeNull();
    expect(resolveFootnote(state, outer)).toEqual({ status: "ready", definition: visible });
    expect(definitionText(state, visible)).toBe("Visible");
  });

  it("does not trust even complete records in a partially covered document", () => {
    const source = "[^note]\n\n[^note]: Body\n\nUnparsed tail.";
    const complete = create(source).field(markdownRangeIndexField);
    const coverage = { to: source.indexOf("Unparsed"), complete: false };
    const index = new MarkdownRangeIndex(
      complete.records,
      coverage,
      source.length,
      complete.version,
    );
    const reference = index.byKind("footnote")[0];
    const { from, to } = reference.fullRange;
    const state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
      extensions: [markdownRangeIndexField.init(() => index)],
    });
    expect(reference.parserCoverage).toBe("complete");
    expect(selectedFootnote(state)).toBeNull();
    expect(footnoteById(state, reference.id)).toBeNull();
    expect(resolveFootnote(state, reference)).toEqual({ status: "missing" });
  });

  it("distinguishes exact backward selections from adjacent links and caret positions", () => {
    let state = create("[^key][link](https://example.org)\n\n[^key]: note");
    const { from, to } = references(state)[0].fullRange;
    state = state.update({
      selection: EditorSelection.create([EditorSelection.range(to, from)]),
    }).state;
    expect(selectedFootnote(state)?.fullRange).toEqual({ from, to });
    state = state.update({ selection: { anchor: to } }).state;
    expect(selectedFootnote(state)).toBeNull();
  });
});
