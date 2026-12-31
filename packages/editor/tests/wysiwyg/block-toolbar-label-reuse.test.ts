// @vitest-environment jsdom
import { Compartment, EditorSelection, EditorState, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { codeFolding, ensureSyntaxTree } from "@codemirror/language";
import { createDocumentState } from "@md-editor/core";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  type EditorMessageTranslator,
} from "@md-editor/plugin-sdk/syntax";
import { describe, expect, it, onTestFinished } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import { editorModeField } from "../../src/mode.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  markdownRangeIndexField,
  refreshMarkdownParseCoverageEffect,
} from "../../src/markdown/range-index.ts";
import { forwardEditorMessageTranslator } from "../../src/plugins/editor-messages.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import {
  blockDecorationsFromRanges,
  DEFAULT_FOLD_TOGGLE_LABELS,
  type FoldToggleLabels,
} from "../../src/wysiwyg/blocks/block-toolbar.ts";
import { readBlockRanges } from "../../src/wysiwyg/blocks/block-move.ts";
import { foldableToggleAt, rangeIsFolded } from "../../src/wysiwyg/blocks/fold-toggle.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { refreshWysiwygProjectionEffect } from "../../src/wysiwyg/state/types.ts";

// JSDOM lacks range geometry used by CodeMirror's scheduled measurement.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

const BASE_EXTENSIONS = [
  markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
  editorModeField,
  markdownRangeIndexField,
  codeBlockLineNumbersField,
  codeFolding(),
  configureWysiwygProjectionFeatures([
    "inline-styles",
    "headings",
    "blocks",
    "links",
    "images",
    "thematic-breaks",
    "default-atoms",
    "frontmatter",
    "tables",
    "html",
    "mdx",
  ]),
  wysiwygProjectionField,
] as const;

const TRANSLATE_V1: EditorMessageTranslator = () => "V1";
const TRANSLATE_V2: EditorMessageTranslator = () => "V2";

const MULTI_TOGGLE_MARKDOWN = [
  "# Heading one",
  "",
  "Paragraph",
  "",
  "## Heading two",
  "",
  "Paragraph",
  "",
  "### Heading three",
  "",
  "- parent",
  "  - child",
  "",
].join("\n");

interface FoldWidgetProbe {
  readonly labels: FoldToggleLabels;
}

/**
 * `LanguageState.init` 的初始化解析与 `ensureSyntaxTree` 都有墙钟预算；极端 CPU 争用下
 * 初始状态可能只带局部语法树，导致范围索引/折叠判定只覆盖前几块（全量门禁曾遇到仅
 * 2/4 个折叠块）。断言前显式推进解析到全文并刷新索引/投影，锁定完整文档的装饰构建。
 */
function completeParseEffects(state: EditorState): readonly StateEffect<null>[] {
  const index = state.field(markdownRangeIndexField, false);
  if (index?.coverage.complete) return [];
  const tree = ensureSyntaxTree(state, state.doc.length, 60_000);
  if (!tree || tree.length < state.doc.length) {
    throw new Error(
      `Test fixture parse did not reach EOF: ${tree?.length ?? 0}/${state.doc.length}`,
    );
  }
  return [refreshMarkdownParseCoverageEffect.of(null), refreshWysiwygProjectionEffect.of(null)];
}

function projectedState(
  markdownSource: string,
  extraExtensions: readonly unknown[] = [],
): EditorState {
  const state = EditorState.create({
    doc: markdownSource,
    selection: EditorSelection.cursor(0),
    extensions: [...BASE_EXTENSIONS, ...extraExtensions] as never,
  });
  const effects = completeParseEffects(state);
  if (effects.length === 0) return state;
  const complete = state.update({ effects }).state;
  if (!complete.field(markdownRangeIndexField).coverage.complete) {
    throw new Error("Test fixture range index was not refreshed to full coverage");
  }
  return complete;
}

