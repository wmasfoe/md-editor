/**
 * GFM 行内规范样例的**编辑区语法树**回归：删除线（§6.5 #491–493）与扩展自动链接
 * （§6.9 #622–635）。
 *
 * 与 `packages/compiler/tests/gfm-inline-conformance.test.ts` 成对：同一批样例在
 * lezer 语法树（WYSIWYG 编辑器）与 marked（导出 / 移动端阅读器）上必须给出同一范围。
 */
import { parser as markdownParser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { getMarkdownNodePolicy } from "../../src/markdown/node-policy.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { buildMarkdownRangeIndex } from "../../src/markdown/range-index.ts";

const parser = markdownParser.configure(M1_MARKDOWN_EXTENSIONS);

/** 取出源码里所有指定节点名的原文片段。 */
function spans(source: string, nodeNames: ReadonlySet<string>): string[] {
  const out: string[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (nodeNames.has(node.name)) {
        out.push(source.slice(node.from, node.to));
      }
    },
  });
  return out;
}

const STRIKETHROUGH_NODES = new Set(["Strikethrough"]);
const URL_NODES = new Set(["URL"]);

function strikethroughSpans(source: string): string[] {
  return spans(source, STRIKETHROUGH_NODES);
}

function urlSpans(source: string): string[] {
  return spans(source, URL_NODES);
}

/** 编辑器记录的自动链接范围（投影 / 点击实际使用的区间）。 */
function autolinkRecordTexts(source: string): string[] {
  const index = buildMarkdownRangeIndex(source, parser.parse(source));
  return index.records
    .filter((record) => record.kind === "autolink")
    .map((record) => source.slice(record.fullRange.from, record.fullRange.to));
}

describe("GFM §6.5 删除线（样例 #491–493，编辑区语法树）", () => {
  it("#491 单波浪号与双波浪号都成 Strikethrough", () => {
    expect(strikethroughSpans("~~Hi~~ Hello, ~there~ world!")).toEqual(["~~Hi~~", "~there~"]);
  });

  it("#492 段落边界终止删除线解析", () => {
    expect(strikethroughSpans("This ~~has a\n\nnew paragraph~~.")).toEqual([]);
  });

  it("#493 三个及以上波浪号不产生删除线（逐字符重试也不得从中间的 `~~` 配对）", () => {
    expect(strikethroughSpans("This will ~~~not~~~ strike.")).toEqual([]);
    expect(strikethroughSpans("a ~~~b~~~ c")).toEqual([]);
    expect(strikethroughSpans("~~~~a~~~~")).toEqual([]);
  });

  it("单 / 双波浪号必须长度配对", () => {
    expect(strikethroughSpans("~a~")).toEqual(["~a~"]);
    expect(strikethroughSpans("~~a~~")).toEqual(["~~a~~"]);
    expect(strikethroughSpans("~~a~~b~~")).toEqual(["~~a~~"]);
  });

  it("转义后的波浪号不产生删除线", () => {
    expect(strikethroughSpans("\\~a\\~")).toEqual([]);
  });

  it("转义后的波浪号紧邻合法 run 时不得吞掉删除线（`\\~~~a~~` / `\\~~a~`）", () => {
    expect(strikethroughSpans("\\~~~a~~")).toEqual(["~~a~~"]);
    expect(strikethroughSpans("\\~~a~")).toEqual(["~a~"]);
    // 双反斜杠是字面 `\`，后面的 `~~~` 仍是 3+ run（不转换）。
    expect(strikethroughSpans("\\\\~~~a~~")).toEqual([]);
  });

  it("保留已发布的 CJK 单 / 双波浪号邻接行为", () => {
    expect(strikethroughSpans("中~「删除」~文")).toEqual(["~「删除」~"]);
    expect(strikethroughSpans("中~~「删除」~~文")).toEqual(["~~「删除」~~"]);
    expect(strikethroughSpans("~~中断说明。~~后续")).toEqual(["~~中断说明。~~"]);
  });

  it("保留 ~~~ 围栏代码块语义（块级解析不受行内规则影响）", () => {
    expect(strikethroughSpans("~~~\ncode\n~~~")).toEqual([]);
    expect(spans("~~~\ncode\n~~~", new Set(["FencedCode"]))).toEqual(["~~~\ncode\n~~~"]);
  });
});

