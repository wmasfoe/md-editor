/**
 * @file mdx-void-break.test.ts
 * @description 合法非自闭合换行标签（`<br>`）与 MDX 整文解析的有界重试契约。
 *
 * 背景：MDX 的 JSX 文法要求标签闭合，而 CommonMark 允许 `<br>` 不写自闭合斜杠。
 * 「甲<br>乙」会让 `parser.fromMarkdown` 整篇抛错，把同文档里本来合法的 `<Callout/>`
 * 一起退化成源码。这里锁定修复后的边界：只容忍**已确认是换行**的 void 标签，
 * 其余语法错误继续 fail-closed，且绝不误消费属性、代码、转义、实体与非法标签。
 */

import { preloadOptionalModules } from "../../src/module-loader.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { parseMdxJsxElements, type MdxJsxElement } from "../../src/markdown/mdx-parse.ts";
import { collectMdxCandidateRanges } from "../../src/markdown/extractors/mdx.ts";
import {
  collectVoidLineBreakRanges,
  neutralizeVoidLineBreaks,
} from "../../src/markdown/mdx-void-break.ts";

function names(elements: readonly MdxJsxElement[]): readonly string[] {
  return elements.map((element) => element.name);
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("collectVoidLineBreakRanges / neutralizeVoidLineBreaks", () => {
  it("只收集合法 void 换行标签，跳过配对的 <Br>…</Br> 开标签", () => {
    const source = "<Br>正文</Br>\n\n甲<br>乙\n\n<BR />";
    const ranges = collectVoidLineBreakRanges(source);
    expect(ranges.map((range) => source.slice(range.from, range.to))).toEqual(["<br>", "<BR />"]);
  });

  it("中和后长度、行结构、行首容器前缀完全保持", () => {
    const source = '> 甲<Br\n> title="a>b">乙\n\n<Callout/>';
    const ranges = collectVoidLineBreakRanges(source);
    const neutralized = neutralizeVoidLineBreaks(source, ranges);
    expect(neutralized).toHaveLength(source.length);
    expect(neutralized.split("\n")).toHaveLength(source.split("\n").length);
    // 引用前缀与换行原样保留，标签本体被替换成非语法字符。
    expect(neutralized.split("\n")[1]).toBe("> xxxxxxxxxxxx乙");
    expect(neutralized.includes("<Br")).toBe(false);
  });

  it("CRLF 的 \\r 与 \\n 都保留，偏移不受影响", () => {
    const source = "甲<br>乙\r\n\r\n<Callout/>";
    const neutralized = neutralizeVoidLineBreaks(source, collectVoidLineBreakRanges(source));
    expect(neutralized).toHaveLength(source.length);
    expect(neutralized).toBe("甲xxxx乙\r\n\r\n<Callout/>");
  });

  it("空范围时原样返回同一字符串，不做任何改写", () => {
    const source = "甲<brx>乙";
    expect(neutralizeVoidLineBreaks(source, collectVoidLineBreakRanges(source))).toBe(source);
  });

  it("属性值内部的 <br> 字样不产生独立范围（Lezer 不为其产出节点）", () => {
    const source = '<Card title="<br>" />\n\n甲<br>乙';
    const ranges = collectVoidLineBreakRanges(source);
    expect(ranges.map((range) => source.slice(range.from, range.to))).toEqual(["<br>"]);
  });
});

describe("整文解析的 void 换行有界重试", () => {
  const recoverable: readonly (readonly [string, string, readonly string[]])[] = [
    ["行内非自闭合 br 后跟组件", "甲<br>乙\n\n<Callout/>\n\n收尾", ["Callout"]],
    ["带属性 br（属性值含 >）", '甲<br title="a>b">乙\n\n<Callout/>', ["Callout"]],
    ["大写 BR 与 emoji 属性", '甲🚀<BR title="🚀">乙\n\n<Callout/>', ["Callout"]],
    ["同行两个 br", "甲<br>乙<BR />丙\n\n<Callout/>", ["Callout"]],
    ["CRLF 换行文档", "甲<br>乙\r\n\r\n<Callout/>", ["Callout"]],
    ["独占一行的 br（HTMLBlock）", "<br>\n\n<Callout/>", ["Callout"]],
    ["br 引导的 HTMLBlock 后跟正文", "<br>\n乙\n\n<Callout/>", ["Callout"]],
    ["表格单元格内的 br", "| a |\n| --- |\n| 甲<br>乙 |\n\n<Callout/>", ["Callout"]],
    ["列表项内的 br", "- 甲<br>乙\n\n<Callout/>", ["Callout"]],
    ["引用块内的 br", "> 甲<br>乙\n\n<Callout/>", ["Callout"]],
    ["跨行 br 与引用续行前缀", '> 甲<Br\n> title="a>b">乙\n\n<Callout/>', ["Callout"]],
    ["成对 Br 与未闭合 br 共存", "<Br>正文</Br>\n\n甲<br>乙\n\n<Callout/>", ["Br", "Callout"]],
    ["未闭合 br 在前、成对 Br 在后", "甲<br>乙\n\n<Br>正文</Br>\n\n<Callout/>", ["Br", "Callout"]],
    ["组件内 br", "<Callout>甲<br>乙</Callout>\n\n<Card/>", ["Callout", "Card"]],
    ["跨行组件内 br", "<Card>\n\n甲<br>乙\n\n</Card>\n\n<Callout/>", ["Card", "Callout"]],
    ["属性含 <br> 字样的组件", '<Card title="<br>" />\n\n甲<br>乙', ["Card"]],
  ];

  it.each(recoverable)("%s", (_name, source, expected) => {
    expect(names(parseMdxJsxElements(source))).toEqual(expected);
  });

  it("重试结果的 position 仍指向原始源码，children 取原文而非占位字符", () => {
    const source = "甲<br>乙\n\n<Callout>正文 <Card/></Callout>";
    const elements = parseMdxJsxElements(source);
    expect(names(elements)).toEqual(["Callout", "Card"]);
    const callout = elements[0];
    expect(callout?.from).toBe(source.indexOf("<Callout>"));
    expect(callout?.to).toBe(source.length);
    expect(source.slice(callout?.childrenFrom ?? 0, callout?.childrenTo ?? 0)).toContain("正文");
    expect(source.slice(elements[1]?.from ?? 0, elements[1]?.to ?? 0)).toBe("<Card/>");
  });

  const stillFailClosed: readonly (readonly [string, string])[] = [
    ["未闭合组件与 br 共存", "甲<br>乙\n\n<Callout>"],
    ["标签不匹配与 br 共存", "甲<br>乙\n\n<Card>错</Other>"],
    ["表达式属性与 br 共存", "甲<br>乙\n\n<Callout title={1+1}>x</Callout>"],
    ["标签不完整与 br 共存", "甲<br>乙\n\n<Card"],
    ["非法属性与 br 共存", "甲<br>乙\n\n<Card key= />"],
    ["更长标签名 brx 不被当作换行", "甲<brx>乙\n\n<Callout/>"],
    ["闭合写法 </br> 不被当作换行", "甲</br>乙\n\n<Callout/>"],
    ["畸形属性 br foo= 不被当作换行", "甲<br foo=>乙\n\n<Callout/>"],
    ["畸形属性 br =x 不被当作换行", "甲<br =x>乙\n\n<Callout/>"],
    ["嵌套 Br 未闭合仍失败", "<Br>甲<br>乙</Br>\n\n<Callout/>"],
  ];

  it.each(stillFailClosed)("%s", (_name, source) => {
    expect(parseMdxJsxElements(source)).toEqual([]);
  });

  it("转义、行内代码、围栏与实体里的 br 不参与中和也不报错", () => {
    const sources = [
      "甲\\<br>乙\n\n<Callout/>",
      "`甲<br>乙`\n\n<Callout/>",
      "~~~\n甲<br>乙\n~~~\n\n<Callout/>",
      "甲&lt;br&gt;乙\n\n<Callout/>",
    ];
    for (const source of sources) {
      expect(names(parseMdxJsxElements(source))).toEqual(["Callout"]);
      expect(collectVoidLineBreakRanges(source)).toEqual([]);
    }
  });
});

describe("MDX 候选预筛仍然不因 br 触发整文解析", () => {
  it.each(["甲<BR>乙", "甲<br>乙", "<Br/>", "甲<br />乙"])("%s 不产生 MDX 候选", (source) => {
    expect(collectMdxCandidateRanges(source)).toEqual([]);
  });

  it("真正的大写组件仍然产生候选", () => {
    const source = "甲<br>乙\n\n<Callout/>";
    const candidates = collectMdxCandidateRanges(source);
    expect(candidates.map((range) => source.slice(range.from, range.to))).toEqual(["<"]);
  });
});
