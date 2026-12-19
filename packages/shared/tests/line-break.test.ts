import { describe, expect, it } from "vitest";

import { isLineBreakHtmlTag } from "../src/index.ts";

describe("isLineBreakHtmlTag（shared 主入口导出）", () => {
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
