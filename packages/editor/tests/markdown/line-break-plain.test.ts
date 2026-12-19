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
