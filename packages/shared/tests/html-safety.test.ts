/**
 * @file html-safety.test.ts
 * @description `@md-editor/shared/html-safety`（D5 白名单的唯一事实来源）纯规则契约。
 *
 * 与 `packages/editor/tests/markdown/html-sanitize.test.ts` 的清单断言互补：
 * 那份锁 sanitize-html 的行为，这份锁跨环境消费者（编译器 raw HTML 重写、编辑区行内投影）
 * 直接调用的纯函数。
 */
import { describe, expect, it } from "vitest";
import {
  ALLOWED_HTML_ATTRS,
  ALLOWED_HTML_TAGS,
  allowedHtmlAttrsFor,
  decideSafeUrlAttribute,
  isAllowedHtmlTag,
} from "../src/html-safety.ts";

/** 与 `decodeHtmlAttributeValue` 同语义的最小桩（避免此测试依赖实体表入口）。 */
const decodeAttribute = (value: string) =>
  value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

describe("D5 白名单清单", () => {
  it("包含正文安全内联标签（kbd / del 为本轮新增，其余沿用原清单）", () => {
    for (const tag of [
      "br",
      "kbd",
      "u",
      "del",
      "s",
      "sup",
      "sub",
      "span",
      "strong",
      "em",
      "mark",
    ]) {
      expect(isAllowedHtmlTag(tag)).toBe(true);
      expect(isAllowedHtmlTag(tag.toUpperCase())).toBe(true);
    }
  });

  it("危险标签永不入表", () => {
    for (const tag of [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "xmp",
      "title",
      "textarea",
      "plaintext",
      "svg",
      "math",
      "form",
      "input",
      "button",
      "table",
      "td",
    ]) {
      expect(isAllowedHtmlTag(tag)).toBe(false);
    }
  });

  it("每个白名单标签都登记了属性表，且非 a/img 只有 title", () => {
    expect(Object.keys(ALLOWED_HTML_ATTRS)).toHaveLength(ALLOWED_HTML_TAGS.length);
    for (const tag of ALLOWED_HTML_TAGS) {
      const attrs = allowedHtmlAttrsFor(tag);
      if (tag === "a" || tag === "img") continue;
      expect(attrs).toEqual(["title"]);
    }
    expect(allowedHtmlAttrsFor("a")).toEqual(["href", "title"]);
    expect(allowedHtmlAttrsFor("img")).toEqual(["src", "alt", "title"]);
    expect(allowedHtmlAttrsFor("script")).toEqual([]);
  });
});

describe("decideSafeUrlAttribute（与 sanitize-html/launder 及 isSafeLinkTarget 同规）", () => {
  it("链接：http/https/mailto 与相对值、锚点保留", () => {
    for (const value of ["https://a.b/x", "mailto:x@y.z", "/relative", "#anchor", "x.png"]) {
      expect(decideSafeUrlAttribute("href", value, decodeAttribute)).toBe("keep");
    }
  });

  it("链接：危险 scheme 与协议相对移除", () => {
    for (const value of [
      "javascript:alert(1)",
      "&#106;avascript:alert(1)",
      "&#106avascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "vbscript:x",
      "//evil.example/x",
      "/\\evil.example/x",
      "ja<!-- -->vascript:alert(1)",
    ]) {
      expect(decideSafeUrlAttribute("href", value, decodeAttribute)).toBe("drop");
    }
  });

  it("图片：data:image 非 svg 保留，svg 载荷整标签剔除，其余越界 scheme 移除", () => {
    expect(decideSafeUrlAttribute("src", "data:image/png;base64,AAA", decodeAttribute)).toBe(
      "keep",
    );
    expect(decideSafeUrlAttribute("src", "data:image/svg+xml;base64,AAA", decodeAttribute)).toBe(
      "drop-tag",
    );
    expect(decideSafeUrlAttribute("src", "data:image/svg;base64,AAA", decodeAttribute)).toBe(
      "drop-tag",
    );
    expect(decideSafeUrlAttribute("src", "https://a.b/x.png", decodeAttribute)).toBe("keep");
    expect(decideSafeUrlAttribute("src", "asset://localhost/x.png", decodeAttribute)).toBe("keep");
    expect(decideSafeUrlAttribute("src", "//evil.example/x.png", decodeAttribute)).toBe("drop");
    expect(decideSafeUrlAttribute("src", "javascript:alert(1)", decodeAttribute)).toBe("drop");
  });

  it("非 URL 属性一律保留（属性取舍由白名单表决定）", () => {
    expect(decideSafeUrlAttribute("title", "javascript:alert(1)", decodeAttribute)).toBe("keep");
  });
});
