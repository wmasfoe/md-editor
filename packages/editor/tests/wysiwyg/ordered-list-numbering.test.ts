/**
 * @file ordered-list-numbering.test.ts
 * @description 非激活有序列表编号（CommonMark §5.2/§5.3；verify: CM #267）。
 *
 * 语义：非激活显示编号 = 父列表**首个列表项实际起点** + 该项索引（0-based）；
 * 嵌套列表各有自己的起点；不同 delimiter（`.` / `)`）与跨容器的分段各自从首项起算。
 * 激活（光标/选区落入项内）显示源码真实字节；任何显示都不得改写文档源码。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type SelectionRange } from "@codemirror/state";
import type { DecorationSet, WidgetType } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  BlockMarkerWidget,
  orderedListMarkerLabels,
} from "../../src/wysiwyg/projections/list-projection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(doc.length),
): EditorState {
  const diagnostics = new WysiwygDiagnostics();
  return EditorState.create({
    doc,
    selection,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
    ],
  });
}

function orderedLabels(state: EditorState): readonly string[] {
  const labels: string[] = [];
  const decorations: DecorationSet = state.field(wysiwygProjectionField).layoutDecorations;
  decorations.between(0, state.doc.length, (from, to, value) => {
    if (!String(value.spec.wysiwygRole ?? "").endsWith("-marker-hidden")) {
      return;
    }
    const widget = value.spec.widget as WidgetType | undefined;
    if (widget instanceof BlockMarkerWidget && widget.kind === "list-item-ordered") {
      labels.push(widget.label);
    }
    void from;
    void to;
  });
  return labels;
}

describe("非激活有序列表编号（父列表首项起点 + 项索引）", () => {
  it("允许 0 起点：0. 后依次为 0, 1, 2", () => {
    const doc = "0. zero\n1. one\n0. two\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["0.", "1.", "2."]);
  });

  it("连续三个 1. 显示 1, 2, 3（后续输入号被忽略）", () => {
    const doc = "1. a\n1. b\n1. c\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["1.", "2.", "3."]);
  });

  it("非连续输入号从首项起点连续递增", () => {
    const doc = "5. a\n1. b\n9. c\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["5.", "6.", "7."]);
  });

  it("前导零起点按数值计（003. → 3）", () => {
    const doc = "003. lead\n1. next\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["3.", "4."]);
  });

  it("嵌套列表各自使用自己的起点", () => {
    const doc = "3. outer a\n   7. inner x\n   7. inner y\n1. outer b\n\n";
    // 源码顺序：外层首项 3.、内层 7./8.、外层第二项 4.。
    expect(orderedLabels(createState(doc))).toEqual(["3.", "7.", "8.", "4."]);
  });

  it("不同 marker 分隔符（. / )）分属不同列表", () => {
    const doc = "1. dot a\n1. dot b\n\n1) paren a\n1) paren b\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["1.", "2.", "1)", "2)"]);
  });

  it("跨容器分段（被段落/其它块隔开）各自从首项起算", () => {
    const doc = "2. first a\n9. first b\n\nParagraph\n\n4. second a\n1. second b\n\n";
    expect(orderedLabels(createState(doc))).toEqual(["2.", "3.", "4.", "5."]);
  });

  it("激活项显示源码真实字节，非激活项显示计算编号", () => {
    const doc = "5. alpha\n9. beta\n9. gamma\n";
    // 光标落在第一项内：第一项激活显示源码 `5.`（恰与计算编号相同），
    // 第二/三项未激活 → 6. / 7.。
    const firstActive = createState(doc, EditorSelection.cursor(4));
    expect(orderedLabels(firstActive)).toEqual(["5.", "6.", "7."]);
    // 光标落在第二项内：第二项显示源码 `9.`；第一项仍非激活 → 5.；第三项 → 7.。
    const secondActive = createState(doc, EditorSelection.cursor(doc.indexOf("beta") + 1));
    expect(orderedLabels(secondActive)).toEqual(["5.", "9.", "7."]);
    // 整段选中：所有项都激活，全部保留源码真实字节。
    const allActive = createState(doc, EditorSelection.range(0, doc.length));
    expect(orderedLabels(allActive)).toEqual(["5.", "9.", "9."]);
  });

  it("光标进入嵌套子项时外层编号保持递增（只有该项自身段落激活才显示源码字节）", () => {
    const doc = "5. first\n9. second\n   7. inner a\n   9. inner b\n\nParagraph\n";
    // 光标在段落里：全部非激活，按各自父列表首项起点递增。
    const inactive = createState(doc, EditorSelection.cursor(doc.indexOf("Paragraph") + 1));
    expect(orderedLabels(inactive)).toEqual(["5.", "6.", "7.", "8."]);
    // 光标进入内层第二项（源码 `9.`）：外层第二项仍显示递增编号 `6.` 而不是源码 `9.`；
    // 只有真正被激活的内层项显示源码真实字节 `9.`（计算编号应为 8.）。
    const nestedActive = createState(doc, EditorSelection.cursor(doc.indexOf("inner b") + 1));
    expect(orderedLabels(nestedActive)).toEqual(["5.", "6.", "7.", "9."]);
    // 光标落在外层第二项自身的段落内：外层显示源码 `9.`，内层非激活显示计算编号。
    const outerActive = createState(doc, EditorSelection.cursor(doc.indexOf("second") + 1));
    expect(orderedLabels(outerActive)).toEqual(["5.", "9.", "7.", "8."]);
    expect(nestedActive.doc.toString()).toBe(doc);
  });

  it("文档变化产生新语法树快照后缓存的编号映射刷新", () => {
    const doc = "5. a\n9. b\n\nParagraph\n";
    const first = createState(doc, EditorSelection.cursor(doc.length));
    expect(orderedLabels(first)).toEqual(["5.", "6."]);
    const inserted = first.update({
      changes: { from: 0, insert: "2. zero\n" },
    }).state;
    // 插入后仍是一个有序列表（同 delimiter）：起点变为 2，旧项顺延。
    expect(orderedLabels(inserted)).toEqual(["2.", "3.", "4."]);
  });

  it("显示编号不修改文档源码，且同一状态复用缓存的编号映射", () => {
    const doc = "1. a\n1. b\n1. c\n\n";
    const state = createState(doc);
    expect(orderedLabels(state)).toEqual(["1.", "2.", "3."]);
    expect(state.doc.toString()).toBe(doc);
    const first = orderedListMarkerLabels(state);
    expect(orderedListMarkerLabels(state)).toBe(first);
    expect(first.size).toBe(3);
  });
});
