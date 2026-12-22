import { describe, expect, it } from "vitest";
import {
  classifyDictationContext,
  inspectDictationContext,
  readDictationSurroundingText,
} from "../../src/dictation/markdown-context";
import { formatDictation } from "../../src/dictation/format-dictation";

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

describe("classifyDictationContext CommonMark indentation cases", () => {
  const cases: ReadonlyArray<
    readonly [string, string, string, "prose" | "heading" | "code" | "inline"]
  > = [
    ["nest", "- 父项\n    - 子项", "子项", "inline"],
    ["list continuation", "- 第一项\n    续行内容", "续行内容", "inline"],
    ["paragraph cont", "段落第一行\n    缩进续行\n", "缩进续行", "prose"],
    ["indented code", "引言\n\n    代码\n", "代码", "code"],
    ["isolated tab", "\t这是代码\n", "这是代码", "code"],
    ["unordered list fenced", "- 父项\n\n      代码\n", "代码", "code"],
    ["list nested 2", "- 父项\n  - 子项", "子项", "inline"],
    ["ordered list", "1. 父项\n    1. 子项", "子项", "inline"],
    ["quoted list", "> - 父项\n>     - 子项", "子项", "inline"],
    ["tab soft", "正文\n\t这里还是正文", "这里还是正文", "prose"],
    ["split heading", "普通段落\n\n    # 代码行\n", "代码行", "code"],
    ["fence ordinary", "```text\n    - 代码行\n```", "代码行", "code"],
  ];

  for (const [name, markdown, phrase, expected] of cases) {
    it(`classifies ${name} selections and collapsed cursors`, () => {
      const from = markdown.indexOf(phrase);
      expect(from).toBeGreaterThanOrEqual(0);
      const to = from + phrase.length;
      expect(classifyDictationContext(markdown, from, to)).toBe(expected);
      const middle = from + Math.floor(phrase.length / 2);
      expect(classifyDictationContext(markdown, middle, middle)).toBe(expected);
    });
  }

  it("keeps multi-line selections inside one list item or table inline", () => {
    const list = "- 第一行\n    第二行\n- 其他项\n";
    expect(classifyDictationContext(list, 2, list.indexOf("第二行") + 3)).toBe("inline");
    const table = "| a | b |\n| --- | --- |\n| one | two |\n| three | four |\n";
    expect(classifyDictationContext(table, 2, table.indexOf("three") + 5)).toBe("inline");
  });

  it("stays conservative across different blocks and preserves long fences", () => {
    const blocks = "段落一\n\n段落二\n";
    expect(classifyDictationContext(blocks, 1, blocks.indexOf("段落二") + 2)).toBe("prose");
    const listAndProse = "- 列表\n\n普通段落\n";
    expect(classifyDictationContext(listAndProse, 2, listAndProse.indexOf("普通段落") + 3)).toBe(
      "prose",
    );
  });
});

