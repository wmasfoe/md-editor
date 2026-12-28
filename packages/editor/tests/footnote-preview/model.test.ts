import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  definitionText,
  footnoteById,
  resolveFootnote,
  selectedFootnote,
} from "../../src/footnote-preview/model.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";

function create(markdownText: string) {
  return EditorState.create({
    doc: markdownText,
    extensions: [markdown({ extensions: M1_MARKDOWN_EXTENSIONS }), markdownRangeIndexField],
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