function stateWithTranslator(
  markdownSource: string,
  translateEditorMessage?: EditorMessageTranslator,
): EditorState {
  return projectedState(
    markdownSource,
    translateEditorMessage === undefined
      ? []
      : [syntaxPluginHostPortsFacet.of({ translateEditorMessage })],
  );
}

function foldWidgets(
  state: EditorState,
): readonly { readonly from: number; readonly labels: FoldToggleLabels }[] {
  const widgets: { readonly from: number; readonly labels: FoldToggleLabels }[] = [];
  blockDecorationsFromRanges(state, readBlockRanges(state)).between(
    0,
    state.doc.length,
    (from, _to, value) => {
      const widget = value.spec?.widget as FoldWidgetProbe | undefined;
      if (widget?.labels) {
        widgets.push({ from, labels: widget.labels });
      }
    },
  );
  return widgets;
}

function labelsFor(locale: "zh" | "en"): Record<string, string> {
  return locale === "zh"
    ? { "editor.fold.expand": "展开", "editor.fold.collapse": "收起" }
    : { "editor.fold.expand": "Expand", "editor.fold.collapse": "Collapse" };
}

describe("block-toolbar fold label reuse", () => {
  it("resolves fixed labels once per decoration build on demand", () => {
    const calls: string[] = [];
    const translate: EditorMessageTranslator = (key, fallback) => {
      calls.push(key);
      return labelsFor("zh")[key] ?? fallback;
    };
    const state = stateWithTranslator(MULTI_TOGGLE_MARKDOWN, translate);
    calls.length = 0;

    const widgets = foldWidgets(state);
    // 全量装饰（非视口过滤）必须包含夹具的全部 4 个可折叠块（3 标题 + 1 有子项列表）。
    expect(widgets).toHaveLength(4);
    expect(calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(new Set(widgets.map((widget) => widget.labels)).size).toBe(1);
    for (const widget of widgets) {
      expect(widget.labels).toEqual({ expand: "展开", collapse: "收起" });
    }

    // 没有可折叠块时不应解析文案（按需）。
    calls.length = 0;
    const plainState = stateWithTranslator("Plain paragraph\n\nAnother paragraph\n", translate);
    expect(foldWidgets(plainState)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("falls back to the library defaults without a translator", () => {
    const state = stateWithTranslator(MULTI_TOGGLE_MARKDOWN);
    const widgets = foldWidgets(state);
    expect(widgets.length).toBeGreaterThan(0);
    for (const widget of widgets) {
      expect(widget.labels).toBe(DEFAULT_FOLD_TOGGLE_LABELS);
    }
  });

  it("isolates editors and re-reads the current language / translator version", () => {
    let locale: "zh" | "en" = "zh";
    const callsA: string[] = [];
    const callsB: string[] = [];
    const translateA: EditorMessageTranslator = (key, fallback) => {
      callsA.push(key);
      return labelsFor(locale)[key] ?? fallback;
    };
    const translateB: EditorMessageTranslator = (key, fallback) => {
      callsB.push(key);
      return (
        { "editor.fold.expand": "Expand B", "editor.fold.collapse": "Collapse B" }[key] ?? fallback
      );
    };

    const stateA = stateWithTranslator(MULTI_TOGGLE_MARKDOWN, translateA);
    const stateB = stateWithTranslator(MULTI_TOGGLE_MARKDOWN, translateB);
    callsA.length = 0;
    callsB.length = 0;

    const widgetsA = foldWidgets(stateA);
    const widgetsB = foldWidgets(stateB);
    expect(callsA).toHaveLength(2);
    expect(callsB).toHaveLength(2);
    expect(widgetsA[0]?.labels).toEqual({ expand: "展开", collapse: "收起" });
    expect(widgetsB[0]?.labels).toEqual({ expand: "Expand B", collapse: "Collapse B" });
    expect(widgetsA[0]?.labels).not.toBe(widgetsB[0]?.labels);

    // 同一个稳定 translator 闭包切换语言：后续构建必须重新解析，且不污染旧 decorations。
    locale = "en";
    callsA.length = 0;
    const widgetsAfterLanguage = foldWidgets(stateA);
    expect(callsA).toHaveLength(2);
    expect(widgetsAfterLanguage[0]?.labels).toEqual({ expand: "Expand", collapse: "Collapse" });
    expect(widgetsA[0]?.labels).toEqual({ expand: "展开", collapse: "收起" });

    // 同一编辑器替换 host ports translator：新版本立即生效，另一实例不变。
    const compartment = new Compartment();
    const v1Calls: string[] = [];
    const v2Calls: string[] = [];
    const versionedState = projectedState("# Versioned\n\nParagraph\n", [
      compartment.of(
        syntaxPluginHostPortsFacet.of({
          translateEditorMessage: (key) => {
            v1Calls.push(key);
            return TRANSLATE_V1(key, key);
          },
        }),
      ),
    ]);
    expect(foldWidgets(versionedState)[0]?.labels).toEqual({ expand: "V1", collapse: "V1" });
    v1Calls.length = 0;
    v2Calls.length = 0;
    const updatedState = versionedState.update({
      effects: compartment.reconfigure(
        syntaxPluginHostPortsFacet.of({
          translateEditorMessage: (key) => {
            v2Calls.push(key);
            return TRANSLATE_V2(key, key);
          },
        }),
      ),
    }).state;
    expect(foldWidgets(updatedState)[0]?.labels).toEqual({ expand: "V2", collapse: "V2" });
    expect(v1Calls).toEqual([]);
    expect(v2Calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(foldWidgets(stateB)[0]?.labels).toEqual({ expand: "Expand B", collapse: "Collapse B" });
  });

  it("re-reads a forwarding translator when its target callback changes", () => {
    const calls: string[] = [];
    let current: EditorMessageTranslator = (key, fallback) => {
      calls.push(`before:${key}`);
      return fallback;
    };
    const forwarding = forwardEditorMessageTranslator(() => current);
    const state = projectedState("# Forwarded\n\nParagraph\n", [
      syntaxPluginTranslatorFacet.of(forwarding),
    ]);

    expect(foldWidgets(state)[0]?.labels).toEqual({ expand: "Expand", collapse: "Collapse" });
    expect(calls).toEqual(["before:editor.fold.expand", "before:editor.fold.collapse"]);

    calls.length = 0;
    current = (key) => {
      calls.push(`after:${key}`);
      return key === "editor.fold.expand" ? "Expand after" : "Collapse after";
    };
    expect(foldWidgets(state)[0]?.labels).toEqual({
      expand: "Expand after",
      collapse: "Collapse after",
    });
    expect(calls).toEqual(["after:editor.fold.expand", "after:editor.fold.collapse"]);
  });
});

interface MountedBridge {
  readonly parent: HTMLElement;
  readonly view: EditorView;
  readonly ports: ReturnType<typeof createCodeMirrorEditorBridge>["ports"];
  readonly doc: ReturnType<typeof createDocumentState>;
}

function mountBridge(
  markdownSource: string,
  translateEditorMessage: EditorMessageTranslator,
  language = "zh",
): MountedBridge {
  const parent = document.createElement("div");
  document.body.append(parent);
  const doc = createDocumentState({ markdown: markdownSource, mode: "wysiwyg" });
  const bridge = createCodeMirrorEditorBridge({
    document: doc,
    parent,
    language,
    translateEditorMessage,
    injectStyles: false,
    onSyncError: (error) => {
      throw error;
    },
    onQueuedExternalEditResult() {},
  });
  onTestFinished(() => {
    bridge.destroy();
    parent.remove();
  });
  const view = EditorView.findFromDOM(parent.querySelector(".cm-content")!);
  if (!view) throw new Error("Expected a mounted EditorView");
  const effects = completeParseEffects(view.state);
  if (effects.length > 0) {
    view.dispatch({ effects });
    if (!view.state.field(markdownRangeIndexField).coverage.complete) {
      throw new Error("Mounted test fixture range index was not refreshed to full coverage");
    }
  }
  return { parent, view, ports: bridge.ports, doc };
}

function foldButtons(parent: HTMLElement): HTMLButtonElement[] {
  return [...parent.querySelectorAll<HTMLButtonElement>(".cm-md-fold-toggle")];
}

function toolbarLineAttributes(parent: HTMLElement): readonly (readonly [string, string])[] {
  return [...parent.querySelectorAll<HTMLElement>(".cm-line[data-block-from]")]
    .map((line): readonly [string, string] => [
      line.getAttribute("data-block-from") ?? "",
      line.getAttribute("data-list-depth") ?? "",
    ])
    .filter(([from]) => from !== "");
}

describe("block-toolbar labels in a mounted editor", () => {
  it("keeps DOM labels/row attributes across single-key input, language switch, selection and undo", () => {
    let locale: "zh" | "en" = "zh";
    const calls: string[] = [];
    const translateEditorMessage: EditorMessageTranslator = (key, fallback) => {
      calls.push(key);
      return labelsFor(locale)[key] ?? fallback;
    };
    const { parent, view, ports, doc } = mountBridge(MULTI_TOGGLE_MARKDOWN, translateEditorMessage);

    // 全量装饰必须包含全部 4 个折叠块；DOM 只渲染当前视口内的 widget（本短夹具全部可见）。
    expect(foldWidgets(view.state)).toHaveLength(4);
    expect(foldButtons(parent)).toHaveLength(4);
    expect(
      foldButtons(parent).every((button) => button.getAttribute("aria-label") === "收起"),
    ).toBe(true);
    const attributesBefore = toolbarLineAttributes(parent);
    expect(attributesBefore.length).toBeGreaterThan(0);
    expect(parent.querySelector('[data-list-depth="0"]')).not.toBeNull();

    // 单键输入：一次装饰构建只解析两个固定 key，不随可折叠块数放大。
    calls.length = 0;
    const insertAt = MULTI_TOGGLE_MARKDOWN.indexOf("Paragraph") + "Paragraph".length;
    view.dispatch({
      changes: { from: insertAt, insert: "x" },
      selection: { anchor: insertAt + 1 },
      userEvent: "input.type",
    });
    expect(calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(foldButtons(parent)).toHaveLength(4);
    const attributesAfterEdit = toolbarLineAttributes(parent);
    expect(attributesAfterEdit).toHaveLength(attributesBefore.length);
    expect(attributesAfterEdit.map(([, depth]) => depth)).toEqual(
      attributesBefore.map(([, depth]) => depth),
    );
    expect(attributesAfterEdit[0]).toEqual(attributesBefore[0]);

    // 语言切换：投影变化触发工具栏重建，译文随当前语言更新。
    locale = "en";
    calls.length = 0;
    expect(ports.setLanguage("en").status).toBe("applied");
    expect(calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(
      foldButtons(parent).every((button) => button.getAttribute("aria-label") === "Collapse"),
    ).toBe(true);
    expect(foldButtons(parent).every((button) => button.title === "Collapse")).toBe(true);
    expect(toolbarLineAttributes(parent)).toEqual(attributesAfterEdit);

    // 选区变化同样只解析一次，并保留行属性与折叠按钮。
    calls.length = 0;
    view.dispatch({ selection: { anchor: 0 } });
    expect(calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(foldButtons(parent)).toHaveLength(4);
    expect(toolbarLineAttributes(parent)).toEqual(attributesAfterEdit);

    // 折叠按钮仍可折叠/展开；文案取自当前译文。
    const headingRange = foldableToggleAt(view.state, 0);
    expect(headingRange).not.toBeNull();
    const headingButton = parent
      .querySelector<HTMLElement>(".cm-line")
      ?.querySelector<HTMLButtonElement>(".cm-md-fold-toggle");
    expect(headingButton).not.toBeNull();
    headingButton!.click();
    expect(rangeIsFolded(view.state, headingRange!)).toBe(true);
    // JSDOM 无真实视口高度，折叠 effect 不会触发 viewportChanged；用一次选区事务让
    // 工具栏按真实构建路径重建后再断言 DOM（真实浏览器点击见 codemirror-m5-fold e2e）。
    view.dispatch({ selection: { anchor: 1 } });
    const collapsedButton = parent
      .querySelector<HTMLElement>(".cm-line")
      ?.querySelector<HTMLButtonElement>(".cm-md-fold-toggle");
    expect(collapsedButton?.getAttribute("data-collapsed")).toBe("true");
    expect(collapsedButton?.getAttribute("aria-label")).toBe("Expand");
    expect(collapsedButton?.getAttribute("aria-expanded")).toBe("false");
    collapsedButton!.click();
    expect(rangeIsFolded(view.state, headingRange!)).toBe(false);
    view.dispatch({ selection: { anchor: 2 } });
    const expandedButton = parent
      .querySelector<HTMLElement>(".cm-line")
      ?.querySelector<HTMLButtonElement>(".cm-md-fold-toggle");
    expect(expandedButton?.getAttribute("data-collapsed")).toBe("false");
    expect(expandedButton?.getAttribute("aria-label")).toBe("Collapse");

    // 撤销输入后：文档恢复、装饰与按钮仍正确。
    calls.length = 0;
    expect(ports.undo()).toBe(true);
    expect(doc.getSnapshot().markdown).toBe(MULTI_TOGGLE_MARKDOWN);
    expect(calls).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(foldButtons(parent)).toHaveLength(4);
    expect(toolbarLineAttributes(parent)).toEqual(attributesBefore);
    expect(
      foldButtons(parent).every((button) => button.getAttribute("aria-label") === "Collapse"),
    ).toBe(true);
  });

  it("keeps two mounted editors isolated during input and language changes", () => {
    const callsA: string[] = [];
    const callsB: string[] = [];
    let localeA: "zh" | "en" = "zh";
    const translateA: EditorMessageTranslator = (key, fallback) => {
      callsA.push(key);
      return labelsFor(localeA)[key] ?? fallback;
    };
    const translateB: EditorMessageTranslator = (key, fallback) => {
      callsB.push(key);
      return (
        { "editor.fold.expand": "Expand B", "editor.fold.collapse": "Collapse B" }[key] ?? fallback
      );
    };
    const editorA = mountBridge(MULTI_TOGGLE_MARKDOWN, translateA);
    const editorB = mountBridge(MULTI_TOGGLE_MARKDOWN, translateB);
    const buttonsA = foldButtons(editorA.parent);
    const buttonsB = foldButtons(editorB.parent);
    expect(buttonsA.every((button) => button.getAttribute("aria-label") === "收起")).toBe(true);
    expect(buttonsB.every((button) => button.getAttribute("aria-label") === "Collapse B")).toBe(
      true,
    );

    callsA.length = 0;
    callsB.length = 0;
    editorA.view.dispatch({
      changes: { from: 0, insert: "!" },
      selection: { anchor: 1 },
      userEvent: "input.type",
    });
    expect(callsA).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(callsB).toEqual([]);
    expect(
      foldButtons(editorB.parent).every(
        (button) => button.getAttribute("aria-label") === "Collapse B",
      ),
    ).toBe(true);

    localeA = "en";
    callsA.length = 0;
    callsB.length = 0;
    editorA.ports.setLanguage("en");
    expect(callsA).toEqual(["editor.fold.expand", "editor.fold.collapse"]);
    expect(callsB).toEqual([]);
    expect(
      foldButtons(editorA.parent).every(
        (button) => button.getAttribute("aria-label") === "Collapse",
      ),
    ).toBe(true);
    expect(
      foldButtons(editorB.parent).every(
        (button) => button.getAttribute("aria-label") === "Collapse B",
      ),
    ).toBe(true);
  });
});
