import { describe, expect, it } from "vitest";

import { decodeCharacterReferences } from "../src/parser/character-references.ts";

describe("decodeCharacterReferences（CommonMark 6.2 字符引用）", () => {
  it("命名引用：规范示例 25", () => {
    expect(
      decodeCharacterReferences(
        "&nbsp; &amp; &copy; &AElig; &Dcaron;\n&frac34; &HilbertSpace; &DifferentialD;\n&ClockwiseContourIntegral; &ngE;",
      ),
    ).toBe(
      "&nbsp;\u00a0 \u0026 \u00a9 \u00c6 \u010e\n\u00be \u210b \u2146\n\u2232 \u2267\u0338".replace(
        "&nbsp;",
        "",
      ),
    );
  });

  it("十进制数字引用：规范示例 26（含 U+0000 回退）", () => {
    expect(decodeCharacterReferences("&#35; &#1234; &#992; &#0;")).toBe("# \u04d2 \u03e0 \ufffd");
  });

  it("十六进制数字引用：规范示例 27（大小写 X 均可）", () => {
    expect(decodeCharacterReferences("&#X22; &#XD06; &#xcab;")).toBe('" \u0d06 \u0cab');
  });

  it("非实体：规范示例 28 全部保持字面量", () => {
    expect(decodeCharacterReferences("&nbsp &x; &#; &#x;")).toBe("&nbsp &x; &#; &#x;");
    expect(decodeCharacterReferences("&#87654321;")).toBe("&#87654321;");
    expect(decodeCharacterReferences("&#abcdef0;")).toBe("&#abcdef0;");
    expect(decodeCharacterReferences("&ThisIsNotDefined; &hi?;")).toBe("&ThisIsNotDefined; &hi?;");
  });

  it("缺少分号的命名引用不解码：规范示例 29", () => {
    expect(decodeCharacterReferences("&copy")).toBe("&copy");
    expect(decodeCharacterReferences("&copy text")).toBe("&copy text");
  });

  it("不在 HTML5 表中的名称不解码：规范示例 30", () => {
    expect(decodeCharacterReferences("&MadeUpEntity;")).toBe("&MadeUpEntity;");
  });

  it("嵌套与转义：只解码一次，&amp;lt; 得到 &lt; 而不是 <", () => {
    expect(decodeCharacterReferences("&amp;lt;")).toBe("&lt;");
    expect(decodeCharacterReferences("&lt;amp;")).toBe("<amp;");
    expect(decodeCharacterReferences("&amp;lt;br&amp;gt;")).toBe("&lt;br&gt;");
    expect(decodeCharacterReferences("&lt;br&gt;")).toBe("<br>");
    // 双重解码会变成 `<`，这里必须停在文本层
    expect(decodeCharacterReferences(decodeCharacterReferences("&amp;lt;"))).toBe("<");
  });

  it("数字引用越界、代理项与 0 一律回退 U+FFFD", () => {
    expect(decodeCharacterReferences("&#x110000;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#1114112;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#xD800;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#xDFFF;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#55296;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#0;")).toBe("\ufffd");
    expect(decodeCharacterReferences("&#x0;")).toBe("\ufffd");
  });

  it("合法边界：最大码位与常规 emoji 正常解码", () => {
    expect(decodeCharacterReferences("&#x10FFFF;")).toBe("\u{10ffff}");
    expect(decodeCharacterReferences("&#x1F600;")).toBe("\u{1f600}");
    expect(decodeCharacterReferences("&#128512;")).toBe("\u{1f600}");
  });

  it("长度超限不解码（十进制 8 位、十六进制 7 位、名称 33 位）", () => {
    expect(decodeCharacterReferences("&#12345678;")).toBe("&#12345678;");
    expect(decodeCharacterReferences("&#x1234567;")).toBe("&#x1234567;");
    expect(decodeCharacterReferences(`&${"a".repeat(33)};`)).toBe(`&${"a".repeat(33)};`);
  });

  it("原型链名称不解码（不读取原型）", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(decodeCharacterReferences(`&${name};`)).toBe(`&${name};`);
    }
  });

  it("大小写敏感的命名引用：&AMP; 合法，&Amp; 不是 HTML5 名称", () => {
    expect(decodeCharacterReferences("&AMP;")).toBe("&");
    expect(decodeCharacterReferences("&Amp;")).toBe("&Amp;");
    expect(decodeCharacterReferences("&NotEqualTilde;")).toBe("\u2242\u0338");
  });

  it("裸 & 与不含引用的文本原样返回", () => {
    expect(decodeCharacterReferences("a & b")).toBe("a & b");
    expect(decodeCharacterReferences("&")).toBe("&");
    expect(decodeCharacterReferences("&&amp;")).toBe("&&");
    expect(decodeCharacterReferences("")).toBe("");
    expect(decodeCharacterReferences("no ampersand")).toBe("no ampersand");
  });

  it("对超长畸形输入保持线性（不回溯、不爆栈）", () => {
    const manyAmpersands = "&".repeat(200_000);
    const longName = `&${"a".repeat(100_000)};`;
    const started = Date.now();
    expect(decodeCharacterReferences(manyAmpersands).length).toBe(200_000);
    expect(decodeCharacterReferences(longName)).toBe(longName);
    // 线性实现应在毫秒级完成，这里给足余量避免环境抖动
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