describe("classifyDictationContext syntax-tree reference fixtures", () => {
  const fixtures: ReadonlyArray<
    readonly [string, string, string, "prose" | "heading" | "code" | "inline"]
  > = [
    ["multi-item", "- 任务一\n  补充说明", "任务一\n  补充说明", "inline"],
    ["multi-ordered", "1. 任务一\n   补充说明", "任务一\n   补充说明", "inline"],
    [
      "multi-table",
      "| 位置 | 任务 |\n| --- | --- |\n| 北门 | 清点 |\n| 南门 | 引导 |",
      "清点 |\n| 南门",
      "inline",
    ],
    ["multi-code", "正文 `代码\n换行` 继续", "代码\n换行", "inline"],
    ["multi-link", "正文 [链接\n内容](https://example.com/) 继续", "链接\n内容", "inline"],
    ["loose list", "- 第一项\n\n    续行", "续行", "inline"],
    ["loose second list code", "1. 第一项\n\n       代码", "代码", "code"],
    ["quoted line", "> 文字\n>     正文", "正文", "prose"],
    ["quoted code", "> 文字\n>\n>     代码", "代码", "code"],
    ["after heading", "# 标题\n    代码", "代码", "code"],
    ["after rule", "---\n    代码", "代码", "code"],
    ["continued paragraph", "第一行\n第二行\n    第三行", "第三行", "prose"],
    ["task list", "- [ ] 父任务\n    - [x] 完成", "完成", "inline"],
    ["multi-paragraph", "首段\n\n次段", "首段\n\n次段", "prose"],
    ["multi-item-distinct", "- 任务1\n- 任务2", "任务1\n- 任务2", "prose"],
    ["preformatted list", "    - 代码块", "代码块", "code"],
    ["nested code fence", "- 项目\n  ```js\n  let a = 2;\n  ```", "let a", "code"],
    ["list heading", "- 父项\n    ## 子标题", "子标题", "heading"],
    ["ordered continued", "15. 设备\n    再试", "再试", "inline"],
    ["quoted code fence", "> ~~~\n> 示例\n> ~~~", "示例", "code"],
  ];

  for (const [name, markdown, phrase, expected] of fixtures) {
    it(`classifies ${name} selections and mid-phrase cursors`, () => {
      const from = markdown.indexOf(phrase);
      expect(from).toBeGreaterThanOrEqual(0);
      const to = from + phrase.length;
      expect(classifyDictationContext(markdown, from, to)).toBe(expected);
      // A collapsed cursor inside one of two distinct list items is that item's
      // inline context even though a selection spanning both items is prose.
      const cursorExpected = name === "multi-item-distinct" ? "inline" : expected;
      for (const offset of new Set([from + Math.floor(phrase.length / 2), from + 1, to - 1])) {
        expect(classifyDictationContext(markdown, offset, offset)).toBe(cursorExpected);
      }
    });
  }
});

describe("dictation context punctuation handoff", () => {
  it("converts Chinese punctuation in inline list text but leaves real code untouched", () => {
    const phrase = "说好了,明天一起出发?";
    const listMarkdown = `- ${phrase}\n`;
    const listFrom = listMarkdown.indexOf(phrase);
    const listContext = classifyDictationContext(listMarkdown, listFrom, listFrom + phrase.length);
    expect(listContext).toBe("inline");
    const listSurrounding = readDictationSurroundingText(
      listMarkdown,
      listFrom,
      listFrom + phrase.length,
    );
    expect(
      formatDictation({
        text: phrase,
        locale: "zh-CN",
        before: listSurrounding.before,
        after: listSurrounding.after,
        context: listContext,
      }),
    ).toBe("说好了，明天一起出发？");

    const codeMarkdown = `\`\`\`text\n${phrase}\n\`\`\`\n`;
    const codeFrom = codeMarkdown.indexOf(phrase);
    const codeContext = classifyDictationContext(codeMarkdown, codeFrom, codeFrom + phrase.length);
    expect(codeContext).toBe("code");
    const codeSurrounding = readDictationSurroundingText(
      codeMarkdown,
      codeFrom,
      codeFrom + phrase.length,
    );
    expect(
      formatDictation({
        text: phrase,
        locale: "zh-CN",
        before: codeSurrounding.before,
        after: codeSurrounding.after,
        context: codeContext,
      }),
    ).toBe(phrase);
  });

  it("does not append sentence punctuation for multi-line inline code/link selections", () => {
    for (const markdown of [
      "正文 [链接\n内容](https://example.com/) 继续",
      "正文 `代码\n换行` 继续",
    ]) {
      const phrase = markdown.includes("链接") ? "链接\n内容" : "代码\n换行";
      const from = markdown.indexOf(phrase);
      const to = from + phrase.length;
      expect(classifyDictationContext(markdown, from, to)).toBe("inline");
      const surrounding = readDictationSurroundingText(markdown, from, to);
      const formatted = formatDictation({
        text: "检查结果",
        locale: "zh-CN",
        before: surrounding.before,
        after: surrounding.after,
        context: "inline",
      });
      expect(formatted.endsWith("。")).toBe(false);
      expect(formatted).toContain("检查结果");
    }
  });
});

