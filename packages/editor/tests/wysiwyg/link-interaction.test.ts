import { describe, expect, it } from "vitest";
import type { MarkdownRangeRecord, MarkdownRangeSegment } from "@md-editor/plugin-sdk/syntax";
import {
  buildLinkLabelDecoration,
  isSafeLinkTarget,
  linkDestinationFromRecord,
} from "../../src/wysiwyg/view/link-interaction.ts";

const TEXT = { sliceString: (from: number, to: number): string => source.slice(from, to) };
let source = "";

function linkRecord(overrides: Partial<MarkdownRangeRecord> = {}): MarkdownRangeRecord {
  return {
    id: "link:0:10:fp",
    kind: "link",
    nodeName: "Link",
    fullRange: { from: 0, to: 10 },
    lineRange: { from: 0, to: 10 },
    blockRange: { from: 0, to: 10 },
    contentRange: { from: 1, to: 5 },
    markerRanges: [
      { from: 0, to: 1 },
      { from: 5, to: 6 },
    ],
    segments: [
      { from: 0, to: 1, role: "marker" },
      { from: 1, to: 5, role: "content" },
      { from: 5, to: 6, role: "marker" },
      // 对应 "[text](https://example.com)" 中 url 的真实区间(7-26)
      { from: 7, to: 26, role: "destination" },
    ],
    renderPolicy: "link-segmented",
    editPolicy: "native",
    interactionPolicy: "reveal-source",
    priority: 60,
    sourceFingerprint: "fp",
    parserCoverage: "complete",
    ...overrides,
  };
}

