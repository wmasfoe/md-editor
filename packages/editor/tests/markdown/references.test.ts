import { describe, expect, it } from "vitest";
import { extractMarkdownReferences } from "../../src/markdown/references.ts";
import { GFM, type MarkdownExtension } from "@lezer/markdown";

function targets(source: string, options?: { extensions: MarkdownExtension[] }) {
  return extractMarkdownReferences(source, options).map((reference) => ({
    kind: reference.kind,
    rawTarget: reference.rawTarget,
    text: source.slice(reference.targetRange.from, reference.targetRange.to),
    label: reference.label,
    definitionLabel: reference.definitionLabel,
  }));
}

describe("extractMarkdownReferences", () => {
  it("records inline links with their exact target range", () => {
    const source = '[安装](./setup.md#requirements "标题")';
    const [reference] = extractMarkdownReferences(source);
    expect(reference?.kind).toBe("link");
    expect(reference?.rawTarget).toBe("./setup.md#requirements");
    expect(source.slice(reference!.targetRange.from, reference!.targetRange.to)).toBe(
      "./setup.md#requirements",
    );
  });

  it("records images", () => {
    expect(targets("![截图](./assets/a.png#raw)")).toEqual([
      {
        kind: "image",
        rawTarget: "./assets/a.png#raw",
        text: "./assets/a.png#raw",
        label: null,
        definitionLabel: null,
      },
    ]);
  });

  it("resolves reference uses through their definition and keeps both ranges", () => {
    const source = "[点我][ref] 与 [再来][ref]\n\n[ref]: ./real.md";
    const references = extractMarkdownReferences(source);
    const uses = references.filter((reference) => reference.kind === "reference-use");
    const definitions = references.filter((reference) => reference.kind === "reference-definition");
    expect(uses).toHaveLength(2);
    expect(uses.every((reference) => reference.rawTarget === "./real.md")).toBe(true);
    expect(definitions).toHaveLength(1);
    expect(definitions[0]?.definitionLabel).toBe("ref");
    // 使用位置与定义位置必须分别可定位。
    expect(source.slice(uses[0]!.sourceRange.from, uses[0]!.sourceRange.to)).toBe("[点我][ref]");
    expect(
      source.slice(definitions[0]!.sourceRange.from, definitions[0]!.sourceRange.to).trimEnd(),
    ).toBe("[ref]: ./real.md");
  });

  it("supports collapsed and shortcut reference forms", () => {
    const source = "[shared][] 和 [shared]\n\n[shared]: ./s.md";
    const uses = extractMarkdownReferences(source).filter(
      (reference) => reference.kind === "reference-use",
    );
    expect(uses).toHaveLength(2);
    expect(uses.every((reference) => reference.rawTarget === "./s.md")).toBe(true);
  });

  it("ignores plain brackets without a definition", () => {
    expect(extractMarkdownReferences("[普通文字]")).toEqual([]);
  });

  it("ignores links inside fenced, indented and inline code", () => {
    const source = [
      "```md",
      "[a](./fenced.md)",
      "```",
      "",
      "    [b](./indented.md)",
      "",
      "`[c](./inline.md)`",
    ].join("\n");
    expect(extractMarkdownReferences(source)).toEqual([]);
  });

  it("keeps encoded, spaced and parenthesised targets as written", () => {
    const source = '![x](<./docs/安装 指南.md> "t") ![y](./assets/screen(v2).png)';
    expect(targets(source)).toEqual([
      {
        kind: "image",
        rawTarget: "./docs/安装 指南.md",
        text: "./docs/安装 指南.md",
        label: null,
        definitionLabel: null,
      },
      {
        kind: "image",
        rawTarget: "./assets/screen(v2).png",
        text: "./assets/screen(v2).png",
        label: null,
        definitionLabel: null,
      },
    ]);
  });

  it("produces identical ranges for CRLF documents", () => {
    const lf = "[a](./x.md)\n[b](./y.md)";
    const crlf = lf.replace(/\n/gu, "\r\n");
    expect(targets(crlf).map((item) => item.text)).toEqual(targets(lf).map((item) => item.text));
  });

  it("does not treat MDX JSX attributes as Markdown links", () => {
    const source = '<Card href="./x.md" />\n\n[real](./y.md)';
    expect(targets(source)).toEqual([
      {
        kind: "link",
        rawTarget: "./y.md",
        text: "./y.md",
        label: null,
        definitionLabel: null,
      },
    ]);
  });

  it("records the inner image of a linked image", () => {
    const source = "[![封面](./cover.png)](./b.md)";
    expect(targets(source)).toEqual([
      {
        kind: "link",
        rawTarget: "./b.md",
        text: "./b.md",
        label: null,
        definitionLabel: null,
      },
      {
        kind: "image",
        rawTarget: "./cover.png",
        text: "./cover.png",
        label: null,
        definitionLabel: null,
      },
    ]);
  });

  it("appends injected extensions instead of replacing the default syntax", () => {
    // 传空数组不能把默认语法弄丢：脚注定义仍然是脚注定义，而不是链接定义。
    const source = "[^note]: ./file.md";
    expect(targets(source, { extensions: [] })).toEqual([]);
  });

  it("accepts extra extensions without changing the default result", () => {
    const source = "[a](./x.md)";
    const withExtensions = extractMarkdownReferences(source, { extensions: [GFM] });
    expect(withExtensions.map((reference) => reference.rawTarget)).toEqual(
      extractMarkdownReferences(source).map((reference) => reference.rawTarget),
    );
  });

  it("records both targets when a reference-style link wraps an image", () => {
    const source = "[![封面][img]][ref]\n\n[img]: ./cover.png\n[ref]: ./b.md";
    const extracted = extractMarkdownReferences(source).map((reference) => ({
      kind: reference.kind,
      rawTarget: reference.rawTarget,
    }));
    expect(extracted).toEqual([
      { kind: "reference-use", rawTarget: "./b.md" },
      { kind: "reference-use", rawTarget: "./cover.png" },
      { kind: "reference-definition", rawTarget: "./cover.png" },
      { kind: "reference-definition", rawTarget: "./b.md" },
    ]);
  });

  it("does not treat links inside image alt text as document references", () => {
    const source = "![见 [a](./a.md)](./cover.png)";
    expect(targets(source)).toEqual([
      {
        kind: "image",
        rawTarget: "./cover.png",
        text: "./cover.png",
        label: null,
        definitionLabel: null,
      },
    ]);
  });
});
