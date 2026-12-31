// @vitest-environment jsdom
import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { codeFolding, foldEffect, unfoldEffect } from "@codemirror/language";
import { Compartment, EditorSelection, type ChangeSpec, type Extension } from "@codemirror/state";
import { EditorView, type DecorationSet } from "@codemirror/view";
import { syntaxPluginTranslatorFacet } from "@md-editor/plugin-sdk/syntax";
import { afterEach, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  markdownRangeIndexField,
  refreshMarkdownParseCoverageEffect,
} from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import { readBlockRanges } from "../../src/wysiwyg/blocks/block-move.ts";
import {
  blockDecorationsFromRanges,
  blockToolbarExtension,
  blockToolbarViewPlugin,
} from "../../src/wysiwyg/blocks/block-toolbar.ts";
import { foldableToggleAt } from "../../src/wysiwyg/blocks/fold-toggle.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { setWysiwygVisibleRangesEffect } from "../../src/wysiwyg/state/types.ts";

const fixture = [
  "---",
  "title: 旧标题",
  "---",
  "",
  "# 第一节",
  "",
  "第一段正文。",
  "下一行正文。",
  "",
  "10. 父",
  "    - 子",
  "      - 孙",
  "",
  "## 第二节",
  "",
  "Setext heading",
  "==============",
  "",
  "```text",
  "- fenced text",
  "```",
  "",
  "> [!NOTE]",
  "> 说明",
  "",
  "| A | B |",
  "| --- | --- |",
  "| a | b |",
  "",
  "最后一段。",
].join("\n");

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
    view.dom.remove();
  }
});

function mount(doc: string, extra: Extension = []): EditorView {
  const view = new EditorView({
    doc,
    parent: document.body,
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      codeFolding(),
      editorModeField,
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      configureWysiwygProjectionFeatures([
        "headings",
        "blocks",
        "default-atoms",
        "frontmatter",
        "tables",
        "directives",
      ]),
      wysiwygProjectionField,
      blockToolbarExtension,
      extra,
    ],
  });
  views.push(view);
  return view;
}

function snapshot(view: EditorView, set: DecorationSet, include: (from: number) => boolean) {
  const result = [];
  for (const cursor = set.iter(); cursor.value; cursor.next()) {
    if (!include(cursor.from)) continue;
    const { attributes, widget } = cursor.value.spec;
    const button = widget?.toDOM(view);
    result.push({
      from: cursor.from,
      attributes,
      expanded: button?.getAttribute("aria-expanded"),
      label: button?.getAttribute("aria-label"),
    });
  }
  return result;
}

function incremental(view: EditorView): DecorationSet {
  const plugin = view.plugin(blockToolbarViewPlugin);
  expect(plugin).not.toBeNull();
  return plugin!.decorations;
}

