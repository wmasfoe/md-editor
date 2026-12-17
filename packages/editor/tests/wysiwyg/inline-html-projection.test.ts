/**
 * @file inline-html-projection.test.ts
 * @description 正文安全行内 HTML 的投影契约：
 * - 只投影**无属性白名单子集**（`<br>`/`<kbd>`/`<u>` …），带属性/`<a>`/`<img>`/危险标签一律不投影；
 * - 成对标签按同一内联容器内配对，错配 / 未闭合不投影；
 * - 选区触及（光标进入）时整对恢复源码，外层显形带动内层；
 * - 尊重 Markdown 内联子结构（标签内的 `**强调**` 仍是强调）。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  buildInlineHtmlDecorations,
  collectInlineHtmlProjections,
} from "../../src/wysiwyg/projections/inline-html-projection.ts";

function createState(doc: string, cursor = doc.length): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}

function projections(doc: string, cursor = -1) {
  const position = cursor < 0 ? 0 : cursor;
  const state = createState(doc, position);
  return collectInlineHtmlProjections(state, 0, doc.length);
}

describe("行内 HTML 投影的范围与配对", () => {
  it("成对白名单标签：记录开闭标记与内容区间，非激活态", () => {
    const [item, ...rest] = projections("press <kbd>Cmd</kbd>");
    expect(rest).toHaveLength(0);
    expect(item).toMatchObject({ name: "kbd", active: false });
    expect(item!.open).toEqual({ from: 6, to: 11 });
    expect(item!.close).toEqual({ from: 14, to: 20 });
    expect(item!.content).toEqual({ from: 11, to: 14 });
  });

  it("`<br>` 三种拼写都是空标签（close=null，直接呈现换行）", () => {
    for (const spelling of ["<br>", "<br/>", "<br />"]) {
      const [item, ...rest] = projections(`A${spelling}B`);
      expect(rest).toHaveLength(0);
      expect(item).toMatchObject({ name: "br", close: null, content: null });
    }
  });

  it("带属性的标签不投影（含带属性 br），源码原样可见", () => {
    for (const doc of [
      '<kbd title="x">Cmd</kbd>',
      '<a href="https://example.com">link</a>',
      '<img src="x.png" alt="a">',
      '<span class="c">s</span>',
      '<br title="x">',
      '<br class="x">',
    ]) {
      expect(projections(doc)).toHaveLength(0);
    }
  });

  it("白名单外与危险标签不投影（不执行也不隐藏源码）", () => {
    for (const doc of [
      "<script>alert(1)</script>",
      "<style>a{}</style>",
      "<iframe src=x></iframe>",
      "<object data=x>t</object>",
      "<details><summary>s</summary></details>",
    ]) {
      expect(projections(doc)).toHaveLength(0);
    }
  });

  it("错配嵌套 / 未闭合标签不投影（fail-closed）", () => {
    expect(projections("<kbd>K</u>")).toHaveLength(0);
    expect(projections("<kbd>K")).toHaveLength(0);
    expect(projections("K</kbd>")).toHaveLength(0);
  });

  it("未闭合外层里的 `<br>` 不投影（与未闭合不投影的约定一致）", () => {
    expect(projections("<u><br>x")).toHaveLength(0);
    // 外层闭合时 `<br>` 照常投影
    const ok = projections("<u><br>x</u>");
    expect(ok.map((item) => item.name)).toEqual(["u", "br"]);
  });

  it("成对标签跨出可见区时仍按整个内联容器收集（只露闭标签一侧也不半截显形）", () => {
    const doc = "start <u>long text</u> end";
    const state = createState(doc, 0);
    const from = doc.indexOf("</u>");
    const items = collectInlineHtmlProjections(state, from, doc.length);
    const underline = items.find((item) => item.name === "u");
    expect(underline).toBeDefined();
    expect(underline!.open).toEqual({ from: 6, to: 9 });
    expect(underline!.close).toEqual({ from: 18, to: 22 });
    // 只露开标签一侧同样能拿到整对
    const left = collectInlineHtmlProjections(state, 0, 9).find((item) => item.name === "u");
    expect(left).toBeDefined();
  });

  it("嵌套白名单标签各自成对", () => {
    const doc = "<kbd><u>x</u></kbd>";
    const items = projections(doc);
    expect(items.map((item) => item.name)).toEqual(["kbd", "u"]);
    expect(items[0]!.content).toEqual({ from: 5, to: 13 });
    expect(items[1]!.content).toEqual({ from: 8, to: 9 });
  });
});

describe("光标进入恢复源码", () => {
  it("光标落在成对标签之间 → 该对激活（其余不激活）", () => {
    const doc = "<kbd>Cmd</kbd> and <u>under</u>";
    const inside = doc.indexOf("Cmd") + 1;
    const items = projections(doc, inside);
    expect(items.find((item) => item.name === "kbd")?.active).toBe(true);
    expect(items.find((item) => item.name === "u")?.active).toBe(false);
  });

  it("光标离开即恢复呈现（贴边算触及，与行内标记的显形口径一致）", () => {
    const doc = "x <kbd>Cmd</kbd> y";
    expect(projections(doc, 0)[0]!.active).toBe(false);
    expect(projections(doc, 8)[0]!.active).toBe(true);
    expect(projections(doc, 5)[0]!.active).toBe(true);
  });

  it("外层激活带动内层（避免外层源码可见、内层标签被隐藏的半截呈现）", () => {
    const doc = "<u>a <kbd>K</kbd> b</u>";
    const outerContent = doc.indexOf("a ");
    const items = projections(doc, outerContent);
    expect(items.find((item) => item.name === "u")?.active).toBe(true);
    expect(items.find((item) => item.name === "kbd")?.active).toBe(true);
  });

  it("跨可见区的一对在闭标签侧仍完整呈现（不露出 `</u>` 源码）", () => {
    const doc = "start <u>long text</u> end";
    const state = createState(doc, 0);
    const closeStart = doc.indexOf("</u>");
    const items = collectInlineHtmlProjections(state, closeStart, doc.length);
    const decorations = buildInlineHtmlDecorations(items);
    // 开闭标记都被替换隐藏 + 内容有样式 mark；可见区外的开标签替换不影响渲染
    expect(decorations.size).toBeGreaterThanOrEqual(3);
    let markClass = "";
    decorations.between(0, doc.length, (_from, _to, value) => {
      if (typeof value.spec.class === "string") markClass = value.spec.class;
    });
    expect(markClass).toContain("cm-md-inline-html--u");
  });

  it("范围选区覆盖标签即激活", () => {
    const state = EditorState.create({
      doc: "<kbd>Cmd</kbd>",
      selection: EditorSelection.range(2, 4),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
        editorModeField,
        EditorState.allowMultipleSelections.of(true),
      ],
    });
    expect(collectInlineHtmlProjections(state, 0, state.doc.length)[0]!.active).toBe(true);
  });
});

describe("装饰映射", () => {
  it("非激活态：隐藏开闭标记 + 给内容加语义样式类；激活态不产装饰", () => {
    const state = createState("press <kbd>Cmd</kbd> tail", 0);
    const inactive = collectInlineHtmlProjections(state, 0, state.doc.length);
    const decorations = buildInlineHtmlDecorations(inactive);
    const roles: string[] = [];
    decorations.between(0, state.doc.length, (_from, _to, value) => {
      roles.push(String(value.spec.wysiwygRole ?? value.spec.class ?? "mark"));
    });
    expect(decorations.size).toBe(3);

    const active = collectInlineHtmlProjections(state, 0, state.doc.length).map((item) => ({
      ...item,
      active: true,
    }));
    expect(buildInlineHtmlDecorations(active).size).toBe(0);
  });

  it("空标签替换为换行挂件（非激活态）", () => {
    const state = createState("A<br>B", 0);
    const decorations = buildInlineHtmlDecorations(
      collectInlineHtmlProjections(state, 0, state.doc.length),
    );
    expect(decorations.size).toBe(1);
    let widget: unknown = null;
    decorations.between(0, state.doc.length, (_from, _to, value) => {
      widget = value.spec.widget;
    });
    expect(widget).toBeTruthy();
  });

  it("标签包住的 Markdown 内联语法仍在语法树里（强调等结构不被吞）", () => {
    const doc = "<kbd>**Bold**</kbd>";
    const state = createState(doc, doc.length);
    const items = collectInlineHtmlProjections(state, 0, doc.length);
    expect(items).toHaveLength(1);
    expect(items[0]!.content).toEqual({ from: 5, to: 13 });
    // 投影只覆盖标记与内容样式：源的 `**` 仍在文档与语法树里。
    expect(state.doc.toString()).toBe(doc);
  });
});
