// @vitest-environment jsdom

/**
 * @file setext-heading-text.test.ts
 * @description Setext 标题（h1 / h2）原子块显示文字的回归测试。
 *
 * 属主手测缺陷：`甲<br>乙` + `---` 的标题里，`<br>` 与行尾反斜杠作为源码字面量露在
 * 所见即所得标题上（`__primary` 与 `aria-label` 都是 `甲<br>乙`），行距却是单行。
 * 本文件锁住：
 * - 换行语法（`<br>` / `<BR />` / 带属性 / 跨行 / 行尾反斜杠 / 行末双空格）显示成真实换行；
 * - 行内代码、反斜杠转义、字面反斜杠里的 `<br>` 保持原样（假阳性）；
 * - h1 / h2、单个 / 多个标签、引用与列表里的标题都成立；
 * - 无障碍标题用空格分隔换行；
 * - 普通标题不多做解析；
 * - 文档内容不被改写（显示层改动只影响挂件文字）。
 */

import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  buildDefaultAtomLayoutDecorations,
  setextHeadingText,
} from "../../src/wysiwyg/blocks/default-visualization.ts";
import { createLineBreakProjectionExtensions } from "../../src/wysiwyg/projections/line-break-projection.ts";
import { configureWysiwygProjectionFeatures } from "../../src/wysiwyg/state/projection-field.ts";
import { DefaultAtomWidget } from "../../src/wysiwyg/widgets/default-atom-widget.ts";

const TRAILING = "\n\n段落末尾";

function createState(source: string): EditorState {
  return EditorState.create({
    doc: `${source}${TRAILING}`,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["headings", "default-atoms"]),
      createLineBreakProjectionExtensions(),
    ],
  });
}

/** 读出文档里唯一 Setext 标题的挂件投影值。 */
function headingWidget(source: string): {
  readonly state: EditorState;
  readonly widget: DefaultAtomWidget;
  readonly headingLevel: number | null;
} {
  const state = createState(source);
  const record = state.field(markdownRangeIndexField).byKind("heading-setext")[0];
  if (!record) {
    throw new Error(`Expected a setext heading record for ${JSON.stringify(source)}`);
  }
  const decorations = buildDefaultAtomLayoutDecorations(record, false, state);
  const widget = decorations[0]?.value.spec.widget;
  if (!(widget instanceof DefaultAtomWidget)) {
    throw new Error(`Expected a DefaultAtomWidget for ${JSON.stringify(source)}`);
  }
  return { state, widget, headingLevel: widget.value.headingLevel };
}

function displayText(source: string): string {
  return headingWidget(source).widget.value.primaryText;
}

function accessibleLabel(source: string): string {
  return headingWidget(source).widget.value.accessibleLabel;
}