describe("链接交互:安全白名单", () => {
  it("放行 http/https/mailto 与相对路径", () => {
    expect(isSafeLinkTarget("https://example.com/a")).toBe(true);
    expect(isSafeLinkTarget("http://example.com")).toBe(true);
    expect(isSafeLinkTarget("mailto:hi@example.com")).toBe(true);
    expect(isSafeLinkTarget("./docs/readme.md")).toBe(true);
    expect(isSafeLinkTarget("docs/readme.md")).toBe(true);
    expect(isSafeLinkTarget("#section")).toBe(true);
  });

  it("拒绝 javascript:/data:/vbscript: 等危险协议与空值", () => {
    expect(isSafeLinkTarget("javascript:alert(1)")).toBe(false);
    expect(isSafeLinkTarget("JaVaScRiPt:alert(1)")).toBe(false);
    expect(isSafeLinkTarget("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeLinkTarget("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeLinkTarget("//evil.example.com")).toBe(false);
    expect(isSafeLinkTarget("")).toBe(false);
    expect(isSafeLinkTarget("   ")).toBe(false);
    // 控制字符可被浏览器裁掉/改写协议边界（如 `java\nscript:`），一律 fail-closed。
    expect(isSafeLinkTarget("java\nscript:alert(1)")).toBe(false);
    expect(isSafeLinkTarget("java\tscript:alert(1)")).toBe(false);
    expect(isSafeLinkTarget("https://example.com/a\u0000b")).toBe(false);
  });
});

describe("链接交互:URL 提取", () => {
  it("从 destination segment 提取并剥离尖括号", () => {
    source = "[text](https://example.com)";
    const record = linkRecord();
    expect(linkDestinationFromRecord(record, TEXT)).toBe("https://example.com");
  });

  it("角括号包裹的 URL 剥离尖括号", () => {
    source = "[text](<https://example.com>)";
    const record = linkRecord({
      // destination segment 覆盖 <https://example.com>(7-28)
      segments: [
        { from: 0, to: 1, role: "marker" },
        { from: 1, to: 5, role: "content" },
        { from: 5, to: 6, role: "marker" },
        { from: 7, to: 28, role: "destination" },
      ],
    });
    expect(linkDestinationFromRecord(record, TEXT)).toBe("https://example.com");
  });

  it("无 destination segment 时回退到记录自身文本（裸 URL / 尖括号 autolink）", () => {
    // 新契约（属主需求：裸 `http://…` 与 `<…>` 也要能 Cmd/Ctrl+点击打开）：
    // 这两类没有 destination segment —— 它们自身就是 URL ⇒ 回退到记录文本。
    source = "https://123.com";
    const record = linkRecord({
      kind: "autolink",
      nodeName: "URL",
      fullRange: { from: 0, to: source.length },
      segments: recordSegmentsWithoutDestination(),
    });
    expect(linkDestinationFromRecord(record, TEXT)).toBe("https://123.com");
  });

  it("显式链接没有 destination segment（如 `[t]()`）时返回空串而不是整段源码", () => {
    source = "[t]()";
    const record = linkRecord({
      fullRange: { from: 0, to: source.length },
      contentRange: { from: 1, to: 2 },
      segments: [],
    });
    expect(linkDestinationFromRecord(record, TEXT)).toBe("");
  });
});

function recordSegmentsWithoutDestination(): readonly MarkdownRangeSegment[] {
  return [
    { from: 0, to: 1, role: "marker" },
    { from: 1, to: 5, role: "content" },
    { from: 5, to: 6, role: "marker" },
  ];
}

describe("链接交互:按语法解析目的地", () => {
  function autolinkRecord(sourceText: string, angle: boolean): MarkdownRangeRecord {
    const inner = angle ? sourceText.slice(1, -1) : sourceText;
    const from = angle ? 1 : 0;
    return linkRecord({
      id: `autolink:0:${sourceText.length}:fp`,
      kind: "autolink",
      nodeName: angle ? "Autolink" : "URL",
      fullRange: { from: 0, to: sourceText.length },
      contentRange: { from, to: from + inner.length },
      markerRanges: [],
      segments: angle
        ? [{ from, to: from + inner.length, role: "destination" }]
        : [{ from: 0, to: sourceText.length, role: "content" }],
      renderPolicy: "raw-fallback",
      editPolicy: "native",
      interactionPolicy: "text",
    });
  }

  function explicitLinkRecord(rawDestination: string): MarkdownRangeRecord {
    source = `[label](${rawDestination})`;
    const from = source.indexOf(rawDestination);
    return linkRecord({
      fullRange: { from: 0, to: source.length },
      contentRange: { from: 1, to: 6 },
      segments: [{ from, to: from + rawDestination.length, role: "destination" }],
    });
  }

  it.each([
    ["GFM 裸 www 补 http://", "www.example.com/a", false, "http://www.example.com/a"],
    [
      "GFM 裸 www 地址内的实体保持字面量",
      "www.example.com/a?x=1&amp;y=2",
      false,
      "http://www.example.com/a?x=1&amp;y=2",
    ],
    ["GFM 裸邮箱补 mailto:", "foo@example.com", false, "mailto:foo@example.com"],
    ["尖括号裸邮箱补 mailto:", "<z@example.com>", true, "mailto:z@example.com"],
    ["尖括号 URI 自动链接原样保留", "<https://example.com/a>", true, "https://example.com/a"],
    [
      "尖括号 URI 自动链接的实体不解码",
      "<https://example.com/a?x=1&amp;y=2>",
      true,
      "https://example.com/a?x=1&amp;y=2",
    ],
    [
      "裸 https 协议自动链接原样保留",
      "https://example.com/a?x=1&amp;y=2",
      false,
      "https://example.com/a?x=1&amp;y=2",
    ],
    ["裸 mailto 自动链接不重复补前缀", "mailto:foo@example.com", false, "mailto:foo@example.com"],
    ["尖括号 mailto 自动链接原样保留", "<mailto:foo@example.com>", true, "mailto:foo@example.com"],
    ["裸 xmpp 自动链接原样保留", "xmpp:foo@example.com/res", false, "xmpp:foo@example.com/res"],
    ["尖括号其他 URI 自动链接原样保留", "<foo:bar>", true, "foo:bar"],
  ])("%s", (_name, sourceText, angle, expected) => {
    source = sourceText;
    expect(linkDestinationFromRecord(autolinkRecord(sourceText, angle), TEXT)).toBe(expected);
  });

  it.each([
    [
      "字符引用单次解码",
      "[label](https://example.com/?x=1&amp;y=2)",
      "https://example.com/?x=1&y=2",
    ],
    [
      "已编码实体只解码一次",
      "[label](https://example.com/?x=1&amp;amp;y=2)",
      "https://example.com/?x=1&amp;y=2",
    ],
    ["反斜杠转义与字符引用单遍扫描", "[label](doc\\(1\\).md)", "doc(1).md"],
    ["转义 & 不二次触发实体解码", "[label](/a\\&amp;b)", "/a&amp;b"],
    ["尖括号目的地剥离尖括号", "[label](<notes/a b.md>)", "notes/a b.md"],
    ["未知实体保持字面量", "[label](/a?x=1&unknown;&y=2)", "/a?x=1&unknown;&y=2"],
    ["缺分号/非法名称保持字面量", "[label](/a?x=1&unknown&y=2)", "/a?x=1&unknown&y=2"],
    ["非法数字实体保持字面量", "[label](/a?x=1&#xZZ;&y=2)", "/a?x=1&#xZZ;&y=2"],
    ["越界数字实体按规范回退替换字符", "[label](/a?x=1&#x110000;&y=2)", "/a?x=1\uFFFD&y=2"],
    ["数字字符引用解码", "[label](/a?x=1&#38;y=2)", "/a?x=1&y=2"],
    ["已编码百分号内容原样保留", "[label](/a%20b%2Fc?q=%26amp%3B)", "/a%20b%2Fc?q=%26amp%3B"],
    [
      "相对文档路径保留 query 与 fragment",
      "[label](./docs/a.md?x=1&amp;y=2#part)",
      "./docs/a.md?x=1&y=2#part",
    ],
    ["锚点保留", "[label](#section)", "#section"],
    ["空锚点保留", "[label](#)", "#"],
    ["显式链接的 www 不补 http://", "[label](www.example.com/a)", "www.example.com/a"],
    ["显式链接的邮箱不补 mailto:", "[label](foo@example.com)", "foo@example.com"],
    [
      "解码后新引入的危险协议交上层拦截",
      "[label](&#106;avascript:alert(1))",
      "javascript:alert(1)",
    ],
    ["解码后保留控制字符交上层拦截", "[label](/a&#10;b)", "/a\nb"],
  ])("%s", (_name, markdown, expected) => {
    source = markdown;
    const record = explicitLinkRecord(markdown.slice(8, -1));
    expect(linkDestinationFromRecord(record, TEXT)).toBe(expected);
  });

  it("显式链接目的地只取目的地，不受标题影响", () => {
    source = '[label](https://example.com/?x=1&amp;y=2 "标题 &amp;")';
    const rawDestination = "https://example.com/?x=1&amp;y=2";
    const from = source.indexOf(rawDestination);
    const record = linkRecord({
      fullRange: { from: 0, to: source.length },
      contentRange: { from: 1, to: 6 },
      segments: [{ from, to: from + rawDestination.length, role: "destination" }],
    });
    expect(linkDestinationFromRecord(record, TEXT)).toBe("https://example.com/?x=1&y=2");
  });
});

describe("链接交互:label 装饰", () => {
  it("安全 URL 渲染为 <a href> 且带链接 class", () => {
    const record = linkRecord();
    const decoration = buildLinkLabelDecoration(record, "https://example.com");
    expect(decoration).not.toBeNull();
    // Range<Decoration> 的 value 是 Decoration 实例,spec 是其配置
    const spec = (
      decoration as unknown as {
        value: { spec: { tagName?: string; attributes?: Record<string, string> } };
      }
    ).value.spec;
    expect(spec.tagName).toBe("a");
    expect(spec.attributes?.href).toBe("https://example.com");
    expect(spec.attributes?.draggable).toBe("false");
  });

  it("危险 URL 不渲染为 <a>(fail-closed,仅保留 label class)", () => {
    const record = linkRecord();
    const decoration = buildLinkLabelDecoration(record, "javascript:alert(1)");
    expect(decoration).not.toBeNull();
    const spec = (decoration as unknown as { value: { spec: { tagName?: string } } }).value.spec;
    expect(spec.tagName).toBeUndefined();
  });

  it("无 contentRange 返回 null", () => {
    const record = linkRecord({ contentRange: undefined });
    expect(buildLinkLabelDecoration(record, "https://example.com")).toBeNull();
  });

  it("空 contentRange (from === to) 返回 null，避免 RangeError: Mark decorations may not be empty", () => {
    const record = linkRecord({ contentRange: { from: 1, to: 1 } });
    expect(buildLinkLabelDecoration(record, "https://example.com")).toBeNull();
  });
});
