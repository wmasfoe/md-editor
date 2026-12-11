import { describe, expect, it } from "vitest";
import { renderStaticHtml } from "../src/index.ts";

/** 正文里 `<p>` 的内部 HTML（忽略属性）。 */
function paragraphHtml(markdown: string): string {
  const { html } = renderStaticHtml(markdown);
  const match = /<p[^>]*>([\s\S]*?)<\/p>/u.exec(html);
  return match?.[1] ?? "";
}

describe("CommonMark 硬换行的静态导出", () => {
  it("反斜杠 + 换行导出为 <br />", () => {
    expect(paragraphHtml("甲\\\n乙")).toBe("甲<br />乙");
  });

  it("行尾两个空格 + 换行导出为 <br />（既有 CommonMark 写法）", () => {
    expect(paragraphHtml("甲  \n乙")).toBe("甲<br />乙");
  });

  it("单换行（软换行）保持既有导出行为：渲染成空格", () => {
    expect(paragraphHtml("甲\n乙")).toBe("甲\n乙");
  });

  it("反斜杠硬换行在引用与列表内同样导出 <br />", () => {
    const { html } = renderStaticHtml("> 甲\\\n> 乙");
    expect(html).toContain("<br />");
    const list = renderStaticHtml("- 甲\\\n  乙").html;
    expect(list).toContain("<br />");
  });
});
