import { EditorState } from "@codemirror/state";
import { parser } from "@lezer/markdown";
import { beforeAll, describe, expect, it } from "vitest";
import {
  planMdxCalloutPropertyChanges,
  readMdxCalloutProperties,
} from "../../src/markdown/mdx-callout-properties.ts";
import { parseMdxJsxElements } from "../../src/markdown/mdx-parse.ts";
import { buildMarkdownRangeIndex } from "../../src/markdown/range-index.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("static MDX Callout properties", () => {
  it("replaces just the selected values in a mixed-quote tag in a CRLF container", () => {
    const source = [
      "🪶 Prelude",
      "",
      "> <Callout",
      ">   data-label='title=\"decoy\" />'",
      '>   type = "info"',
      ">   title =",
      ">     'One &amp; two > three'",
      "> >",
      "> body **with**  spaces",
      "> </Callout>",
      "",
      '<Callout title="One &amp; two > three" />',
    ].join("\r\n");
    const callout = parseMdxJsxElements(source)[0]!;
    const properties = readMdxCalloutProperties(source, callout);
    expect(
      properties.map(({ name, value, quote, from, to }) => ({
        name,
        value,
        quote,
        raw: source.slice(from, to),
      })),
    ).toEqual([
      { name: "type", value: "info", quote: '"', raw: "info" },
      { name: "title", value: "One & two > three", quote: "'", raw: "One &amp; two > three" },
    ]);

    const title = ` A 'quote' "too" &copy; <tag> 📝 ${"\t\r\n"}{literal} `;
    const changes = planMdxCalloutPropertyChanges(properties, { type: "success", title });
    const state = EditorState.create({
      doc: source,
      extensions: EditorState.lineSeparator.of("\r\n"),
    });
    // CodeMirror uses one position per line break; the source parser takes the editor's LF form.
    const editorSource = state.doc.toString();
    const editorCallout = parseMdxJsxElements(editorSource)[0]!;
    const editorChanges = planMdxCalloutPropertyChanges(
      readMdxCalloutProperties(editorSource, editorCallout),
      { type: "success", title },
    );
    expect(changes).toHaveLength(2);
    expect(editorChanges).not.toBeNull();
    const edited = state.sliceDoc(0, state.doc.length);
    expect(edited).toBe(source);
    const transaction = state.update({ changes: editorChanges ?? [] });
    const result = transaction.state.sliceDoc(0, transaction.newDoc.length);
    expect(result).toBe(
      source
        .replace('type = "info"', 'type = "success"')
        .replace(
          "'One &amp; two > three'",
          `' A &apos;quote&apos; "too" &amp;copy; &lt;tag&gt; 📝 &#9;&#13;&#10;{literal} '`,
        ),
    );
    const reparsed = parseMdxJsxElements(result)[0]!;
    expect(reparsed.attributes).toEqual([
      { name: "data-label", value: 'title="decoy" />' },
      { name: "type", value: "success" },
      { name: "title", value: title },
    ]);
  });

  it("inserts into an empty literal and preserves alternate entity spellings for unchanged values", () => {
    const source = `Text <Callout title="" type='&#105;nfo'/> after`;
    const callout = parseMdxJsxElements(source)[0]!;
    const properties = readMdxCalloutProperties(source, callout);
    expect(planMdxCalloutPropertyChanges(properties, { title: "", type: "info" })).toEqual([]);
    const changes = planMdxCalloutPropertyChanges(properties, { title: `"new" and 'old' \\end` });
    expect(
      EditorState.create({ doc: source })
        .update({ changes: changes ?? [] })
        .newDoc.toString(),
    ).toBe(`Text <Callout title="&quot;new&quot; and 'old' \\end" type='&#105;nfo'/> after`);
    expect(readMdxCalloutProperties(source, { from: callout.from, to: callout.to - 1 })).toEqual(
      [],
    );
  });

  it.each(["\0", "\uD800", "\uDC00"])(
    "rejects an unrepresentable draft without partial edits (%j)",
    (title) => {
      const source = '<Callout type="info" title="old" />';
      const properties = readMdxCalloutProperties(source, { from: 0, to: source.length });
      expect(planMdxCalloutPropertyChanges(properties, { type: "danger", title })).toBeNull();
    },
  );

  it.each([
    '<Callout title="old" title="new" />',
    '<Callout type="info" type="danger" />',
    '<Callout title="safe" data-x="a" data-x="b" />',
    '<Callout title="safe" {...props} />',
    '<Callout title="safe" data-x={value} />',
    "<Callout title={value} />",
    "<Callout type />",
    '<Callout title="unclosed />',
    '<Callout title="first\nsecond" />',
    '> <Callout title="first\n> second" />',
    '<Callout title="safe">before {value} after</Callout>',
    '<Callout title="safe"><Example value={dynamic} /></Callout>',
    '<Callout {...props}><Callout title="inner" /></Callout>',
  ])("leaves ambiguous or dynamic Callout source visible (%s)", (source) => {
    expect(parseMdxJsxElements(source)).toEqual([]);
    expect(readMdxCalloutProperties(source, { from: 0, to: source.length })).toEqual([]);
  });

  it("allows quoted braces, escaped braces in prose, and braces inside inline code", () => {
    const source = '<Callout title="{literal}">\\{literal} &#123;literal} `{code}`</Callout>';
    expect(readMdxCalloutProperties(source, { from: 0, to: source.length })[0]?.value).toBe(
      "{literal}",
    );
  });

  it("keeps a rejected HTML-shaped Callout block in source view only in MDX mode", () => {
    const source = '<Callout title="first" title="last">\n\nBody\n\n</Callout>';
    const tree = parser.parse(source);
    const mdx = buildMarkdownRangeIndex(source, tree, { mdxMode: true });
    expect(mdx.byKind("mdx-jsx")).toEqual([]);
    expect(mdx.records[0]?.renderPolicy).toBe("deferred-raw");
    const markdown = buildMarkdownRangeIndex(source, tree);
    expect(markdown.records[0]?.renderPolicy).toBe("html-widget");
  });
});