describe("GFM §6.9 扩展自动链接（样例 #622–635，编辑区语法树）", () => {
  it.each([
    ["#622", "www.commonmark.org", ["www.commonmark.org"]],
    ["#623", "Visit www.commonmark.org/help for more information.", ["www.commonmark.org/help"]],
    [
      "#624",
      "Visit www.commonmark.org.\n\nVisit www.commonmark.org/a.b.",
      ["www.commonmark.org", "www.commonmark.org/a.b"],
    ],
    [
      "#625",
      "www.google.com/search?q=Markup+(business)\n\n" +
        "www.google.com/search?q=Markup+(business)))\n\n" +
        "(www.google.com/search?q=Markup+(business))\n\n" +
        "(www.google.com/search?q=Markup+(business)",
      [
        "www.google.com/search?q=Markup+(business)",
        "www.google.com/search?q=Markup+(business)",
        "www.google.com/search?q=Markup+(business)",
        "www.google.com/search?q=Markup+(business)",
      ],
    ],
    ["#626", "www.google.com/search?q=(business))+ok", ["www.google.com/search?q=(business))+ok"]],
    [
      "#627",
      "www.google.com/search?q=commonmark&hl=en\n\nwww.google.com/search?q=commonmark&hl;",
      ["www.google.com/search?q=commonmark&hl=en", "www.google.com/search?q=commonmark"],
    ],
    ["#628", "www.commonmark.org/he<lp", ["www.commonmark.org/he"]],
    [
      "#629",
      "http://commonmark.org\n\n(Visit https://encrypted.google.com/search?q=Markup+(business))",
      ["http://commonmark.org", "https://encrypted.google.com/search?q=Markup+(business)"],
    ],
    ["#630", "foo@bar.baz", ["foo@bar.baz"]],
    [
      "#631",
      "hello@mail+xyz.example isn't valid, but hello+xyz@mail.example is.",
      ["hello+xyz@mail.example"],
    ],
    [
      "#632",
      "a.b-c_d@a.b\n\na.b-c_d@a.b.\n\na.b-c_d@a.b-\n\na.b-c_d@a.b_",
      ["a.b-c_d@a.b", "a.b-c_d@a.b"],
    ],
    [
      "#633",
      "mailto:foo@bar.baz\n\n" +
        "mailto:a.b-c_d@a.b\n\n" +
        "mailto:a.b-c_d@a.b.\n\n" +
        "mailto:a.b-c_d@a.b/\n\n" +
        "mailto:a.b-c_d@a.b-\n\n" +
        "mailto:a.b-c_d@a.b_\n\n" +
        "xmpp:foo@bar.baz\n\n" +
        "xmpp:foo@bar.baz.",
      [
        "mailto:foo@bar.baz",
        "mailto:a.b-c_d@a.b",
        "mailto:a.b-c_d@a.b",
        "mailto:a.b-c_d@a.b",
        "xmpp:foo@bar.baz",
        "xmpp:foo@bar.baz",
      ],
    ],
    [
      "#634",
      "xmpp:foo@bar.baz/txt\n\nxmpp:foo@bar.baz/txt@bin\n\nxmpp:foo@bar.baz/txt@bin.com",
      ["xmpp:foo@bar.baz/txt", "xmpp:foo@bar.baz/txt@bin", "xmpp:foo@bar.baz/txt@bin.com"],
    ],
    ["#635", "xmpp:foo@bar.baz/txt/bin", ["xmpp:foo@bar.baz/txt"]],
  ])("%s 的范围与规范一致", (_label, source, expected) => {
    expect(urlSpans(source)).toEqual(expected);
  });

  it("行内代码 / 显式链接目的地里不产生自动链接节点", () => {
    expect(urlSpans("`mailto:foo@bar.baz`")).toEqual([]);
    expect(urlSpans("[mailto:foo@bar.baz](https://x.com)")).toEqual([
      // 链接文本里的 URL 节点只是普通子节点（父节点是 Link），不会成为裸 autolink 记录。
      "mailto:foo@bar.baz",
      "https://x.com",
    ]);
    expect(getMarkdownNodePolicy("URL", "Link", [])).toBeNull();
  });

  it("转义协议冒号后只剩裸邮箱范围", () => {
    expect(urlSpans("mailto\\:foo@bar.baz")).toEqual(["foo@bar.baz"]);
  });

  it("无效收尾的协议候选不产生 URL 节点（#633 `-` / `_`）", () => {
    expect(urlSpans("mailto:user@host.com-")).toEqual([]);
    expect(urlSpans("xmpp:user@host.name_")).toEqual([]);
    expect(urlSpans("mailto:a@b.c._")).toEqual([]);
  });

  it("末尾连续多个 `.` 在记录层按 GFM 全部裁剪（与静态导出一致）", () => {
    expect(autolinkRecordTexts("mailto:a@b.c..")).toEqual(["mailto:a@b.c"]);
    expect(autolinkRecordTexts("foo@bar.com..")).toEqual(["foo@bar.com"]);
    expect(autolinkRecordTexts("xmpp:foo@bar.baz/txt.")).toEqual(["xmpp:foo@bar.baz/txt"]);
    // 语法树节点层 lezer 的邮箱分支仍只裁一个点（第三方核心缺口）；行为一致性由记录层补齐。
    expect(urlSpans("mailto:a@b.c..")).toEqual(["mailto:a@b.c."]);
  });

  it("自动链接记录的 contentRange 必须落在 fullRange 内（标签 / 可视范围不得多带尾点）", () => {
    // 回归：`resolveRecordFullRange()` 裁了 `fullRange`，但 `contentStrategy: "full"` 仍按原始
    // 节点算内容区间 ⇒ 曾经的 `contentRange.to > fullRange.to`，DOM 链接标签带着尾点。
    for (const source of ["mailto:a@b.c..", "foo@bar.com..", "xmpp:foo@bar.baz/txt."]) {
      const index = buildMarkdownRangeIndex(source, parser.parse(source));
      const records = index.records.filter((record) => record.kind === "autolink");
      expect(records.length).toBe(1);
      const record = records[0]!;
      expect(record.contentRange).not.toBeNull();
      expect(record.contentRange!.to).toBe(record.fullRange.to);
      expect(record.contentRange!.from).toBeGreaterThanOrEqual(record.fullRange.from);
      for (const segment of record.segments) {
        expect(segment.from).toBeGreaterThanOrEqual(record.fullRange.from);
        expect(segment.to).toBeLessThanOrEqual(record.fullRange.to);
      }
    }
  });
});
