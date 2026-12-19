import { preloadOptionalModules } from "../../src/module-loader.ts";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { collectMdxCandidateRanges } from "../../src/markdown/extractors/mdx.ts";
import { markdownRangeIndexField, mdxModeFacet } from "../../src/markdown/range-index.ts";
import * as mdxParse from "../../src/markdown/mdx-parse.ts";

function createMdxState(doc: string): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      mdxModeFacet.of(true),
      markdownRangeIndexField,
    ],
  });
}

function mdxRecordNames(state: EditorState): readonly string[] {
  return state
    .field(markdownRangeIndexField)
    .byKind("mdx-jsx")
    .map((record) => record.nodeName);
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("MDX candidate prefilter: legal br tags do not trigger full MDX parse", () => {
  it("collectMdxCandidateRanges returns only non-linebreak uppercase tag starts", () => {
    const source = '甲<Br/>乙<BR />丙<Br title="a>b"/>丁<Callout/>戊</Br>己';
    const candidates = collectMdxCandidateRanges(source);
    expect(candidates.map((c) => source.slice(c.from, c.to))).toEqual(["<", "<"]);
    expect(candidates.map((c) => c.from)).toEqual([
      source.indexOf("<Callout"),
      source.lastIndexOf("</Br>"),
    ]);
  });

  it("does not call MDX parser for pure legal br documents on create or edits", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const variants = ["<Br/>", "<BR />", "<br/>", '<Br title="a>b"/>'];
      const doc = Array.from(
        { length: 60 },
        (_, index) => `第${index}段。第一行${variants[index % variants.length]}第二行`,
      ).join("\n\n");
      let state = createMdxState(doc);
      expect(spy).not.toHaveBeenCalled();
      expect(mdxRecordNames(state)).toEqual([]);
      expect(state.field(markdownRangeIndexField).mdxCandidateRanges).toEqual([]);

      const pos = doc.indexOf("第30段");
      state = state.update({
        changes: { from: pos + 2, insert: "甲" },
        selection: EditorSelection.cursor(pos + 3),
      }).state;
      state = state.update({
        changes: { from: pos + 2, to: pos + 3, insert: "" },
        selection: EditorSelection.cursor(pos + 2),
      }).state;
      expect(spy).not.toHaveBeenCalled();
      expect(mdxRecordNames(state)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps real components, body, attr >, mixed and invalid cases correct", () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ["<Callout>body</Callout>", ["mdx-jsx:Callout"]],
      ["<Br>text</Br>", ["mdx-jsx:Br"]],
      ["<BR>text</BR>", ["mdx-jsx:BR"]],
      ["<Brx/>", ["mdx-jsx:Brx"]],
      ["<Br title='a>b'>text</Br>", ["mdx-jsx:Br"]],
      ["混合<Br/>和<Callout/>", ["mdx-jsx:Callout"]],
      ['<Br data-x="<Callout/>" />', []],
      ['<Br/ class="x">', []],
      ["<Br>never closed", []],
      ["<Br attr={expr}>", []],
    ];
    for (const [source, expected] of cases) {
      expect(mdxRecordNames(createMdxState(source))).toEqual(expected);
    }
  });

  it("parses only when an edit turns br into a component, and stops after reverting", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const doc = Array.from({ length: 20 }, (_, index) => `第${index}段。甲<Br/>乙`).join("\n\n");
      let state = createMdxState(doc);
      expect(spy).not.toHaveBeenCalled();
      const target = doc.indexOf("<Br/>");
      state = state.update({
        changes: { from: target, to: target + "<Br/>".length, insert: "<Callout/>" },
        selection: EditorSelection.cursor(target + "<Callout/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      state = state.update({
        changes: { from: target, to: target + "<Callout/>".length, insert: "<Br/>" },
        selection: EditorSelection.cursor(target + "<Br/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual([]);

      state = state.update({
        changes: { from: target, to: target + "<Br/>".length, insert: "<Callout/>" },
        selection: EditorSelection.cursor(target + "<Callout/>".length),
      }).state;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps components on unrelated edits, drops them on deletion, and isolates documents", () => {
    const spy = vi.spyOn(mdxParse, "parseMdxJsxElements");
    try {
      const component = "<Callout>body</Callout>";
      let state = createMdxState(`${component}\n\n前文\n\n后文`);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      const tail = state.doc.toString().length;
      state = state.update({
        changes: { from: tail, insert: "甲" },
        selection: EditorSelection.cursor(tail + 1),
      }).state;
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(mdxRecordNames(state)).toEqual(["mdx-jsx:Callout"]);

      const removed = state.doc.toString().indexOf(component);
      const beforeDeleteCalls = spy.mock.calls.length;
      state = state.update({
        changes: { from: removed, to: removed + component.length, insert: "" },
        selection: EditorSelection.cursor(removed),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeDeleteCalls);
      expect(mdxRecordNames(state)).toEqual([]);

      const brOnly = Array.from({ length: 10 }, () => "段落<BR />行").join("\n\n");
      let other = createMdxState(brOnly);
      const beforeSwitch = spy.mock.calls.length;
      other = other.update({
        changes: { from: 0, to: other.doc.length, insert: component },
        selection: EditorSelection.cursor(component.length),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeSwitch + 1);
      expect(mdxRecordNames(other)).toEqual(["mdx-jsx:Callout"]);
      const beforeBack = spy.mock.calls.length;
      other = other.update({
        changes: { from: 0, to: other.doc.length, insert: brOnly },
        selection: EditorSelection.cursor(0),
      }).state;
      expect(spy.mock.calls.length).toBe(beforeBack);
      expect(mdxRecordNames(other)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});
