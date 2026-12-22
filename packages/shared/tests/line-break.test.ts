import { describe, expect, it } from "vitest";

import { isLineBreakHtmlTag, matchLineBreakHtmlTagPrefix } from "../src/internals.ts";

describe("isLineBreakHtmlTag（shared /internals 入口导出）", () => {
  const accepted = [
    "<br>",
    "<BR>",
    "<Br>",
    "<bR>",
    "<br/>",
    "<br />",
    "<br  />",
    "<br\t/>",
    "<br >",
    "<br\n>",
    '<br class="x">',
    '<br title="a>b">',
    "<br title='<br>'>",
    "<br data-x=1 disabled>",
    '<br\nclass="x">',
    "<br title=/x>",
    "<br a=b/c>",
    '<br a="b/c">',
    "<br a=1/>",
    "<br a=1 />",
    "<br _x=1>",
    "<br :x=1>",
    "<br data-x.y_z=1>",
    '<br onclick="alert(1)" style="color:red">',
  ];

  it.each(accepted)("接受合法换行标签 %j", (raw) => {
    expect(isLineBreakHtmlTag(raw)).toBe(true);
  });

  const rejected = [
    "",
    " ",
    "br",
    "</br>",
    "</BR>",
    "<brx>",
    "<br-x>",
    "<br_x>",
    '<br/ class="x">',
    "<br\\>",
    "<br / >",
    "<br/ >",
    "<br/x>",
    "<br /x=1>",
    "<br =x>",
    "<br a= >",
    "<br a=>",
    "<br 1a=x>",
    "<br -a=x>",
    "<br .a=x>",
    "<br <a=x>",
    "<br <>",
    "<br <b>",
    "<br a=1 <b>",
    "<br 乙",
    "<br",
    "<br >乙",
    "<br>foo",
    "foo<br>",
    "甲<br>乙",
    " <br>",
    "<br> ",
    "<br>\r\n",
    "<b>",
    "<em>",
    "<hr>",
    "<div>",
    '<span title="<br>">',
    "<!-- <br> -->",
    "&lt;br&gt;",
    "&#60;br&#62;",
  ];

  it.each(rejected)("拒绝非换行标签 %j", (raw) => {
    expect(isLineBreakHtmlTag(raw)).toBe(false);
  });

  it("不因超长未闭合属性串产生回溯爆炸", () => {
    const hostile = `<br ${" ".repeat(200_000)}`;
    expect(isLineBreakHtmlTag(hostile)).toBe(false);
    const closed = `<br ${"a".repeat(200_000)}>`;
    expect(isLineBreakHtmlTag(closed)).toBe(true);
  });
});

describe("matchLineBreakHtmlTagPrefix（前缀匹配，允许尾随正文）", () => {
  it("只读取第一个完整标签，返回原样切片", () => {
    expect(matchLineBreakHtmlTagPrefix("<br>")).toBe("<br>");
    expect(matchLineBreakHtmlTagPrefix("<br>甲")).toBe("<br>");
    expect(matchLineBreakHtmlTagPrefix("<br>  多行\n正文")).toBe("<br>");
  });

  it("多个标签时只取第一个，不吞后文", () => {
    expect(matchLineBreakHtmlTagPrefix("<br><br>甲")).toBe("<br>");
    expect(matchLineBreakHtmlTagPrefix("<br /><br />")).toBe("<br />");
    expect(matchLineBreakHtmlTagPrefix("<BR>甲<br>乙")).toBe("<BR>");
  });

  it("保留大小写、空白、斜杠与属性原文", () => {
    expect(matchLineBreakHtmlTagPrefix("<BR />甲")).toBe("<BR />");
    expect(matchLineBreakHtmlTagPrefix("<Br\t/>甲")).toBe("<Br\t/>");
    expect(matchLineBreakHtmlTagPrefix('<br title="x">字')).toBe('<br title="x">');
    expect(matchLineBreakHtmlTagPrefix("<br class=a b='c'>字")).toBe("<br class=a b='c'>");
    expect(matchLineBreakHtmlTagPrefix('<br\nclass="x">字')).toBe('<br\nclass="x">');
    // 属性值里的 `>` 不能被当作标签结束
    expect(matchLineBreakHtmlTagPrefix('<br title="a>b">字')).toBe('<br title="a>b">');
    expect(matchLineBreakHtmlTagPrefix("<br title='a>b'>字")).toBe("<br title='a>b'>");
    expect(matchLineBreakHtmlTagPrefix("<br a=b/c>字")).toBe("<br a=b/c>");
  });

  it("与 isLineBreakHtmlTag 共用同一语法：精确匹配时两者一致", () => {
    for (const tag of ["<br>", "<BR>", "<br/>", "<br />", "<br\t/>", '<br title="x">']) {
      expect(matchLineBreakHtmlTagPrefix(tag)).toBe(tag);
      expect(isLineBreakHtmlTag(tag)).toBe(true);
    }
    // 有尾随正文时前缀命中，但精确契约仍为 false
    for (const text of ["<br>甲", '<br title="x">字', "<br><br>"]) {
      expect(matchLineBreakHtmlTagPrefix(text)).not.toBeNull();
      expect(isLineBreakHtmlTag(text)).toBe(false);
    }
  });

  it("非法写法返回 null，且不截断吞掉后文", () => {
    const rejected = [
      "",
      " ",
      "甲<br>",
      "</br>甲",
      "<brx>甲",
      "<br-x>甲",
      "<br / >甲",
      "<br/ >甲",
      "<br =x>甲",
      "<br/x>甲",
      '<br a="x',
      "<br",
      "<br 乙",
      "<!-- <br> -->甲",
      "&lt;br&gt;甲",
      '<span title="<br>">甲',
    ];
    for (const raw of rejected) {
      expect(matchLineBreakHtmlTagPrefix(raw)).toBeNull();
    }
  });

  it("长文本与超长未闭合输入保持线性", () => {
    const longTail = `<br title="x">${"字".repeat(200_000)}`;
    expect(matchLineBreakHtmlTagPrefix(longTail)).toBe('<br title="x">');

    const hostile = `<br ${"a".repeat(200_000)}`;
    expect(matchLineBreakHtmlTagPrefix(hostile)).toBeNull();

    const manyTags = "<br>".repeat(50_000);
    expect(matchLineBreakHtmlTagPrefix(manyTags)).toBe("<br>");
  });
});
