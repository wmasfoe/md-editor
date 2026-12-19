import { describe, expect, it } from "vitest";
import {
  classifyDictationContext,
  inspectDictationContext,
  readDictationSurroundingText,
} from "../../src/dictation/markdown-context";

describe("readDictationSurroundingText", () => {
  it("reads prefix and suffix on the same line without including the selection", () => {
    const markdown = "First line\nHello selected world\nLast line\n";
    const from = markdown.indexOf("selected");
    const to = from + "selected".length;
    expect(readDictationSurroundingText(markdown, from, to)).toEqual({
      before: "Hello ",
      after: " world",
    });
  });

  it("reads the full line tail for a collapsed cursor", () => {
    const markdown = "alpha beta\n";
    expect(readDictationSurroundingText(markdown, 5, 5)).toEqual({
      before: "alpha",
      after: " beta",
    });
  });

  it("uses the first line prefix and last line suffix for a multi-line selection", () => {
    const markdown = "one start\nmiddle\nend tail\n";
    const from = markdown.indexOf("start");
    const to = markdown.indexOf("end") + "end".length;
    expect(readDictationSurroundingText(markdown, from, to)).toEqual({
      before: "one ",
      after: " tail",
    });
  });

  it("clamps offsets and reads empty surrounding text for an empty document", () => {
    expect(readDictationSurroundingText("", 0, 0)).toEqual({ before: "", after: "" });
    expect(readDictationSurroundingText("line", -10, 99)).toEqual({ before: "", after: "" });
  });
});

describe("classifyDictationContext", () => {
  const md = [
    "# Heading title",
    "",
    "A prose line with [link text](https://example.com) and `inline code`.",
    "",
    "Setext heading",
    "==============",
    "",
    "```ts",
    "const value = 1;",
    "```",
    "",
    "    indented code",
    "",
    "| name | note |",
    "| --- | --- |",
    "| cell | [cell link](https://example.com) |",
    "",
    "- list item one",
    "- list item two",
    "",
    "> quote prose",
    "",
  ].join("\n");

  const at = (needle: string): number => md.indexOf(needle);

  it("classifies ATX and Setext headings", () => {
    expect(classifyDictationContext(md, at("Heading"), at("Heading") + 5)).toBe("heading");
    expect(classifyDictationContext(md, at("Setext"), at("Setext") + 4)).toBe("heading");
    expect(classifyDictationContext(md, at("Heading title") + 13, at("Heading title") + 13)).toBe(
      "heading",
    );
  });

  it("classifies fenced and indented code blocks", () => {
    expect(classifyDictationContext(md, at("const"), at("const") + 3)).toBe("code");
    expect(classifyDictationContext(md, at("indented"), at("indented") + 4)).toBe("code");
    expect(classifyDictationContext(md, at("```ts"), at("```ts") + 2)).toBe("code");
  });

  it("classifies tables, links, inline code and list items as inline fragments", () => {
    expect(classifyDictationContext(md, at("cell"), at("cell") + 2)).toBe("inline");
    expect(classifyDictationContext(md, at("cell link"), at("cell link") + 4)).toBe("inline");
    expect(classifyDictationContext(md, at("link text"), at("link text") + 4)).toBe("inline");
    expect(classifyDictationContext(md, at("inline code"), at("inline code") + 3)).toBe("inline");
    expect(classifyDictationContext(md, at("list item one"), at("list item one") + 4)).toBe(
      "inline",
    );
  });

  it("classifies ordinary prose and blockquotes as prose", () => {
    expect(classifyDictationContext(md, at("prose line"), at("prose line") + 4)).toBe("prose");
    expect(classifyDictationContext(md, at("quote prose"), at("quote prose") + 2)).toBe("prose");
  });

  it("returns prose for selections spanning different blocks", () => {
    const from = at("A prose line");
    const to = at("Setext") + 3;
    expect(classifyDictationContext(md, from, to)).toBe("prose");
    const headingToProse = at("Heading") + 2;
    const proseEnd = at("prose line") + 4;
    expect(classifyDictationContext(md, headingToProse, proseEnd)).toBe("prose");
  });

  it("keeps context for a selection contained within one code block or table cell", () => {
    const codeFrom = at("const value");
    const codeTo = at("const value") + 11;
    expect(classifyDictationContext(md, codeFrom, codeTo)).toBe("code");
    const cellFrom = at("cell |");
    const cellTo = cellFrom + 4;
    expect(classifyDictationContext(md, cellFrom, cellTo)).toBe("inline");
  });

  it("returns prose for empty content and exposes combined context", () => {
    expect(classifyDictationContext("", 0, 0)).toBe("prose");
    const markdown = "# Title\n";
    const pos = markdown.indexOf("Title");
    expect(inspectDictationContext(markdown, pos, pos)).toEqual({
      before: "# ",
      after: "Title",
      context: "heading",
    });
  });

  it("keeps fence and heading state across a large document with one line scan", () => {
    const body = Array.from({ length: 6000 }, (_, index) => `Paragraph ${index + 1}.`).join("\n");
    const markdown = `# Top\n\n\`\`\`js\n${body}\n\`\`\`\n\n# Tail heading\n\nAfter\n`;
    const insideFence = markdown.indexOf("Paragraph 4200.");
    expect(classifyDictationContext(markdown, insideFence, insideFence)).toBe("code");
    const inHeading = markdown.indexOf("Tail heading") + 2;
    expect(classifyDictationContext(markdown, inHeading, inHeading)).toBe("heading");
    const prose = markdown.indexOf("After") + 2;
    expect(classifyDictationContext(markdown, prose, prose)).toBe("prose");
  });
});
