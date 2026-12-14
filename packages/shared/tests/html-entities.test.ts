/**
 * @file html-entities.test.ts
 * @description `@md-editor/shared/html-entities` 的 CommonMark 实体解码契约。
 */
import { describe, expect, it } from "vitest";
import { decodeHtmlAttributeValue, decodeMarkdownEntities } from "../src/html-entities.ts";

describe("decodeMarkdownEntities（CommonMark §2.5）", () => {
  it("命名实体按 HTML5 表解码（含长名与组合字符）", () => {
    expect(decodeMarkdownEntities("&nbsp; &amp; &copy; &AElig; &Dcaron;")).toBe("\u00a0 & © Æ Ď");
    expect(decodeMarkdownEntities("&frac34; &HilbertSpace; &DifferentialD;")).toBe("¾ ℋ ⅆ");
    expect(decodeMarkdownEntities("&ClockwiseContourIntegral; &ngE;")).toBe("∲ ≧̸");
  });

  it("十进制最多 7 位、十六进制最多 6 位（大小写 X 均可）", () => {
    expect(decodeMarkdownEntities("&#35; &#1234; &#992;")).toBe("# Ӓ Ϡ");
    expect(decodeMarkdownEntities("&#X22; &#XD06; &#xcab;")).toBe('" ആ ಫ');
  });

  it("`&#0;` 映射为 U+FFFD（规范示例 26）", () => {
    expect(decodeMarkdownEntities("&#0;")).toBe("\uFFFD");
  });

  it("无分号 / 缺数字 / 位数超限 / 未知实体保持字面（规范示例 28–30）", () => {
    const source = "&nbsp &x; &#; &#x;\n&#87654321;\n&#abcdef0;\n&ThisIsNotDefined; &hi?;\n&copy";
    expect(decodeMarkdownEntities(source)).toBe(source);
    expect(decodeMarkdownEntities("&MadeUpEntity;")).toBe("&MadeUpEntity;");
  });

  it("每个引用只解一次：`&amp;amp;` → `&amp;`", () => {
    expect(decodeMarkdownEntities("&amp;amp;")).toBe("&amp;");
  });

  it("没有 `&` 时原样返回（快路径不改变文本）", () => {
    expect(decodeMarkdownEntities("plain text 中文")).toBe("plain text 中文");
    expect(decodeMarkdownEntities("")).toBe("");
  });
});

describe("decodeHtmlAttributeValue（浏览器属性语义）", () => {
  it("数字引用可不带分号（属性值与 CommonMark 不同）", () => {
    expect(decodeHtmlAttributeValue("&#106avascript:alert(1)")).toBe("javascript:alert(1)");
    expect(decodeHtmlAttributeValue("&#106;avascript:alert(1)")).toBe("javascript:alert(1)");
    expect(decodeHtmlAttributeValue("&#x6a;avascript:")).toBe("javascript:");
  });

  it("遗留命名引用按 HTML 属性规则处理", () => {
    expect(decodeHtmlAttributeValue("&ouml;&ouml;.html")).toBe("öö.html");
    expect(decodeHtmlAttributeValue("a&amp;b")).toBe("a&b");
    expect(decodeHtmlAttributeValue("A & B")).toBe("A & B");
  });
});