describe("setext heading display text", () => {
  it("shows inline break tags as real newlines for both underline levels", () => {
    for (const underline of ["===", "---"]) {
      const source = `甲<br>乙\n${underline}`;
      const { widget, headingLevel } = headingWidget(source);
      expect(headingLevel).toBe(underline === "===" ? 1 : 2);
      expect(widget.value.primaryText).toBe("甲\n乙");
      expect(widget.value.accessibleLabel).toBe(
        `Heading level ${underline === "===" ? 1 : 2}: 甲 乙`,
      );
    }
  });

  it("accepts every legal break-tag spelling the shared tag grammar accepts", () => {
    expect(displayText("甲<BR />乙\n---")).toBe("甲\n乙");
    expect(displayText("甲<br/>乙\n---")).toBe("甲\n乙");
    expect(displayText('甲<br title="x">乙\n---')).toBe("甲\n乙");
    // 跨行书写（含属性与引号内的 `>`）同样是合法标签。
    expect(displayText("甲<br\n/>乙\n---")).toBe("甲\n乙");
    expect(displayText("甲<br\n title='a>b'\n />乙\n---")).toBe("甲\n乙");
  });

  it("turns multiple break tags into multiple newlines", () => {
    expect(displayText("甲<br>乙<br>丙\n---")).toBe("甲\n乙\n丙");
    expect(displayText("甲<BR />乙<br\n/>丙\n---")).toBe("甲\n乙\n丙");
  });

  it("shows trailing backslash and trailing double space hard breaks as newlines", () => {
    expect(displayText("甲\\\n乙\n===")).toBe("甲\n乙");
    expect(displayText("甲  \n乙\n---")).toBe("甲\n乙");
    expect(displayText("甲    \n乙\n---")).toBe("甲\n乙");
  });

  it("keeps plain soft line breaks as real newlines without extra parsing", () => {
    expect(displayText("甲\n乙\n---")).toBe("甲\n乙");
    expect(displayText("普通标题\n---")).toBe("普通标题");
    // 普通标题里没有换行语法时，任何字符都不得被改写。
    expect(displayText("a < b & c > d\n---")).toBe("a < b & c > d");
    expect(displayText("标题 **粗体** `代码`\n---")).toBe("标题 **粗体** `代码`");
  });

  it("keeps literal break tags inside code spans and escapes untouched", () => {
    expect(displayText("甲`<br>`乙\n---")).toBe("甲`<br>`乙");
    expect(displayText("甲\\<br>乙\n---")).toBe("甲\\<br>乙");
    // 行尾反斜杠转义掉的是 `\`，文档里 `\\` 不是硬换行。
    expect(displayText("甲\\\\\n乙\n---")).toBe("甲\\\\\n乙");
    expect(displayText("甲`<br>`乙<br>丙\n---")).toBe("甲`<br>`乙\n丙");
  });

  it("handles headings inside blockquotes and list items", () => {
    expect(displayText("> 甲<br>乙\n> ---")).toBe("甲\n乙");
    expect(displayText("> 甲\n> 乙<br>丙\n> ---")).toBe("甲\n乙\n丙");
    expect(displayText("> 甲\\\n> 乙\n> ---")).toBe("甲\n乙");
    expect(displayText("> > 甲<br>乙\n> > ---")).toBe("甲\n乙");
    expect(displayText("- 甲<br>乙\n  ---")).toBe("甲\n乙");
    expect(displayText("- 甲\n  乙<br>丙\n  ---")).toBe("甲\n乙\n丙");
  });

  it("separates newlines with a space in the accessible heading text", () => {
    expect(accessibleLabel("甲<br>乙<br>丙\n---")).toBe("Heading level 2: 甲 乙 丙");
    expect(accessibleLabel("甲\\\n乙\n===")).toBe("Heading level 1: 甲 乙");
    expect(accessibleLabel("> 甲<br>乙\n> ---")).toBe("Heading level 2: 甲 乙");
    // 假阳性在无障碍文字里也必须逐字保留。
    expect(accessibleLabel("甲`<br>`乙\n---")).toBe("Heading level 2: 甲`<br>`乙");
    expect(accessibleLabel("甲\\<br>乙\n---")).toBe("Heading level 2: 甲\\<br>乙");
  });

  it("never rewrites the document when computing the display text", () => {
    const source = "甲<br>乙<br\n/>丙\\\n丁  \n戊\n---";
    const state = createState(source);
    const record = state.field(markdownRangeIndexField).byKind("heading-setext")[0];
    if (!record) {
      throw new Error("Expected a setext heading record.");
    }
    const before = state.doc.toString();
    setextHeadingText(state, record);
    buildDefaultAtomLayoutDecorations(record, false, state);
    expect(state.doc.toString()).toBe(before);
    expect(state.doc.toString()).toBe(`${source}${TRAILING}`);
  });

  it("leaves heading content at the end of the block without a phantom line", () => {
    // 标题正文恰好结束在物理换行之前（行尾 `<br>` / 双空格）：不得把换行算进标题文字。
    expect(displayText("甲<br>\n---")).toBe("甲");
    expect(displayText("甲  \n---")).toBe("甲");
    expect(displayText("甲\n乙<br>\n---")).toBe("甲\n乙");
  });
});
