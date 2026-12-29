import { EditorState } from "@codemirror/state";
import { history, isolateHistory, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { parser } from "@lezer/markdown";
import { beforeAll, describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import {
  encodeMdxCalloutProperty,
  readMdxCalloutProperties,
  validateMdxCalloutPropertyEdit,
} from "../../src/markdown/mdx-callout-properties.ts";
import { parseMdxJsxElements } from "../../src/markdown/mdx-parse.ts";
import {
  buildMarkdownRangeIndex,
  markdownRangeIndexField,
  mdxAutoModeFacet,
  mdxModeFacet,
  type MarkdownRangeIndex,
} from "../../src/markdown/range-index.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";

beforeAll(async () => {
  await preloadOptionalModules();
});

function projectedCallouts(state: EditorState): string[] {
  return state
    .field(markdownRangeIndexField)
    .byKind("mdx-jsx")
    .map(({ fullRange }) => state.sliceDoc(fullRange.from, fullRange.to));
}

function projection(index: MarkdownRangeIndex) {
  return index.byKind("mdx-jsx").map(({ fullRange, renderPolicy, mdxBlock }) => ({
    fullRange,
    renderPolicy,
    mdxBlock,
  }));
}

function checkFreshProjection(state: EditorState): void {
  const text = state.doc.toString();
  const fresh = buildMarkdownRangeIndex(text, parser.parse(text), { mdxMode: true });
  const incremental = state.field(markdownRangeIndexField);
  expect(projection(incremental)).toEqual(projection(fresh));
  expect(incremental.mdxSourceOnlyCallouts).toEqual(fresh.mdxSourceOnlyCallouts);
  expect(incremental.mdxCodeRanges).toEqual(fresh.mdxCodeRanges);
}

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

  const expressionDecoy = "<Callout title='old' />";
  const realCallout = "<Callout title='real' />";
  it.each([
    ["division", `{a / b && "${expressionDecoy}"}`],
    ["a comparison", `{a < b && "${expressionDecoy}"}`],
    ["nested brackets", `{f([({ text: "${expressionDecoy}", end: "}" })])}`],
    ["a block comment", `{f(/* } ${expressionDecoy} */ 1)}`],
    ["an escaped quote", `{f("escaped \\" } ${expressionDecoy}")}`],
    ["a regular expression", `{/[}\\/]/.test("${expressionDecoy}")}`],
    [
      "nested template interpolation",
      '{`outer ${f(`inner ${{ text: "}" }.text} ' + expressionDecoy + "`)}`}",
    ],
    ["a JSX expression", `{items.map(() => <>{value}${expressionDecoy}</>)}`],
    [
      "a multiline expression in a Markdown blockquote",
      `> > {f(\n> >   1 / 2, "${expressionDecoy}"\n> > )}`,
    ],
    ["a Markdown quote in a list item", `- item\n    > {f(\n    > "${expressionDecoy}")}`],
    [
      "a Markdown quote in a numbered list item",
      `1.  item\n    > {f(\n    > "${expressionDecoy}")}`,
    ],
    ["a tab-indented Markdown quote in a list item", `- item\n\t> {f(\n\t> "${expressionDecoy}")}`],
    ["a greater-than operator after a quote prefix", `> {1\n> > ("${expressionDecoy}", 0)}`],
    ["a JSX apostrophe", `{<span>It's</span> && fn("' }") && fn("${expressionDecoy}")}`],
    ...["\r", "\u2028", "\u2029"].map((lineEnd) => [
      `a line comment ending in U+${lineEnd.charCodeAt(0).toString(16).toUpperCase()}`,
      `{// comment${lineEnd}\`\n}\n${expressionDecoy}\n\`}`,
    ]),
  ])(
    "rejects a decoy inside an expression with %s and keeps the next Callout",
    (_description, expression) => {
      const source = `${expression}\n\n${realCallout}`;
      const from = source.indexOf(expressionDecoy);
      const range = { from, to: from + expressionDecoy.length };
      const [literal] = readMdxCalloutProperties(expressionDecoy, {
        from: 0,
        to: expressionDecoy.length,
      });
      expect(readMdxCalloutProperties(source, range)).toEqual([]);
      expect(
        parseMdxJsxElements(source).map((element) => source.slice(element.from, element.to)),
      ).toEqual([realCallout]);
      expect(
        validateMdxCalloutPropertyEdit(
          source,
          range,
          { ...literal!, from: from + literal!.from, to: from + literal!.to },
          'cannot insert "here"',
        ),
      ).toBe("invalid");
    },
  );

  it("recovers the following Callout when a complete expression contains an unmatched tag", () => {
    const expression = "{`before\n\n<Callout title='unclosed'>\n\nafter`}";
    const source = `${expression}\n\n${realCallout}`;
    const result = buildMarkdownRangeIndex(source, parser.parse(source), { mdxMode: true });
    expect(
      result.byKind("mdx-jsx").map(({ fullRange }) => source.slice(fullRange.from, fullRange.to)),
    ).toEqual([realCallout]);
    expect(result.at(source.indexOf("<Callout")).map(({ renderPolicy }) => renderPolicy)).toContain(
      "deferred-raw",
    );
  });

  it("restores distant HTML after the last Callout is removed in automatic MDX mode", () => {
    const html = "<div>ordinary HTML</div>";
    const before = `{\n\n${html}\n\n# Heading\n\nSeparate paragraph\n\n`;
    const state = EditorState.create({
      doc: before + expressionDecoy,
      extensions: [markdown(), mdxAutoModeFacet.of(true), markdownRangeIndexField],
    });
    const initial = state.field(markdownRangeIndexField);
    expect(initial.mdxModeActive).toBe(true);
    expect(
      initial.at(before.indexOf(html)).some(({ renderPolicy }) => renderPolicy === "deferred-raw"),
    ).toBe(true);
    const newState = state.update({ changes: { from: before.length, to: state.doc.length } }).state;
    const updated = newState.field(markdownRangeIndexField);
    expect(updated.mdxModeActive).toBe(false);
    expect(
      updated
        .byKind("html")
        .map(({ fullRange }) => newState.sliceDoc(fullRange.from, fullRange.to)),
    ).toEqual([html]);
  });

  const moduleDecoy = "<Callout title='decoy' />";
  it.each([
    ["single-line export with a blank line", `export const sample = "${moduleDecoy}"\n\n`],
    ["single-line export without a blank line", `export const sample = "${moduleDecoy}"\n`],
    ["export with a same-line semicolon boundary", `export const sample = "${moduleDecoy}"; `],
    ["multiline export", `export const sample = (\n  "${moduleDecoy}"\n)\n`],
    ["multiline export template", `export const sample = \`before\n\n${moduleDecoy}\n\nend\`\n`],
    ["single-line import", `import sample from "${moduleDecoy}"\n\n`],
    ["multiline import", `import sample from\n  "${moduleDecoy}"\n`],
    ["named imports with a multiline from clause", `import{a}\n\nfrom\n  "${moduleDecoy}"\n\n`],
    ["import with a continued string", `import sample from "before\\\n${moduleDecoy}"\n`],
    ["compact named export", `export{a}from"${moduleDecoy}"\n\n`],
    ["compact wildcard export", `export*from"${moduleDecoy}"\n\n`],
    ["compact named import", `import{a}from"${moduleDecoy}"\n\n`],
    ["compact namespace import", `import*as a from"${moduleDecoy}"\n\n`],
    ["compact side-effect import", `import"${moduleDecoy}"\n\n`],
    ["compact import continued after a blank line", `import{a}from\n\n"${moduleDecoy}"\n\n`],
    ["compact export continued after a blank line", `export*\n\nfrom"${moduleDecoy}"\n\n`],
  ])("rejects a decoy in a %s and keeps the following Callout", (_description, moduleSource) => {
    const source = moduleSource + realCallout;
    const decoyFrom = source.indexOf(moduleDecoy);
    const elements = parseMdxJsxElements(source);
    expect(elements.map(({ from, to }) => source.slice(from, to))).toEqual([realCallout]);
    const range = { from: decoyFrom, to: decoyFrom + moduleDecoy.length };
    const decoyLiteral = readMdxCalloutProperties(moduleDecoy, {
      from: 0,
      to: moduleDecoy.length,
    })[0]!;
    expect(readMdxCalloutProperties(source, range)).toEqual([]);
    expect(
      validateMdxCalloutPropertyEdit(
        source,
        range,
        {
          ...decoyLiteral,
          from: decoyLiteral.from + decoyFrom,
          to: decoyLiteral.to + decoyFrom,
        },
        "forged edit",
      ),
    ).toBe("invalid");
    expect(
      readMdxCalloutProperties(source, { from: moduleSource.length, to: source.length })[0]?.value,
    ).toBe("real");
  });

  it.each([
    ["import{a}from", `"${moduleDecoy}"`],
    ["export*", `from"${moduleDecoy}"`],
    ["import{a}", `from"${moduleDecoy}"`],
    ["import{a},", `from"${moduleDecoy}"`],
  ])("keeps verified JSX after %s across typing and undo", (prefix, continuation) => {
    const original = `${prefix}\n\n${realCallout}`;
    let state = EditorState.create({
      doc: original,
      extensions: [markdown(), mdxModeFacet.of(true), history(), markdownRangeIndexField],
    });
    expect(projectedCallouts(state)).toEqual([realCallout]);
    checkFreshProjection(state);
    let position = prefix.length;
    const annotation = isolateHistory.of("full");
    const trailingComma = prefix.endsWith(",");
    if (trailingComma) {
      state = state.update({
        changes: { from: --position, to: prefix.length },
        annotations: annotation,
      }).state;
      checkFreshProjection(state);
    }
    for (const character of continuation) {
      state = state.update({
        changes: { from: position++, insert: character },
        annotations: annotation,
      }).state;
      checkFreshProjection(state);
      expect(projectedCallouts(state)).not.toContain(moduleDecoy);
    }
    expect(projectedCallouts(state)).toEqual([realCallout]);
    for (let index = 0; index < continuation.length + Number(trailingComma); index += 1) {
      expect(
        undo({
          state,
          dispatch: (transaction) => {
            state = transaction.state;
          },
        }),
      ).toBe(true);
      checkFreshProjection(state);
      expect(projectedCallouts(state)).not.toContain(moduleDecoy);
    }
    expect(state.doc.toString()).toBe(original);
    expect(projectedCallouts(state)).toEqual([realCallout]);
  });

  it.each([
    "import{a}from /*",
    "import{a} /*",
    "import{a}, /*",
    "import{a}\n\n/*",
    "import{a},\n\n/*",
    "export* from `",
    "export default (",
    "export default /unfinished",
    'import{a}from"',
    'import{a}from"escaped\\"',
  ])("protects both Callouts while module syntax remains unclosed (%s)", (prefix) => {
    const source = `${prefix}\n\n${moduleDecoy}\n\n${realCallout}`;
    expect(parseMdxJsxElements(source)).toEqual([]);
    const from = source.indexOf(moduleDecoy);
    expect(readMdxCalloutProperties(source, { from, to: from + moduleDecoy.length })).toEqual([]);
  });

  it.each(["explicit", "automatic"])(
    "matches a fresh %s MDX index through frontmatter fence edits",
    (mode) => {
      const before = `---\ntitle: "{"\n---\n\n# Heading\n\n`;
      const source = before + realCallout;
      const options = mode === "explicit" ? { mdxMode: true } : { mdxAutoMode: true };
      let state = EditorState.create({
        doc: source,
        extensions: [
          markdown(),
          options.mdxMode ? mdxModeFacet.of(true) : mdxAutoModeFacet.of(true),
          markdownRangeIndexField,
        ],
      });
      function check(projected: string[]) {
        const text = state.doc.toString();
        const fresh = buildMarkdownRangeIndex(text, parser.parse(text), options);
        const incremental = state.field(markdownRangeIndexField);
        expect(projectedCallouts(state)).toEqual(projected);
        expect(incremental.byKind("mdx-jsx")).toEqual(fresh.byKind("mdx-jsx"));
        expect(incremental.mdxSourceOnlyCallouts).toEqual(fresh.mdxSourceOnlyCallouts);
      }
      expect(state.field(markdownRangeIndexField).mdxSourceOnlyCallouts).toEqual([]);
      check([realCallout]);
      state = state.update({ changes: { from: 0, insert: "x" } }).state;
      check([]);
      state = state.update({ changes: { from: 0, to: 1 } }).state;
      check([realCallout]);

      // Move the closing fence past another brace in prose, without changing
      // the distant component or any JavaScript punctuation.
      const closingFence = source.indexOf("---", 4);
      state = state.update({
        changes: { from: before.length, insert: 'note: "{"\n---\n\n' },
      }).state;
      check([]);
      state = state.update({ changes: { from: closingFence, insert: "x" } }).state;
      check([realCallout]);
      state = state.update({ changes: { from: closingFence, to: closingFence + 1 } }).state;
      check([]);
    },
  );

  it("recognizes a paired Callout tight to a multiline module declaration", () => {
    const paired = "<Callout>\n\nbody\n\n</Callout>";
    const source = `export const sample = \`before\n\n${moduleDecoy}\n\nend\`\n${paired}`;
    expect(parseMdxJsxElements(source).map(({ from, to }) => source.slice(from, to))).toEqual([
      paired,
    ]);
  });

  it.each(["---", "==="])("rejects a module template decoy after a Setext %s underline", (line) => {
    const declaration = `export const doc = \`\n${line}\n${moduleDecoy}\n${line}\n\`\n\n`;
    const source = declaration + realCallout;
    const decoyFrom = source.indexOf(moduleDecoy);
    const range = { from: decoyFrom, to: decoyFrom + moduleDecoy.length };
    const [literal] = readMdxCalloutProperties(moduleDecoy, { from: 0, to: moduleDecoy.length });
    expect(parseMdxJsxElements(source).map(({ from, to }) => source.slice(from, to))).toEqual([
      realCallout,
    ]);
    expect(readMdxCalloutProperties(source, range)).toEqual([]);
    expect(
      validateMdxCalloutPropertyEdit(
        source,
        range,
        { ...literal!, from: decoyFrom + literal!.from, to: decoyFrom + literal!.to },
        'cannot insert "here"',
      ),
    ).toBe("invalid");
  });

  it("keeps the next Callout editable when a complete module string contains an unmatched tag", () => {
    const decoy = "<Callout title='unclosed'>";
    const module = `export const sample = \`before\n\n${decoy}\n\nend\`\n`;
    const source = module + realCallout;
    expect(
      readMdxCalloutProperties(source, { from: module.length, to: source.length })[0]?.value,
    ).toBe("real");
    const projected = buildMarkdownRangeIndex(source, parser.parse(source), { mdxMode: true });
    expect(projected.byKind("mdx-jsx")).toHaveLength(1);
    expect(projected.at(source.indexOf(decoy)).map(({ renderPolicy }) => renderPolicy)).toContain(
      "deferred-raw",
    );
  });

  it("updates distant Callout source fallback when a module declaration is added and removed", () => {
    const source = `fxport const sample = \`before\n\n${moduleDecoy}\n\nend\`\n\n${realCallout}`;
    const state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    expect(projectedCallouts(state)).toEqual([moduleDecoy, realCallout]);
    const guarded = state.update({ changes: { from: 0, to: 1, insert: "e" } }).state;
    expect(projectedCallouts(guarded)).toEqual([realCallout]);
    const restored = guarded.update({ changes: { from: 0, to: 1, insert: "f" } }).state;
    expect(projectedCallouts(restored)).toEqual([moduleDecoy, realCallout]);
  });

  it("updates a distant Callout when a module continuation loses and regains its closing parenthesis", () => {
    const source = `export const sample = (\n  1\n)\n\n# Heading\n\nSeparate paragraph\n\n${realCallout}`;
    const state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    expect(projectedCallouts(state)).toEqual([realCallout]);
    const closing = source.indexOf(")");
    const guarded = state.update({ changes: { from: closing, to: closing + 1 } }).state;
    expect(parseMdxJsxElements(guarded.doc.toString())).toEqual([]);
    expect(projectedCallouts(guarded)).toEqual([]);
    const restored = guarded.update({ changes: { from: closing, insert: ")" } }).state;
    expect(projectedCallouts(restored)).toEqual([realCallout]);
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

  it("refreshes a distant Callout when an expression loses and regains a valid boundary", () => {
    const before = "{[\n\nvalue\n\n]}\n\n# Heading\n\nSeparate paragraph\n\n";
    const source = before + realCallout;
    const state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    expect(projectedCallouts(state)).toEqual([realCallout]);
    const from = before.indexOf("value");
    const invalid = state.update({ changes: { from, to: from + 5, insert: "return" } }).state;
    expect(parseMdxJsxElements(invalid.doc.toString())).toEqual([]);
    expect(projectedCallouts(invalid)).toEqual([]);
    const restored = invalid.update({ changes: { from, to: from + 6, insert: "value" } }).state;
    expect(projectedCallouts(restored)).toEqual([realCallout]);
  });

  it("rechecks an expression when its last token-separating space is removed", () => {
    const source = `{a b}\n\n${realCallout}`;
    const state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    expect(projectedCallouts(state)).toEqual([]);
    const joined = state.update({ changes: { from: 2, to: 3 } }).state;
    expect(projectedCallouts(joined)).toEqual([realCallout]);
    const split = joined.update({ changes: { from: 2, insert: " " } }).state;
    expect(projectedCallouts(split)).toEqual([]);
  });

  it("extends an unclosed expression's source protection when appending at EOF", () => {
    const source = `{[return\n\n${realCallout}`;
    let state = EditorState.create({
      doc: source,
      extensions: [markdown(), mdxModeFacet.of(true), markdownRangeIndexField],
    });
    expect(state.field(markdownRangeIndexField).mdxCodeRanges).toEqual([
      { from: 0, to: source.length },
    ]);
    for (const insert of "word") {
      state = state.update({ changes: { from: state.doc.length, insert } }).state;
      expect(projectedCallouts(state)).toEqual([]);
      checkFreshProjection(state);
    }
  });

  it.each([
    { location: "string contents", anchor: '"aa', insert: "q", valid: true },
    { location: "a JS identifier", anchor: "{fm", insert: "q", valid: true },
    { location: "a token separator", anchor: "[0, ", insert: " ", valid: true },
    { location: "an array's numeric literal", anchor: "[0", insert: "q", valid: false },
  ])(
    "checks incremental projection against a fresh parse while typing and undoing in $location",
    ({ anchor, insert, valid }) => {
      const diagnostics = new WysiwygDiagnostics();
      const array = Array.from({ length: 80 }, (_, index) => index).join(", ");
      const source =
        "A paragraph with text for the editor.\n\n".repeat(375) +
        `{fmt([${array}], "aaaa")}\n\n${realCallout}`;
      let state = EditorState.create({
        doc: source,
        extensions: [
          markdown(),
          mdxModeFacet.of(true),
          history(),
          provideWysiwygDiagnostics(diagnostics),
          markdownRangeIndexField,
        ],
      });
      expect(projectedCallouts(state)).toEqual([realCallout]);
      const countExtractions = () => diagnostics.snapshot().mdxExtractionCount;
      const hasCompleteCoverage = () => state.field(markdownRangeIndexField).coverage.complete;
      let localEdits = 0;
      const checkExtractions = (before: number, complete: boolean) => {
        const extractions = countExtractions() - before;
        // CodeMirror may hit its Markdown parse budget under load. Recovering
        // partial coverage is an independent reason to rebuild MDX projection.
        const expected = valid ? (complete ? [0] : [0, 1]) : [1];
        expect(expected).toContain(extractions);
        if (extractions === 0) localEdits += 1;
      };
      const offset = source.indexOf(anchor) + anchor.length;
      for (let index = 0; index < 30; index += 1) {
        const before = countExtractions();
        const complete = hasCompleteCoverage();
        state = state.update({
          changes: { from: offset + index, insert },
          annotations: isolateHistory.of("full"),
        }).state;
        checkExtractions(before, complete);
        expect(projectedCallouts(state)).toEqual(valid ? [realCallout] : []);
        checkFreshProjection(state);
      }
      for (let index = 0; index < 30; index += 1) {
        const before = countExtractions();
        const complete = hasCompleteCoverage();
        expect(
          undo({
            state,
            dispatch: (tr) => {
              state = tr.state;
            },
          }),
        ).toBe(true);
        checkExtractions(before, complete);
        expect(projectedCallouts(state)).toEqual(valid || index === 29 ? [realCallout] : []);
        checkFreshProjection(state);
      }
      expect(localEdits > 0).toBe(valid);
      expect(state.doc.toString()).toBe(source);
    },
    15_000,
  );
});
