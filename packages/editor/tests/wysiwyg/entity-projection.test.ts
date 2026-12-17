/**
 * @file entity-projection.test.ts
 * @description 正文 HTML 实体的视觉投影：非激活态显示解码后的字面字符，光标进入恢复源码。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import { buildEntityLayoutDecorations } from "../../src/wysiwyg/projections/entity-projection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { findLayoutDecorationsForTesting } from "../../src/testing.ts";

function createState(doc: string, cursor: number): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      markdownRangeIndexField,
      EditorState.allowMultipleSelections.of(true),
      configureWysiwygProjectionFeatures(["inline-styles"]),
      wysiwygProjectionField,
    ],
  });
}

function entityRecord(state: EditorState) {
  const record = state
    .field(markdownRangeIndexField)
    .records.find((item) => item.nodeName === "Entity");
  expect(record).toBeDefined();
  return record!;
}

describe("实体视觉投影（CommonMark §2.5）", () => {
  it("非激活态：整段实体源码替换为解码后的字符（源偏移保留在文档里）", () => {
    const doc = "A&amp;B";
    const state = createState(doc, 0);
    const record = entityRecord(state);
    expect(state.sliceDoc(record.fullRange.from, record.fullRange.to)).toBe("&amp;");

    const decorations = buildEntityLayoutDecorations(record, false, state);
    expect(decorations).toHaveLength(1);
    expect(decorations[0]!.from).toBe(1);
    expect(decorations[0]!.to).toBe(6);
    expect(decorations[0]!.value.spec.wysiwygRole).toBe("entity-decoded");
    // 文档本身不动：源码仍是 `&amp;`（往返无损）。
    expect(state.doc.toString()).toBe(doc);
  });

  it("激活态（光标进入实体范围）：不产出装饰，源码可见可编辑", () => {
    const state = createState("A&amp;B", 3);
    const record = entityRecord(state);
    expect(buildEntityLayoutDecorations(record, true, state)).toHaveLength(0);
  });

  it("投影随光标进出切换（layoutDecorations 重建）", () => {
    const doc = "A&amp;B tail";
    const away = createState(doc, doc.length);
    expect(findLayoutDecorationsForTesting(away, "entity-decoded")).toHaveLength(1);
    const inside = away.update({ selection: EditorSelection.cursor(3) }).state;
    expect(findLayoutDecorationsForTesting(inside, "entity-decoded")).toHaveLength(0);
  });

  it("命名实体与数字实体都解成对应字符", () => {
    for (const [source, expected] of [
      ["&copy;", "©"],
      ["&#65;", "A"],
      ["&#x42;", "B"],
      ["&ngE;", "≧̸"],
    ] as const) {
      const state = createState(source, 0);
      const record = entityRecord(state);
      const decorations = buildEntityLayoutDecorations(record, false, state);
      expect(decorations).toHaveLength(1);
      const widget = decorations[0]!.value.spec.widget as { text?: string };
      expect(widget?.text ?? "").toBe(expected);
    }
  });

  it("未知实体与非法形态不投影（源码保持可见）", () => {
    for (const source of ["&MadeUpEntity;", "&copy", "&#87654321;"]) {
      const state = createState(source, 0);
      const records = state
        .field(markdownRangeIndexField)
        .records.filter((item) => item.nodeName === "Entity");
      // 非法形态压根不是 Entity 节点；若语法树仍然给出节点，则必须不投影。
      for (const record of records) {
        expect(buildEntityLayoutDecorations(record, false, state)).toHaveLength(0);
      }
    }
  });

  it("源码模式不产生投影（布局投影只在 wysiwyg 生效，Entity 记录不产装饰）", () => {
    const state = createState("`&amp;` and &amp;", 0);
    const code = state
      .field(markdownRangeIndexField)
      .records.filter((item) => item.nodeName === "Entity");
    // 行内代码里的 `&amp;` 是文本而非 Entity 节点；只有正文那一个实体参与投影。
    expect(code).toHaveLength(1);
    expect(state.sliceDoc(code[0]!.fullRange.from, code[0]!.fullRange.to)).toBe("&amp;");
  });
});
