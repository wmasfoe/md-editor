import { describe, expect, it } from "vitest";
import {
  inlineBrMarkdownFragment,
  markdownFragmentHardBreaksSurvive,
  markdownHardBreakFragmentPlainText,
  markdownHardBreakPlainText,
  markdownLinewiseHardBreakPlainText,
  portableMarkdownFragment,
} from "../../src/markdown/line-break-plain.ts";

describe("hard break plain text conversion", () => {
  it("maps a legal line-break tag that itself spans lines to one newline", () => {
    // 标签自身跨行（属性/空白跨行），含引用、列表续行前缀与链接文字。
    for (const doc of [
      "甲<BR\n />乙",
      "甲<Br\n  title='test'/>乙",
      "甲<br title='a\nb'>乙",
      "甲<br title=\n 'test'>乙",
      "甲<br\n title='a>b'\n />乙",
      '> 甲<br\n>   title="test">乙',
      '- 甲<br\n  title="test">乙',
      "[甲<br\n  />乙](./n)",
    ]) {
      const plain = markdownHardBreakPlainText(doc);
      expect(plain.split("\n").length - 1).toBe(1);
      expect(plain).not.toContain("<");
    }
    expect(markdownHardBreakPlainText("[甲<br\n  />乙](./n)")).toBe("[甲\n乙](./n)");
  });

  it("leaves unfinished or block-breaking tag shapes as source", () => {
    // tagLF 负例（第二行 `>` 开新引用）、普通软换行、未闭合标签、代码与空行断块。
    for (const doc of ["甲<br\n>乙", "甲<br\n乙", "甲<br\n\n乙", "甲`<br`\n乙", "甲\\<br\n>乙"]) {
      expect(markdownHardBreakPlainText(doc)).toBe(doc);
    }
  });

  it("maps semantic hard breaks to real newlines and keeps other source intact", () => {
    expect(markdownHardBreakPlainText("甲\\\n乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲  \n乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲    \n乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲<br>乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲<BR />乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText('甲<br title="a>b">乙')).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲<br><br />乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲<br>\n乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲\n<br>\n乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲<br>  \n乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲\\\n<bR />乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲\\\n<br>\n乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲<br>\n<br>\n乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲<br>\n<br>乙")).toBe("甲\n\n乙");
    expect(markdownHardBreakPlainText("甲\n\n<br>\n乙")).toBe("甲\n\n\n乙");
    // 行尾 `<br>` 后紧跟空行/新块起始：标签自己产出一个换行，不吞后续物理换行。
    expect(markdownHardBreakPlainText("a<br>\n\nc")).toBe("a\n\n\nc");
    expect(markdownHardBreakPlainText("a<br>\n# H")).toBe("a\n\n# H");
    expect(markdownHardBreakPlainText("a<br>\n- item")).toBe("a\n\n- item");
    expect(markdownHardBreakPlainText("a<br>\n> q")).toBe("a\n\n> q");
    expect(markdownHardBreakPlainText("a<br>\n```\nx\n```")).toBe("a\n\n```\nx\n```");
    expect(markdownHardBreakPlainText("a<br>\n---")).toBe("a\n\n---");
    expect(markdownHardBreakPlainText("a<br>\n| A | B |\n| --- | --- |")).toBe(
      "a\n\n| A | B |\n| --- | --- |",
    );
    // 同段软换行续行仍合并为一次断行。
    expect(markdownHardBreakPlainText("a<br>\n丙")).toBe("a\n丙");
    // 空行后独占一行的 `<br>`：保留分隔空行，文末标签自产一个换行。
    expect(markdownHardBreakPlainText("a\n\n<br>")).toBe("a\n\n\n");
    expect(markdownHardBreakPlainText("a\n\n<br>\n\nc")).toBe("a\n\n\n\nc");
    // 旧文档里的空格是合法正文字符，纯文本必须保留。
    expect(markdownHardBreakPlainText("a\\ <br>b")).toBe("a\\ \nb");
    expect(markdownHardBreakPlainText("a\\ \\b")).toBe("a\\ \\b");
    expect(markdownHardBreakPlainText("a\\ \\\nb")).toBe("a\\ \nb");
    expect(markdownHardBreakPlainText("甲<BR/>乙\\\n丙  \n丁")).toBe("甲\n乙\n丙\n丁");
    expect(markdownHardBreakPlainText("> 甲\\\n> 乙")).toBe("> 甲\n乙");
    expect(markdownHardBreakPlainText("甲\\\n     乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("甲  \n \t 乙")).toBe("甲\n乙");
    expect(markdownHardBreakPlainText("> 甲\\\n>    乙")).toBe("> 甲\n乙");
    expect(markdownHardBreakPlainText("- 甲\\\n     乙")).toBe("- 甲\n乙");
    expect(markdownHardBreakPlainText("*甲\\\n  乙*")).toBe("*甲\n乙*");
    expect(markdownHardBreakPlainText("甲\\\n\u3000乙")).toBe("甲\n\u3000乙");
    expect(markdownHardBreakPlainText("甲\\\n&#32;乙")).toBe("甲\n&#32;乙");
    expect(markdownHardBreakPlainText("甲<br>\n    乙")).toBe("甲\n    乙");
    expect(markdownHardBreakPlainText("甲\n    乙")).toBe("甲\n    乙");
  });

  it("keeps literal markers before a standalone tag outside an ended container", () => {
    expect(markdownHardBreakPlainText("- 甲\\\n<br>")).toBe("- 甲\\");
    expect(markdownHardBreakPlainText("- 甲  \n<br>")).toBe("- 甲  ");
    expect(markdownHardBreakPlainText("> 甲\\\n<br>")).toBe("> 甲\\");
    expect(markdownHardBreakPlainText("> - 甲\\\n> <br>")).toBe("> - 甲\\");
    expect(markdownHardBreakPlainText("- > 甲\\\n  <br>")).toBe("- > 甲\\");
    expect(markdownHardBreakPlainText("- 甲\\\n  <br>")).toBe("- 甲\n\n");
    expect(markdownHardBreakPlainText("> 甲\\\n> <br>")).toBe("> 甲\n\n");
    expect(markdownHardBreakPlainText("> - 甲\\\n>   <br>")).toBe("> - 甲\n\n");
    expect(markdownHardBreakPlainText("- 甲\\\n<br>乙")).toBe("- 甲\n\n乙");
    expect(markdownHardBreakPlainText("- 甲\\\n<br><br>")).toBe("- 甲\n\n\n");
    expect(markdownHardBreakPlainText("甲\\\n<br>")).toBe("甲\n\n");
  });

  it("keeps ASCII spaces around break tags as literal plain text", () => {
    const BS = "\\";
    expect(markdownHardBreakPlainText(`甲${BS} <br>乙`)).toBe(`甲${BS} \n乙`);
    expect(markdownHardBreakPlainText(`甲${BS} <BR />乙`)).toBe(`甲${BS} \n乙`);
    expect(markdownHardBreakPlainText(`甲${BS} ${BS}\n乙`)).toBe(`甲${BS} \n乙`);
    expect(markdownHardBreakPlainText(`甲${BS} <br>\n乙`)).toBe(`甲${BS} \n乙`);
    expect(markdownHardBreakPlainText(`[甲${BS} <br>](url)`)).toBe(`[甲${BS} \n](url)`);
    expect(markdownHardBreakPlainText(`甲C:${BS} <br\n/>乙`)).toBe(`甲C:${BS} \n乙`);
  });

  it("hides the paired backslash next to break markers (same rule as table cells)", () => {
    // 标记左侧偶数个（≥2）连续反斜杠时，末尾 1 个是配对转义反斜杠，属于换行源码跨度：
    // 纯文本复制必须把它一起替换成换行，否则复制结果比屏幕可见文本多一个反斜杠。
    const BS = "\\";
    const LF = "\n";
    // 合法 `<br>`（同行内、行尾、文末）
    expect(markdownHardBreakPlainText(`C:${BS}${BS}<br>`)).toBe(`C:${BS}${LF}`);
    expect(markdownHardBreakPlainText(`C:${BS}${BS}<br>乙`)).toBe(`C:${BS}${LF}乙`);
    expect(markdownHardBreakPlainText(`C:${BS}${BS}<BR />`)).toBe(`C:${BS}${LF}`);
    expect(markdownHardBreakPlainText(`C:${BS}${BS}${BS}${BS}<br>乙`)).toBe(
      `C:${BS}${BS}${BS}${LF}乙`,
    );
    // 反斜杠硬换行（`\` + LF）：只吞掉紧贴标记的最后 1 个反斜杠。
    expect(markdownHardBreakPlainText(`C:${BS}${BS}${BS}${LF}b`)).toBe(`C:${BS}${LF}b`);
    expect(markdownHardBreakPlainText(`C:${BS}${BS}${BS}${BS}${BS}${LF}b`)).toBe(
      `C:${BS}${BS}${BS}${LF}b`,
    );
    // 行尾标签 + 物理换行（非文末）。
    expect(markdownHardBreakPlainText(`C:${BS}${BS}<br>${LF}乙`)).toBe(`C:${BS}${LF}乙`);
    // 容器内同样适用。
    expect(markdownHardBreakPlainText(`> C:${BS}${BS}<br>乙`)).toBe(`> C:${BS}${LF}乙`);
    expect(markdownHardBreakPlainText(`- C:${BS}${BS}${BS}${LF}b`)).toBe(`- C:${BS}${LF}b`);
    // 奇数个反斜杠会把标记转义掉：不构成换行，全部保持原文。
    for (const source of [
      `C:${BS}<br>乙`,
      `C:${BS}${BS}${BS}<br>乙`,
      "C:`" + BS + BS + "<br>`乙",
    ]) {
      expect(markdownHardBreakPlainText(source)).toBe(source);
    }
  });

  it("leaves literal escapes, code, soft breaks and literal slashes unchanged", () => {
    for (const source of [
      "甲\\乙",
      "甲\\\\\n乙",
      "甲\\\n",
      "甲\n乙",
      "`甲<br>乙`",
      "```\n甲<br>乙\n```",
      "甲\\<br>乙",
      "甲<brx>乙",
      "甲</br>乙",
    ]) {
      expect(markdownHardBreakPlainText(source)).toBe(source);
    }
  });

  it("converts container fragments and strips structural continuation prefixes", () => {
    expect(markdownHardBreakFragmentPlainText("甲\\\n> 乙")).toBe("甲\n乙");
    expect(markdownHardBreakFragmentPlainText("甲  \n  乙")).toBe("甲\n乙");
    expect(markdownHardBreakFragmentPlainText("甲\\\n   乙")).toBe("甲\n乙");
    expect(markdownHardBreakFragmentPlainText("甲\\\n乙")).toBe("甲\n乙");
  });

  it("converts linewise copies without adding a terminating LF", () => {
    expect(markdownLinewiseHardBreakPlainText("甲\\")).toBe("甲");
    expect(markdownLinewiseHardBreakPlainText("甲  ")).toBe("甲");
    expect(markdownLinewiseHardBreakPlainText("甲    ")).toBe("甲");
    expect(markdownLinewiseHardBreakPlainText("甲<br>")).toBe("甲");
    expect(markdownLinewiseHardBreakPlainText("甲<BR />乙")).toBe("甲\n乙");
    expect(markdownLinewiseHardBreakPlainText("> 甲\\")).toBe("> 甲");
    expect(markdownLinewiseHardBreakPlainText("- 甲  ")).toBe("- 甲");
    expect(markdownLinewiseHardBreakPlainText("甲\\\\")).toBe("甲\\\\");
  });

  it("builds portable fragments and validates destination hard breaks", () => {
    expect(portableMarkdownFragment("甲\\\n> 乙")).toBe("甲\\\n乙");
    expect(portableMarkdownFragment("甲  \n  乙")).toBe("甲  \n乙");
    expect(portableMarkdownFragment("甲\\\n乙")).toBe("甲\\\n乙");
    expect(inlineBrMarkdownFragment("甲\\\n> 乙")).toBe("甲<br>乙");
    expect(markdownFragmentHardBreaksSurvive("头甲\\\n乙尾", 1, "甲\\\n乙")).toBe(true);
    expect(markdownFragmentHardBreaksSurvive("头甲  \n乙尾", 1, "甲  \n乙")).toBe(true);
    expect(markdownFragmentHardBreaksSurvive("# 甲\\\n乙", 2, "甲\\\n乙")).toBe(false);
    expect(markdownFragmentHardBreaksSurvive("甲<br>乙", 0, "甲<br>乙")).toBe(true);
  });
});
