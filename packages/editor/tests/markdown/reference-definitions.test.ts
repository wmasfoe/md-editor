import { readFileSync } from "node:fs";
import { parser as markdownParser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  collectReferenceDefinitions,
  indexReferenceDefinitions,
  normalizeReferenceDestination,
  normalizeReferenceLabel,
  referenceUseLabel,
} from "../../src/markdown/reference-definitions.ts";
import { buildMarkdownRangeIndex } from "../../src/markdown/range-index.ts";
import { of as referenceOf } from "../../src/markdown/reference-definition-sync.ts";

const parser = markdownParser.configure(M1_MARKDOWN_EXTENSIONS);

function definitionsOf(source: string) {
  return indexReferenceDefinitions(collectReferenceDefinitions(source, parser.parse(source)));
}

describe("引用定义标签归一化与文档级索引", () => {
  it("解码实现不依赖 DOM（Worker / Node / 浏览器导出条件均可运行）", () => {
    const source = readFileSync(
      new URL("../../src/markdown/reference-definitions.ts", import.meta.url),
      "utf8",
    );
    const manifest = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(source).not.toMatch(
      /micromark-util-decode-string|micromark-util-decode-numeric-character-reference|decode-named-character-reference/,
    );
    expect(source).not.toMatch(/\bdocument\b/);
    expect(manifest.dependencies).toMatchObject({ "character-entities": "2.0.2" });
    expect(manifest.dependencies).not.toHaveProperty("micromark-util-decode-string");
    expect(manifest.dependencies).not.toHaveProperty(
      "micromark-util-decode-numeric-character-reference",
    );
  });

  it("归一化大小写与空白，去掉目的地外层尖括号", () => {
    expect(normalizeReferenceLabel("[A   b]")).toBe("a b");
    expect(normalizeReferenceLabel("  Hello\tWorld  ")).toBe("hello world");
    expect(normalizeReferenceLabel("[]")).toBe("");
    expect(normalizeReferenceDestination("<https://example.org/guide>")).toBe(
      "https://example.org/guide",
    );
    expect(normalizeReferenceDestination('/doc "说明"')).toBe('/doc "说明"');
    // 反斜杠转义 / 字符实体按 Markdown 字符串规则单次解码（不二次解码）。
    expect(normalizeReferenceDestination("doc\\(1\\).md")).toBe("doc(1).md");
    expect(normalizeReferenceDestination("/doc?x=1&amp;y=2")).toBe("/doc?x=1&y=2");
    expect(normalizeReferenceDestination("/a&amp;amp;b")).toBe("/a&amp;b");
    expect(normalizeReferenceDestination("\\&amp;")).toBe("&amp;");
    // 仅 CommonMark 可转义 ASCII 标点；字母前反斜杠保留。
    expect(normalizeReferenceDestination("a\\*b\\~c\\a")).toBe("a*b~c\\a");
    // 具名实体按表精确匹配（区分大小写）；未知名称维持字面量。
    expect(normalizeReferenceDestination("&amp;&COPY;&Amp;&unknown;&semi;")).toBe(
      "&©&Amp;&unknown;;",
    );
    // 十进制 1–7 位 / 十六进制 1–6 位（`x`/`X` 前缀均可）；超长或边界非法按规范处理。
    expect(normalizeReferenceDestination("&#106;avascript:alert(1)")).toBe("javascript:alert(1)");
    expect(normalizeReferenceDestination("&#x6A;&#X6a;")).toBe("jj");
    expect(normalizeReferenceDestination("&#12345678;")).toBe("&#12345678;");
    expect(normalizeReferenceDestination("&#x1234567;")).toBe("&#x1234567;");
    expect(normalizeReferenceDestination("&#55296;&#1114112;&#0;")).toBe("\uFFFD\uFFFD\uFFFD");
    // 解码出的控制字符保留给上层安全校验（新行来自 `&#10;`）。
    expect(normalizeReferenceDestination("/a&#10;b")).toBe("/a\nb");
  });

  it("数字字符引用对齐 compiler：仅 0/代理项/越界回退 U+FFFD，其余合法码点保留", () => {
    // 与 compiler character-references.ts 的 normalizeCodePoint 口径一致：
    // C0/C1 控制、非字符、最大码位等合法 Unicode 码点不被替换成 U+FFFD。
    const preserved: readonly (readonly [string, string])[] = [
      ["&#1;", "\u0001"],
      ["&#x0a;", "\n"],
      ["&#x1F;", "\u001F"],
      ["&#x7F;", "\u007F"],
      ["&#x80;", "\u0080"],
      ["&#x83;", "\u0083"],
      ["&#x85;", "\u0085"],
      ["&#x91;", "\u0091"],
      ["&#x9F;", "\u009F"],
      ["&#xA0;", "\u00A0"],
      ["&#x2028;", "\u2028"],
      ["&#xFDD0;", "\uFDD0"],
      ["&#xFFFE;", "\uFFFE"],
      ["&#xFFFF;", "\uFFFF"],
      ["&#x10FFFF;", "\u{10ffff}"],
    ];
    for (const [input, expected] of preserved) {
      expect(normalizeReferenceDestination(input)).toBe(expected);
    }
    for (const input of [
      "&#0;",
      "&#x0;",
      "&#xD800;",
      "&#xDFFF;",
      "&#55296;",
      "&#x110000;",
      "&#1114112;",
    ]) {
      expect(normalizeReferenceDestination(input)).toBe("\uFFFD");
    }
    expect(normalizeReferenceDestination("&#x1F600;&#128512;")).toBe("\u{1f600}\u{1f600}");
  });

  it("采集文档内全部有效定义：首个定义优先，代码围栏内的伪定义不算", () => {
    const source = [
      '[A   b]: /first "标题"',
      "",
      "[a b]: /second",
      "",
      "> [q]: <https://q.example>",
      "",
      "```",
      "[code]: /ignored",
      "```",
      "",
    ].join("\n");
    const definitions = definitionsOf(source);

    expect(definitions.get("a b")?.destination).toBe("/first");
    expect(definitions.get("q")?.destination).toBe("https://q.example");
    expect(definitions.has("code")).toBe(false);
  });

  it("定义目标单次解码转义与字符实体，定义标题与原文保持不变", () => {
    const source =
      '[p]: doc\\(1\\).md "标题 &amp; 说明"\n\n[e]: <notes/hello world.md>\n\n[q]: /doc?x=1&amp;y=2\n';
    const definitions = definitionsOf(source);
    expect(definitions.get("p")?.destination).toBe("doc(1).md");
    expect(definitions.get("e")?.destination).toBe("notes/hello world.md");
    expect(definitions.get("q")?.destination).toBe("/doc?x=1&y=2");
    // 原文保持原样（标题中的实体不解码、源码不被重写）。
    expect(source).toContain('"标题 &amp; 说明"');
    expect(source).toContain("doc\\(1\\).md");
  });

  it("完整、折叠、简写引用共用同一套标签解析", () => {
    const source = "[查看][A   b]、[a b][]、[A B]\n\n[a b]: /doc\n";
    const index = buildMarkdownRangeIndex(source, parser.parse(source));
    const doc = { sliceString: (from: number, to: number) => source.slice(from, to) };
    const uses = index.byKind("reference-link");
    expect(uses).toHaveLength(3);
    expect(uses.map((record) => referenceUseLabel(record, doc))).toEqual(["a b", "a b", "a b"]);
  });

  it("未定义的简写 `[1]` / `[hello]` 不产生引用式链接记录", () => {
    const source = "这里只有 [1] 和 [hello]。";
    const index = buildMarkdownRangeIndex(source, parser.parse(source));
    expect(index.byKind("reference-link")).toHaveLength(0);
    expect(referenceOf(index).definitions.size).toBe(0);
  });

  it("已去外层括号的标签不再二次剥离末尾转义 ]", () => {
    expect(normalizeReferenceLabel("foo\\]")).toBe("foo\\]");
    expect(normalizeReferenceLabel("[foo\\]]")).toBe("foo\\]");
    const source = "[foo\\]]: /url\n\n[foo\\]] [x][foo\\]] [foo\\]][]";
    const definitions = definitionsOf(source);
    expect(definitions.get("foo\\]")?.destination).toBe("/url");
    const index = buildMarkdownRangeIndex(source, parser.parse(source));
    const doc = { sliceString: (from: number, to: number) => source.slice(from, to) };
    const uses = index.byKind("reference-link");
    expect(uses).toHaveLength(3);
    expect(uses.map((record) => referenceUseLabel(record, doc))).toEqual([
      "foo\\]",
      "foo\\]",
      "foo\\]",
    ]);
  });

  it("空白归一化只折叠 ASCII 空白，不折叠 NBSP / 全角空格", () => {
    expect(normalizeReferenceLabel("A\u00a0B")).toBe("a b");
    expect(normalizeReferenceLabel("\u00a0A\u3000B\u00a0")).toBe("\u00a0a\u3000b\u00a0");
    expect(normalizeReferenceLabel("[A\tB\r\nC]")).toBe("a b c");
    const source = "[A\u00a0B]: /nbsp\n\n[A B]";
    const definitions = definitionsOf(source);
    expect(definitions.get("a b")?.destination).toBe("/nbsp");
    expect(definitions.has("a b")).toBe(false);
    const index = buildMarkdownRangeIndex(source, parser.parse(source));
    expect(index.byKind("reference-link")).toHaveLength(0);
  });

  it("按 Unicode full case folding 归一化标签（ẞ/ß、连字、İ、希腊 sigma）", () => {
    expect(normalizeReferenceLabel("ẞ")).toBe("ss");
    expect(normalizeReferenceLabel("ß")).toBe("ss");
    expect(normalizeReferenceLabel("ﬁ")).toBe("fi");
    expect(normalizeReferenceLabel("ﬀ")).toBe("ff");
    expect(normalizeReferenceLabel("ﬃ")).toBe("ffi");
    expect(normalizeReferenceLabel("İ")).toBe("i\u0307");
    expect(normalizeReferenceLabel("ΟΣ")).toBe("οσ");
    expect(normalizeReferenceLabel("ς")).toBe("σ");
    expect(normalizeReferenceLabel("ı")).toBe("ı");

    for (const [definitionLabel, useLabel] of [
      ["ẞ", "SS"],
      ["ß", "ss"],
      ["ﬁ", "FI"],
      ["ﬀ", "FF"],
      ["İ", "i\u0307"],
    ] as const) {
      const source = `[${definitionLabel}]: /url\n\n[${useLabel}]`;
      const definitions = definitionsOf(source);
      const normalized = normalizeReferenceLabel(definitionLabel);
      expect(definitions.get(normalized)?.destination).toBe("/url");
      const index = buildMarkdownRangeIndex(source, parser.parse(source));
      const doc = { sliceString: (from: number, to: number) => source.slice(from, to) };
      const uses = index.byKind("reference-link");
      expect(uses).toHaveLength(1);
      expect(referenceUseLabel(uses[0], doc)).toBe(normalized);
    }
  });
});
