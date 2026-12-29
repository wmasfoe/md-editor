import {
  findFrontmatterSourceRange,
  type FrontmatterSourceRange,
} from "@md-editor/markdown-fidelity";
import { describe, expect, it } from "vitest";
import {
  readFrontmatterProperties,
  validateFrontmatterPropertyEdit,
} from "../../src/markdown/frontmatter-properties.ts";

function enclosed(content: string): FrontmatterSourceRange {
  return findFrontmatterSourceRange("---\n" + content + "\n---\nBody")!;
}

describe("frontmatter properties", () => {
  it("projects existing top-level scalars and leaves complex neighboring values in source", () => {
    const frontmatter = enclosed(
      [
        "# Introduction",
        "title: 'It''s a draft' # keep this",
        'author: "Ink \\u54c1"',
        "published: FALSE",
        "count: 90071992547409931234",
        "rating: 2.0",
        "note: ~",
        "empty:",
        "list: [one, two]",
        "nested:",
        "  title: Hidden",
        "summary: >-",
        "  multiple words",
        "multi: first",
        "  second",
        "anchored: &ref reference",
        "alias: *ref",
        "label: !!str typed",
        "date: 2024-01-07",
        'escaped: "first\\nsecond"',
      ].join("\n"),
    );

    const properties = readFrontmatterProperties(frontmatter);
    expect(properties.map(({ key, kind, value }) => [key, kind, value])).toEqual([
      ["title", "string", "It's a draft"],
      ["author", "string", "Ink 品"],
      ["published", "boolean", "FALSE"],
      ["count", "number", "90071992547409931234"],
      ["rating", "number", "2.0"],
      ["note", "null", "~"],
    ]);
    for (const { from, to, source } of properties) {
      expect(frontmatter.raw.slice(from, to)).toBe(source);
    }
  });

  it("splices only scalar bytes, including when ranges refer to CRLF source", () => {
    const markdown = "---\r\ntitle :  'draft'  # original\r\nnext: 0xA\r\n---\r\n\r\nBody";
    const closing = markdown.indexOf("---", 5);
    const frontmatter: FrontmatterSourceRange = {
      ...enclosed("title: draft"),
      fullRange: { from: 0, to: closing + 3 },
      contentRange: { from: 5, to: closing },
      closingFenceRange: { from: closing, to: closing + 3 },
      raw: markdown.slice(0, closing + 3),
      content: markdown.slice(5, closing),
    };
    const [property] = readFrontmatterProperties(frontmatter);
    const result = validateFrontmatterPropertyEdit(frontmatter, property, "L'encre # 紙");
    expect(result).toEqual({
      status: "change",
      change: { from: property.from, to: property.to, insert: "'L''encre # 紙'" },
    });
    if (result.status !== "change") throw new Error("Expected a scalar edit");
    const { from, to, insert } = result.change;
    expect(markdown.slice(0, from) + insert + markdown.slice(to)).toBe(
      "---\r\ntitle :  'L''encre # 紙'  # original\r\nnext: 0xA\r\n---\r\n\r\nBody",
    );
  });

  it.each([
    ['title: "draft"', 'Quote: " and \\ 🌸', '"Quote: \\" and \\\\ 🌸"'],
    ["title: 'draft'", "", "''"],
    ['title: "draft"', "", '""'],
    ["title: draft", "new-title", "new-title"],
    ["title: draft\t# keep", "new-title", "new-title"],
    ["published: TRUE", "False", "False"],
    ["count: 0xA", "90071992547409931235", "90071992547409931235"],
    ["rating: 2.0", "10.0", "10.0"],
    ["rating: 2.0", "1.e+3", "1.e+3"],
    ["rating: 2.0", ".5e+3", ".5e+3"],
    ["note: null", "~", "~"],
  ])("preserves scalar types and quoting for %s", (source, input, insert) => {
    const frontmatter = enclosed(source);
    const [property] = readFrontmatterProperties(frontmatter);
    expect(validateFrontmatterPropertyEdit(frontmatter, property, input)).toEqual({
      status: "change",
      change: { from: property.from, to: property.to, insert },
    });
  });

  it("retains decoded strings' exact escapes for unchanged input", () => {
    const frontmatter = enclosed('title: "a\\u0062"  # keep');
    const [property] = readFrontmatterProperties(frontmatter);
    expect(property.value).toBe("ab");
    expect(validateFrontmatterPropertyEdit(frontmatter, property, "ab")).toEqual({
      status: "unchanged",
    });
  });

  it("preserves source and exposes scalars with compatible schema resolution", () => {
    const lines = [
      '"quoted\\u0020key": "ink\\x21 \\U0001F63A" # note',
      "literal: 'It''s \"paper\"'",
      "bool: False",
      "ambiguous: YES",
      "decimal: -42",
      "ambiguousExponent: 2e3",
      "float: 2.0e+3",
      "hex: 0xF",
      "zero: 03",
      "nil: NULL",
      "implicit:",
      "date: 2024-07-01",
      "anchor: &keep 'old'",
      "alias: *keep",
      "wrapped: first",
      "  second",
      "folded: >-",
      "  detail",
      "flow: [one, {two: 2}]",
    ];
    const frontmatter = enclosed(lines.join("\n"));
    const properties = readFrontmatterProperties(frontmatter);
    expect(properties.map(({ key, kind, value }) => [key, kind, value])).toEqual([
      ["quoted key", "string", "ink! 😺"],
      ["literal", "string", 'It\'s "paper"'],
      ["bool", "boolean", "False"],
      ["decimal", "number", "-42"],
      ["float", "number", "2.0e+3"],
      ["hex", "number", "0xF"],
      ["zero", "number", "03"],
      ["nil", "null", "NULL"],
    ]);
    const [quoted] = properties;
    const result = validateFrontmatterPropertyEdit(frontmatter, quoted, 'new "ink" # 紙');
    if (result.status !== "change") throw new Error("Expected a scalar edit");
    const { from, to, insert } = result.change;
    const source = frontmatter.raw + "\nBody";
    expect(source.slice(0, from) + insert + source.slice(to)).toBe(
      source.replace('"ink\\x21 \\U0001F63A"', '"new \\"ink\\" # 紙"'),
    );
  });

  // yaml@2.9.1 resolves each as a number. PyYAML 6.0.3's safe_load keeps it a string.
  it.each(["1e3", "2e3", "1.5e3", "1e+3", "1.e3", "+.5", "-.5"])(
    "keeps schema-ambiguous float %s in source and rejects it as a replacement",
    (input) => {
      expect(readFrontmatterProperties(enclosed(`rating: ${input}\nlabel: draft`))).toMatchObject([
        { key: "label", value: "draft" },
      ]);
      const frontmatter = enclosed("rating: 2.0");
      const [property] = readFrontmatterProperties(frontmatter);
      expect(validateFrontmatterPropertyEdit(frontmatter, property, input)).toEqual({
        status: "invalid",
      });
    },
  );

  it.each([
    ["title: draft", ""],
    ["title: draft", "trailing "],
    ["title: draft", " leading"],
    ["title: draft", "text # comment"],
    ["title: draft", "[one, two]"],
    ["title: draft", "depth: nested"],
    ["title: draft", "&alias text"],
    ["title: draft", "!tag text"],
    ["title: draft", '"quoted"'],
    ["title: draft", "true"],
    ["title: draft", "2024-01-07"],
    ["title: draft", "12"],
    ["title: draft", "on"],
    ["title: draft", "one\nother: injected"],
    ['title: "draft"', "one\r\ntwo"],
    ['title: "draft"', "one\u0000two"],
    ['title: "draft"', "one\u2028two"],
    ['title: "draft"', "one\ud800two"],
    ["published: true", "null"],
    ["count: 3", "4.0"],
    ["count: 8", "012"],
    ["count: -8", "-012"],
    ["count: 8", "+0012"],
    ["count: 89", "089"],
    ["rating: 3.0", "4"],
    ["rating: 3.0", "1e9999"],
    ["rating: 3.0", ".inf"],
    ["note: null", "false"],
  ])("rejects unsafe input for %s", (source, input) => {
    const frontmatter = enclosed(source);
    const [property] = readFrontmatterProperties(frontmatter);
    expect(validateFrontmatterPropertyEdit(frontmatter, property, input)).toEqual({
      status: "invalid",
    });
  });

  it.each([
    'title: one\n"title": duplicate',
    'title: one\n"ti\\u0074le": duplicate',
    "title: draft\nitems: [unterminated",
    "{title: draft}",
    "- title: draft",
    "? [title, other]\n: complex\ntitle: draft",
    "reference: &name title\n*name : duplicate\ntitle: draft",
    "title: draft\n<<: {title: merged}",
    "title: draft\nother: *missing",
    "title: draft\nother: *later\nlast: &later value",
    "title: draft\nmeta: { a: one, a: two }",
    "title: draft\nmeta:\n  a: one\n  a: two",
    "title: draft\nitems:\n- a\n\t- b",
    "title: draft\nitems:\n  - a\n  \t- b",
    "title: draft\nitems:\n- &anchor a\n \t- b",
    "title: draft\nneighbor:\nnot-indented",
    "title: draft\nother: a\u0000b",
    "title: draft\n# a\u0000b",
    "title: draft\n# a\u0080b",
    'title: draft\nmeta: "first\nnext"',
    "title: draft\nmeta: 'first\nnext'",
    'title: draft\nmeta: "first\\\nnext"',
    "title: draft\nmeta: [first,\nsecond]",
    "title: draft\nmeta: {first: value,\n\tsecond: value}",
    'title: draft\nmeta: {first: "first\n# text in a quote\n second"}',
    'title: draft\nmeta:\n  - "first\n  second"',
    "title: draft\n" + "x".repeat(1025) + ": value",
    "title: draft\n" + "x".repeat(1024) + " : value",
    "title: draft\nmeta: { " + "x".repeat(1025) + ": value }",
    "title: draft\nmeta: { .nan: first, .NaN: second }",
    "title: draft\nmeta: { .nan: first, .nan: second }",
    'title: &self draft\nother: draft\n"other": duplicate',
    "? title\n: draft",
    "title:\n  draft",
  ])("leaves ambiguous or unsupported YAML in source", (source) => {
    expect(readFrontmatterProperties(enclosed(source))).toEqual([]);
  });

  it("keeps differently typed nested keys distinct without exposing them as properties", () => {
    const frontmatter = enclosed('title: draft\nmeta: { true: yes, "true": no, 7: a, "7": b }');
    expect(readFrontmatterProperties(frontmatter).map(({ key }) => key)).toEqual(["title"]);
  });

  it("projects an implicit key at the 1024-character boundary", () => {
    const key = "x".repeat(1024);
    expect(readFrontmatterProperties(enclosed(key + ": value"))).toMatchObject([
      { key, value: "value" },
    ]);
  });

  it("keeps long explicit keys in source and still allows edits to simple neighbors", () => {
    const frontmatter = enclosed("title: draft\n? " + "x".repeat(1025) + "\n: value");
    expect(readFrontmatterProperties(frontmatter).map(({ key }) => key)).toEqual(["title"]);
  });

  it("preserves editable neighbors beside valid quoted and flow continuation", () => {
    const frontmatter = enclosed(
      [
        "title: draft",
        'quoted: "first\\',
        "",
        ' next"',
        "list: [one,",
        "# a flow comment can align with its containing key",
        " next,",
        "]",
        'mapping: { nan: text, .NaN: one, ".nan": two,',
        ' next: "first',
        '  second"}',
        "items:",
        '  - "first',
        '   second"',
        "  - first",
        "    second",
        "    - plain continuation",
        "\t# a comment may contain tab indentation",
        'escape: "a\\0b"',
        "# permitted text \t\u0085🌸",
      ].join("\n"),
    );
    const [property, ...others] = readFrontmatterProperties(frontmatter);
    expect(property).toMatchObject({ key: "title", value: "draft" });
    expect(others).toEqual([]);
    expect(validateFrontmatterPropertyEdit(frontmatter, property, "final")).toMatchObject({
      status: "change",
    });
  });

  it("keeps schema-ambiguous integers in source while preserving quoted and unambiguous fields", () => {
    const frontmatter = enclosed(
      'count: 012\nnegative: -0010\nother: 089\nlabel: "012"\nsmall: 003\nregular: 89',
    );
    const properties = readFrontmatterProperties(frontmatter);
    expect(properties.map(({ key, value }) => [key, value])).toEqual([
      ["label", "012"],
      ["small", "003"],
      ["regular", "89"],
    ]);
    expect(validateFrontmatterPropertyEdit(frontmatter, properties[0], "013")).toMatchObject({
      status: "change",
      change: { insert: '"013"' },
    });
  });

  it("refuses an expired source token, including when the key occupies the same offset", () => {
    const [property] = readFrontmatterProperties(enclosed("title: draft"));
    expect(validateFrontmatterPropertyEdit(enclosed("title: final"), property, "edited")).toEqual({
      status: "stale",
    });
    expect(
      validateFrontmatterPropertyEdit(
        findFrontmatterSourceRange("---\ntitle: draft\n")!,
        property,
        "edited",
      ),
    ).toEqual({ status: "stale" });
  });

  it("refuses to write to an unchanged token when its neighboring YAML becomes invalid", () => {
    const [property] = readFrontmatterProperties(enclosed("title: draft"));
    const invalidNeighbor = enclosed("title: draft\nmeta: [first,\nsecond]");
    expect(validateFrontmatterPropertyEdit(invalidNeighbor, property, "edited")).toEqual({
      status: "stale",
    });
  });
});
