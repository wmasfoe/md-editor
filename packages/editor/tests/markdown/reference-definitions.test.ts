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
});
