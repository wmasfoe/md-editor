import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { parser } from "@lezer/markdown";
import { beforeAll, describe, expect, it } from "vitest";
import {
  encodeMdxCalloutProperty,
  readMdxCalloutProperties,
  validateMdxCalloutPropertyEdit,
} from "../../src/markdown/mdx-callout-properties.ts";
import { parseMdxJsxElements } from "../../src/markdown/mdx-parse.ts";
import {
  buildMarkdownRangeIndex,
  markdownRangeIndexField,
  mdxModeFacet,
} from "../../src/markdown/range-index.ts";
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
    const state = EditorState.create({
      doc: source,
      extensions: EditorState.lineSeparator.of("\r\n"),
    });
    // CodeMirror uses one position per line break; the source parser takes the editor's LF form.
    const editorSource = state.doc.toString();
    const editorCallout = parseMdxJsxElements(editorSource)[0]!;
    const draft = { type: "success", title };
    const changes = readMdxCalloutProperties(editorSource, editorCallout).map((literal) => {
      const replacement = encodeMdxCalloutProperty(literal, draft[literal.name]);
      if (typeof replacement === "string") throw new Error(replacement);
      return { from: literal.from, to: literal.to, ...replacement };
    });
    const transaction = state.update({ changes });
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
    const [title, type] = readMdxCalloutProperties(source, callout);
    expect(encodeMdxCalloutProperty(title!, "")).toBe("unchanged");
    expect(encodeMdxCalloutProperty(type!, "info")).toBe("unchanged");
    const replacement = encodeMdxCalloutProperty(title!, `"new" and 'old' \\end`);
    expect(replacement).toEqual({ insert: `&quot;new&quot; and 'old' \\end` });
    if (typeof replacement === "string") throw new Error(replacement);
    expect(
      EditorState.create({ doc: source })
        .update({ changes: { from: title!.from, to: title!.to, ...replacement } })
        .newDoc.toString(),
    ).toBe(`Text <Callout title="&quot;new&quot; and 'old' \\end" type='&#105;nfo'/> after`);
    expect(readMdxCalloutProperties(source, { from: callout.from, to: callout.to - 1 })).toEqual(
      [],
    );
  });

  it.each(["\0", "\uD800", "\uDC00"])("rejects an unrepresentable draft (%j)", (title) => {
    const source = '<Callout type="info" title="old" />';
    const [, literal] = readMdxCalloutProperties(source, { from: 0, to: source.length });
    expect(encodeMdxCalloutProperty(literal!, title)).toBe("invalid");
  });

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

  it("never offers a literal edit for a fake Callout inside a JavaScript string", () => {
    const fake = "<Callout title='old' />";
    const source = `{fn("${fake}")}\n\n<Callout title='real' />`;
    const from = source.indexOf(fake);
    expect(
      parseMdxJsxElements(source).map((element) => source.slice(element.from, element.to)),
    ).toEqual(["<Callout title='real' />"]);
    expect(readMdxCalloutProperties(source, { from, to: from + fake.length })).toEqual([]);
    const [literal] = readMdxCalloutProperties(fake, { from: 0, to: fake.length });
    expect(
      validateMdxCalloutPropertyEdit(
        source,
        { from, to: from + fake.length },
        { ...literal!, from: from + literal!.from, to: from + literal!.to },
        'malformed if written "here"',
      ),
    ).toBe("invalid");
  });

  it.each([
    "<div>\n<Callout {...props}>\nbody\n</Callout>\n</div>",
    "<Callout {...props}>\n\nbody\n\n</Callout>",
    "</Callout>",
  ])("protects HTML blocks intersecting a source-only Callout (%s)", (raw) => {
    const html = "<div>ordinary HTML</div>";
    const source = `${html}\n\n${raw}`;
    const result = buildMarkdownRangeIndex(source, parser.parse(source), { mdxMode: true });
    expect(result.byKind("mdx-jsx")).toEqual([]);
    expect(
      result.byKind("html").map(({ fullRange }) => source.slice(fullRange.from, fullRange.to)),
    ).toEqual([html]);
    const closingStart = source.indexOf("</Callout>");
    expect(
      result.at(closingStart).some(({ renderPolicy }) => renderPolicy === "deferred-raw"),
    ).toBe(true);
  });

  it("keeps a rejected HTML-shaped Callout block in source view only in MDX mode", () => {
    const source = '<Callout title="first" title="last">\n\nBody\n\n</Callout>';
    const tree = parser.parse(source);
    const mdx = buildMarkdownRangeIndex(source, tree, { mdxMode: true });
    expect(mdx.byKind("mdx-jsx")).toEqual([]);
    expect(mdx.records[0]?.renderPolicy).toBe("deferred-raw");
    const plain = buildMarkdownRangeIndex(source, tree);
    expect(plain.records[0]?.renderPolicy).toBe("html-widget");
  });

  it("keeps ordinary HTML with a Callout-looking attribute in the HTML projection", () => {
    const source = `<div data-example="<Callout title='decoy' />">ordinary HTML</div>`;
    const mdx = buildMarkdownRangeIndex(source, parser.parse(source), { mdxMode: true });
    expect(mdx.byKind("mdx-jsx")).toEqual([]);
    expect(mdx.byKind("html")[0]?.renderPolicy).toBe("html-widget");
  });

  it("does not treat a brace in frontmatter as a body expression opener", () => {
    const staticCallout = "<Callout title='real' />";
    const source = `---\ntitle: "{"\n---\n\n${staticCallout}`;
    expect(
      parseMdxJsxElements(source).map((element) => source.slice(element.from, element.to)),
    ).toEqual([staticCallout]);
  });

  it("keeps a Callout-looking token in an ambiguous JavaScript expression in source", () => {
    const fake = "<Callout title='old' />";
    const source = `{/}/.test("${fake}")}`;
    expect(parseMdxJsxElements(source)).toEqual([]);
  });

  it("updates Callout source fallback across edits that add and remove an enclosing expression", () => {
    const source = "<Callout title='old' />";
    const state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    const guarded = state.update({
      changes: [
        { from: 0, insert: '{fn("' },
        { from: source.length, insert: '")}' },
      ],
    }).state;
    expect(guarded.field(markdownRangeIndexField).byKind("mdx-jsx")).toEqual([]);
    const restored = guarded.update({
      changes: [
        { from: 0, to: 5 },
        { from: 5 + source.length, to: guarded.doc.length },
      ],
    }).state;
    expect(restored.doc.toString()).toBe(source);
    expect(restored.field(markdownRangeIndexField).byKind("mdx-jsx")).toHaveLength(1);
  });
});