describe("classifyDictationContext relative fences inside list/quote containers", () => {
  const fixtures: ReadonlyArray<
    readonly [string, string, string, "prose" | "heading" | "code" | "inline"]
  > = [
    ["direct list fence", "- ```ts\n  let a\n  ```\n", "let a", "code"],
    ["ordered direct fence", "25. ~~~ts\n    文字\n    ~~~\n", "文字", "code"],
    [
      "relative fence close within three columns",
      "- 项目\n    ```\n  代码\n  ```\n  普通内容\n",
      "普通内容",
      "inline",
    ],
    ["too deep closer stays code", "- 小节\n    ~~~\n      ~~~\n    代码\n    ~~~", "代码", "code"],
    ["quoted list fence exit", "> - 小节\n>     ~~~\n>     代码\n\n外部段落", "外部段落", "prose"],
    ["quoted same-line fence", "> - ```\n>   代码\n>   ```", "代码", "code"],
    [
      "unclosed fence exits at sibling item",
      "- 项目\n    ```\n    代码\n- 第二项\n",
      "第二项",
      "inline",
    ],
    ["list heading requires relative indent <= 3", "- 列表标题\n      # 续行", "续行", "inline"],
    ["list indented heading after blank is code", "- 列表\n\n      ## 行首\n", "行首", "code"],
  ];

  for (const [name, markdown, phrase, expected] of fixtures) {
    it(`classifies ${name}`, () => {
      const from = markdown.indexOf(phrase);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(classifyDictationContext(markdown, from, from + phrase.length)).toBe(expected);
      const middle = from + Math.floor(phrase.length / 2);
      expect(classifyDictationContext(markdown, middle, middle)).toBe(expected);
    });
  }

  it("keeps nested list fenced code punctuation raw through the real formatter", () => {
    const phrase = "说好了,明天一起出发?";
    const markdown = `- 项目\n    \`\`\`text\n    ${phrase}\n    \`\`\`\n\n后一行\n`;
    const from = markdown.indexOf(phrase);
    const context = classifyDictationContext(markdown, from, from + phrase.length);
    expect(context).toBe("code");
    const surrounding = readDictationSurroundingText(markdown, from, from + phrase.length);
    expect(
      formatDictation({
        text: phrase,
        locale: "zh-CN",
        before: surrounding.before,
        after: surrounding.after,
        context,
      }),
    ).toBe(phrase);
    const after = markdown.indexOf("后一行");
    expect(classifyDictationContext(markdown, after, after + 3)).toBe("prose");
  });
});

describe("classifyDictationContext fence interruption of list lazy continuation", () => {
  const fixtures: ReadonlyArray<
    readonly [string, string, string, "prose" | "heading" | "code" | "inline"]
  > = [
    ["back to root", "- 项目\n```js\nconst a = 1;\n```\n", "const a", "code"],
    ["leave child", "- 项目\n  - 子项\n  ```js\n  const a = 1;\n  ```\n", "const a", "code"],
    ["two-level exits", "- 项目\n    - 子项\n```js\nconst a = 1;\n```\n", "const a", "code"],
    ["exit root restored", "- 项目\n```js\nconst a = 1;\n```\n普通段落\n", "普通段落", "prose"],
    [
      "deep parent",
      "- 项目\n    - 子项\n        - 更多\n    ```js\n    const a = 1;\n    ```\n",
      "const a",
      "code",
    ],
    ["root tilde", "2. 项目\n~~~\n代码内容\n~~~", "代码内容", "code"],
    ["ordinary lazy continuation", "- 项目\n普通延续", "普通延续", "inline"],
  ];

  for (const [name, markdown, phrase, expected] of fixtures) {
    it(`classifies ${name}`, () => {
      const from = markdown.indexOf(phrase);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(classifyDictationContext(markdown, from, from + phrase.length)).toBe(expected);
      const middle = from + Math.floor(phrase.length / 2);
      expect(classifyDictationContext(markdown, middle, middle)).toBe(expected);
    });
  }
});
