/**
 * @file table-html-extract.test.ts
 * @description 纯 HTML 表格静态网格提取回归：不依赖 DOM、忽略脚本/样式、合并格拒绝标记。
 */
import { describe, expect, it } from "vitest";
import { extractHtmlTableGrid } from "../../src/wysiwyg/widgets/table/html-table-extract.ts";

describe("extractHtmlTableGrid（纯字符串 HTML 表格静态提取）", () => {
  it("提取 thead/tbody 文本网格：实体解码、br 换行、嵌套行内标签与属性引号内的 >", () => {
    const html = `
      <!-- 外部注释不进入单元格 -->
      <table data-note="a > b" onclick="window.__pwned = 1">
        <thead>
          <tr><th title="H > 1">H&amp;1</th><th>H2</th></tr>
        </thead>
        <tbody>
          <tr><td><span>甲</span><br>乙</td><td>a&nbsp;b</td></tr>
          <tr><td>  &lt;literal&gt;  </td><td><b>A</b> <i>B</i></td></tr>
        </tbody>
      </table>`;
    expect(extractHtmlTableGrid(html)).toEqual({
      kind: "grid",
      rows: [
        ["H&1", "H2"],
        ["甲\n乙", "a\u00a0b"],
        ["<literal>", "A B"],
      ],
    });
  });

  it("大写标签、无引号属性与自闭合 br 正常提取", () => {
    const html = "<TABLE><TR><TD COLSPAN=1>A<BR/>B</TD><TD>C</TD></TR></TABLE>";
    expect(extractHtmlTableGrid(html)).toEqual({
      kind: "grid",
      rows: [["A\nB", "C"]],
    });
  });

  it("属性值/其它属性名中的 colspan=、rowspan= 不误判为合并格", () => {
    const html = `<table><tr>
      <td title="a colspan=2" data-rowspan="2" style="x:colspan=2">A</td>
      <td data-colspan="3" title='rowspan=2'>B</td>
    </tr></table>`;
    expect(extractHtmlTableGrid(html)).toEqual({
      kind: "grid",
      rows: [["A", "B"]],
    });
  });

  it("文本中的 <数字> 不当作标签吞掉后续单元格", () => {
    const html = "<table><tr><td>5<3 and 7>2</td><td>B</td></tr></table>";
    expect(extractHtmlTableGrid(html)).toEqual({
      kind: "grid",
      rows: [["5<3 and 7>2", "B"]],
    });
  });

  it("textarea / xmp 原始文本内容不参与表格结构或单元格文本", () => {
    const html = `<table><tr>
      <td>前<textarea><table><tr><td>fake</td></tr></table></textarea>后</td>
      <td>A<xmp><td>fake</td></xmp>B</td>
    </tr></table>`;
    expect(extractHtmlTableGrid(html)).toEqual({
      kind: "grid",
      rows: [["前后", "AB"]],
    });
  });

  it("colspan / rowspan != 1 标记为 merged（含 0 与非数字）", () => {
    for (const attr of ['colspan="2"', "colspan=3", 'rowspan="2"', "rowspan='0'", "colspan=abc"]) {
      const html = `<table><tr><td ${attr}>合并</td><td>B</td></tr></table>`;
      expect(extractHtmlTableGrid(html)).toEqual({ kind: "merged" });
    }
  });

  it("脚本/样式/模板内容整体忽略，图片与事件属性不产生资源或脚本执行", () => {
    const html = `<table><tr>
      <td>安全<script>window.__pwned = "script";</script><style>.x{background:url(http://invalid.test/a.png)}</style></td>
      <td><img src="http://invalid.test/pixel.png" onerror="window.__pwned='img'"><template>不显示</template>文本</td>
    </tr></table>`;
    const result = extractHtmlTableGrid(html);
    expect(result).toEqual({ kind: "grid", rows: [["安全", "文本"]] });
    expect(JSON.stringify(result)).not.toContain("invalid.test");
    expect((globalThis as { __pwned?: unknown }).__pwned).toBeUndefined();
  });

  it("没有表格/空表格/无单元格时返回 none；嵌套表文本并入外层单元格", () => {
    expect(extractHtmlTableGrid("<p>not a table</p>")).toEqual({ kind: "none" });
    expect(extractHtmlTableGrid("<table><tr></tr></table>")).toEqual({ kind: "none" });
    expect(extractHtmlTableGrid("")).toEqual({ kind: "none" });
    expect(
      extractHtmlTableGrid(
        "<table><tr><td>外<table><tr><td>内</td></tr></table>尾</td><td>B</td></tr></table>",
      ),
    ).toEqual({
      kind: "grid",
      rows: [["外内尾", "B"]],
    });
  });

  it("畸形输入不抛异常（未闭合标签/引号按安全文本或忽略处理）", () => {
    expect(() => extractHtmlTableGrid("<table><tr><td title='unclosed>abc")).not.toThrow();
    expect(extractHtmlTableGrid("<table><tr><td>A</td></tr>")).toEqual({
      kind: "grid",
      rows: [["A"]],
    });
  });
});