function expectEquivalent(view: EditorView) {
  const { state } = view;
  const full = blockDecorationsFromRanges(state, readBlockRanges(state));
  // Compare exact contents on rendered source lines, including a separate selection viewport.
  const visibleLines = new Set(
    [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map(
      (line) => state.doc.lineAt(view.posAtDOM(line)).from,
    ),
  );
  const onRenderedLine = (from: number) => visibleLines.has(from);
  expect(snapshot(view, incremental(view), onRenderedLine)).toEqual(
    snapshot(view, full, onRenderedLine),
  );
  for (const line of view.contentDOM.querySelectorAll<HTMLElement>("[data-block-from]")) {
    const start = state.doc.lineAt(view.posAtDOM(line)).from;
    // A non-monotonic block order can supply duplicate attributes under the full builder.
    expect(line.dataset.blockFrom).toBe(String(start));
  }
}

function replace(view: EditorView, before: string, insert: string) {
  const from = view.state.doc.toString().indexOf(before);
  expect(from).toBeGreaterThanOrEqual(0);
  view.dispatch({ changes: { from, to: from + before.length, insert } });
  expectEquivalent(view);
}

describe("incremental block toolbar decorations", () => {
  it("tracks complete blocks and updates mapped absolute offsets across structural edits", () => {
    const view = mount(fixture);
    expectEquivalent(view);
    replace(view, "第一段", "新增中文");
    const parent = view.state.doc.line(10);
    expect(
      view.contentDOM
        .querySelector(`[data-block-from="${parent.from}"]`)
        ?.getAttribute("data-list-depth"),
    ).toBe("0");
    replace(view, "。\n下一行", "。\n\n下一行");
    replace(view, "。\n\n下一行", "。\n下一行");
    replace(view, "10. 父", "1. 父");
    replace(view, "    - 子", "   - 子");
    replace(view, "## 第二节", "# 第二节");
    replace(view, "==============", "--------------");
    replace(view, "```text", "````text");
    replace(view, "```\n\n>", "````\n\n>");
    replace(view, "---\ntitle", "~~~\ntitle");
    replace(view, "~~~\ntitle", "---\ntitle");
    view.dispatch({ effects: refreshMarkdownParseCoverageEffect.of(null) });
    expectEquivalent(view);
  });

  it("keeps fold state, translations and projected replacements in sync without document changes", () => {
    const translations = new Compartment();
    const view = mount(
      fixture,
      translations.of(syntaxPluginTranslatorFacet.of((_, fallback) => fallback)),
    );
    const heading = view.state.doc.line(5);
    const fold = foldableToggleAt(view.state, heading.from)!;
    expect(view.contentDOM.querySelector(".cm-md-fold-toggle")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    view.dispatch({ effects: foldEffect.of(fold) });
    expect(view.contentDOM.querySelector(".cm-md-fold-toggle")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expectEquivalent(view);
    view.dispatch({
      effects: translations.reconfigure(
        syntaxPluginTranslatorFacet.of((_, fallback) => `中文 ${fallback}`),
      ),
    });
    expect(view.contentDOM.querySelector(".cm-md-fold-toggle")?.getAttribute("aria-label")).toBe(
      "中文 Expand",
    );
    expectEquivalent(view);
    view.dispatch({ effects: unfoldEffect.of(fold) });
    expectEquivalent(view);

    const end = view.state.doc.length;
    view.dispatch({
      selection: EditorSelection.range(end, 0),
      effects: [
        EditorView.scrollIntoView(end),
        setWysiwygVisibleRangesEffect.of([{ from: end - 50, to: end }]),
      ],
    });
    expectEquivalent(view);
  });

  it("retains unaffected decoration values and keeps IME rewrites and history equivalent", () => {
    const view = mount("# Head\n\nBody\n\n## Later\n\nText");
    const before = incremental(view).iter().value;
    const at = view.state.doc.line(3).to;
    view.dispatch({ changes: { from: at, insert: "zh" }, userEvent: "input.type.compose" });
    expect(incremental(view).iter().value).toBe(before);
    expectEquivalent(view);
    view.dispatch({
      changes: { from: at, to: at + 2, insert: "中" },
      userEvent: "input.type.compose",
    });
    expectEquivalent(view);
    const atEnd = view.state.doc.length;
    view.dispatch({ changes: { from: atEnd, insert: "qu" }, userEvent: "input.type.compose" });
    expectEquivalent(view);
    view.dispatch({ changes: { from: atEnd, to: atEnd + 2 }, userEvent: "input.type.compose" });
    expectEquivalent(view);
    expect(undo(view)).toBe(true);
    expectEquivalent(view);
    expect(redo(view)).toBe(true);
    expectEquivalent(view);
  });

  it("matches a full rebuild after each seeded random step", () => {
    const view = mount(fixture);
    let seed = 0xb10cf01d;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    const fragments = [
      "",
      "文",
      "abc",
      "\n",
      "\n\n",
      "- ",
      "> ",
      "## ",
      "```",
      " ",
      "---",
      "[]",
      "|",
    ];
    for (let step = 0; step < 160; step++) {
      const doc = view.state.doc;
      const from = random(doc.length + 1);
      const to = Math.min(doc.length, from + random(5));
      const insert = fragments[random(fragments.length)];
      const changes: ChangeSpec = { from, to, insert };
      view.dispatch({ changes });
      expect(view.state.doc.length).toBe(doc.length - (to - from) + insert.length);
      expectEquivalent(view);
    }
  });
});
