import { Compartment, EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  acceptSuggestion,
  suggestionDecorations,
  suggestionExtension,
  suggestionField,
  suggestionViewportCuePlugin,
  dismissSuggestion,
  getSuggestionViewportStatus,
  setSuggestionEffect,
} from "../../src/wysiwyg/view/suggestion.ts";
import {
  DEFAULT_SUGGESTION_LABELS,
  resolveSuggestionLabels,
  suggestionLabelsFacet,
  type SuggestionInput,
  type SuggestionItem,
} from "../../src/wysiwyg/view/suggestion-model.ts";
import { setEditorModeEffect } from "../../src/mode.ts";

function createTestView(doc: string, cursor = 0): EditorView {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [history(), suggestionExtension],
  });
  return {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    focus() {},
  } as unknown as EditorView;
}

let idSequence = 0;
function item(input: Omit<SuggestionItem, "id"> & { readonly id?: string }): SuggestionItem {
  idSequence += 1;
  return { id: input.id ?? `suggestion-${idSequence}`, ...input };
}

function queue(
  items: readonly SuggestionItem[],
  options: Omit<SuggestionInput, "items"> = {},
): SuggestionInput {
  return { items, ...options };
}

describe("Generic suggestion: Ghost Text Continuation", () => {
  it("rejects read-only acceptance without a renderer commit facet", () => {
    const view = createTestView("abc");
    view.dispatch({
      effects: [
        StateEffect.appendConfig.of(EditorState.readOnly.of(true)),
        setSuggestionEffect.of(queue([item({ from: 0, to: 3, text: "new" })])),
      ],
    });
    const before = view.state;
    expect(before.field(suggestionField)).not.toBeNull();
    expect(acceptSuggestion(view)).toBe(false);
    expect(view.state).toBe(before);
  });

  it("能够设置并在光标处渲染续写幽灵文本", () => {
    const view = createTestView("人工智能正在");
    expect(view.state.field(suggestionField)).toBeNull();

    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 6, to: 6, text: "改变世界。" })])),
    });

    const suggestion = view.state.field(suggestionField);
    expect(suggestion).not.toBeNull();
    expect(suggestion?.items[0].text).toBe("改变世界。");
    expect(suggestion?.activeIndex).toBe(0);
  });

  it("通过 acceptSuggestion 接受续写,单事务写入文档并支持 Undo", () => {
    const view = createTestView("人工智能正在", 6);
    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 6, to: 6, text: "改变世界。" })])),
    });

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("人工智能正在改变世界。");
    expect(view.state.field(suggestionField)).toBeNull();
    expect(view.state.selection.main.head).toBe(11);

    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("人工智能正在");
  });

  it("通过 dismissSuggestion 驳回续写,文档不改变", () => {
    const view = createTestView("人工智能正在", 6);
    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 6, to: 6, text: "改变世界。" })])),
    });

    expect(dismissSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("人工智能正在");
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("在派发 setEditorModeEffect 时自动清除幽灵文本建议", () => {
    const view = createTestView("人工智能正在", 6);
    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 6, to: 6, text: "改变世界。" })])),
    });
    expect(view.state.field(suggestionField)).not.toBeNull();

    view.dispatch({
      effects: setEditorModeEffect.of("source"),
    });
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("支持多行段落与带前导换行的续写内容，能够正常渲染 Decorations 并通过 Tab 接受", () => {
    const view = createTestView("人工智能正在", 6);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 6, to: 6, text: "\n\n改变世界。\n第二行深入发展。" })]),
      ),
    });

    const decorations = view.state.field(suggestionDecorations);
    expect(decorations.size).toBe(1);

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("人工智能正在\n\n改变世界。\n第二行深入发展。");
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("只接受单一队列输入形状，旧的扁平单条形状不再生效", () => {
    const view = createTestView("hello", 5);
    view.dispatch({
      // Runtime-only legacy shape must be rejected; TypeScript also rejects it.
      effects: setSuggestionEffect.of({ from: 5, to: 5, text: " world" } as never),
    });
    expect(view.state.field(suggestionField)).toBeNull();
  });
});

describe("Generic suggestion: Rewrite / Diff Edit", () => {
  it("支持选区替换建议并在 acceptSuggestion 时执行精确替换", () => {
    const view = createTestView("今天天气很不好", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 4, to: 7, text: "晴空万里", originalText: "很不好" })]),
      ),
    });

    expect(view.state.field(suggestionField)).not.toBeNull();
    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("今天天气晴空万里");
    expect(view.state.field(suggestionField)).toBeNull();

    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("今天天气很不好");
  });

  it("支持多 Diff 建议队列逐项决策：Tab 接受 A -> Esc 拒绝 B -> Tab 接受 C", () => {
    const view = createTestView("今天天气很不好，否认不是吗", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue(
          [
            item({ from: 4, to: 7, text: "晴空万里", originalText: "很不好" }),
            item({ from: 8, to: 10, text: "确定", originalText: "否认" }),
            item({ from: 12, to: 13, text: "呢", originalText: "吗" }),
          ],
          { activeIndex: 0 },
        ),
      ),
    });

    const initial = view.state.field(suggestionField);
    expect(initial?.items.length).toBe(3);
    expect(initial?.activeIndex).toBe(0);

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("今天天气晴空万里，否认不是吗");
    const afterA = view.state.field(suggestionField);
    expect(afterA).not.toBeNull();
    expect(afterA?.activeIndex).toBe(1);
    expect(afterA?.items[1].from).toBe(9);
    expect(afterA?.items[1].to).toBe(11);
    expect(afterA?.items[2].from).toBe(13);
    expect(afterA?.items[2].to).toBe(14);

    expect(dismissSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("今天天气晴空万里，否认不是吗");
    const afterB = view.state.field(suggestionField);
    expect(afterB).not.toBeNull();
    expect(afterB?.activeIndex).toBe(2);

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("今天天气晴空万里，否认不是呢");
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("Case I-2b: 视口严格仅渲染 activeIndex 单一焦点", () => {
    const view = createTestView("第一处错误，第二处错误，第三处错误", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue(
          [
            item({ from: 0, to: 5, text: "一修正", originalText: "第一处错误" }),
            item({ from: 6, to: 11, text: "二修正", originalText: "第二处错误" }),
            item({ from: 12, to: 17, text: "三修正", originalText: "第三处错误" }),
          ],
          { activeIndex: 0 },
        ),
      ),
    });

    const initialDecos = view.state.field(suggestionDecorations);
    expect(initialDecos.size).toBe(2);

    expect(acceptSuggestion(view)).toBe(true);
    const step2Decos = view.state.field(suggestionDecorations);
    expect(step2Decos.size).toBe(2);
  });

  it("普通输入或选区移出自动清除建议", () => {
    const view = createTestView("段落测试", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 0, to: 0, text: "自动补全" })])),
    });
    expect(view.state.field(suggestionField)).not.toBeNull();

    view.dispatch({
      selection: EditorSelection.cursor(4),
    });
    expect(view.state.field(suggestionField)).toBeNull();
  });
});

describe("Generic suggestion: i18n Labels", () => {
  it("默认采用英文标签（库不假设宿主语言）", () => {
    expect(DEFAULT_SUGGESTION_LABELS).toEqual({
      accept: "Accept",
      dismiss: "Dismiss",
      tabKey: "Tab",
      escKey: "Esc",
      viewportAbove: "Suggestion above",
      viewportBelow: "Suggestion below",
      viewportLocate: "Locate",
    });

    const view = createTestView("hello world", 0);
    const facet = view.state.facet(suggestionLabelsFacet);
    expect(facet.accept).toBe("Accept");
    expect(facet.dismiss).toBe("Dismiss");
    expect(facet.tabKey).toBe("Tab");
    expect(facet.escKey).toBe("Esc");
    expect(JSON.stringify(facet)).not.toMatch(/[\u4e00-\u9fff]/u);
  });

  it("支持通过 Facet 全局注入自定义国际化标签 (如日语 'Tab 承認 · Esc 破棄')", () => {
    const state = EditorState.create({
      doc: "日本語テキスト",
      extensions: [
        suggestionExtension,
        suggestionLabelsFacet.of({ accept: "承認", dismiss: "破棄" }),
      ],
    });
    const facet = state.facet(suggestionLabelsFacet);
    expect(facet.accept).toBe("承認");
    expect(facet.dismiss).toBe("破棄");
    expect(facet.tabKey).toBe("Tab");
    expect(facet.escKey).toBe("Esc");
  });

  it("清空覆盖标签会恢复默认值", () => {
    const compartment = new Compartment();
    let state = EditorState.create({
      doc: "hello",
      extensions: [
        suggestionExtension,
        compartment.of(
          suggestionLabelsFacet.of({
            accept: "承認",
            viewportAbove: "上に提案",
            viewportLocate: "移動",
          }),
        ),
      ],
    });
    expect(state.facet(suggestionLabelsFacet).accept).toBe("承認");
    expect(state.facet(suggestionLabelsFacet).viewportAbove).toBe("上に提案");

    state = state.update({
      effects: compartment.reconfigure(suggestionLabelsFacet.of(undefined)),
    }).state;
    expect(state.facet(suggestionLabelsFacet)).toEqual(DEFAULT_SUGGESTION_LABELS);
    expect(resolveSuggestionLabels({ accept: undefined })).toEqual(DEFAULT_SUGGESTION_LABELS);
  });

  it("支持通过建议输入对象 labels 覆盖单次建议的标签并保留至后续项", () => {
    const view = createTestView("hello world", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue(
          [
            item({ from: 0, to: 5, text: "hi", originalText: "hello" }),
            item({ from: 6, to: 11, text: "earth", originalText: "world" }),
          ],
          {
            activeIndex: 0,
            labels: { accept: "Accept", dismiss: "Discard" },
          },
        ),
      ),
    });

    const initial = view.state.field(suggestionField);
    expect(initial?.labels?.accept).toBe("Accept");
    expect(initial?.labels?.dismiss).toBe("Discard");

    expect(acceptSuggestion(view)).toBe(true);
    const after = view.state.field(suggestionField);
    expect(after?.activeIndex).toBe(1);
    expect(after?.labels?.accept).toBe("Accept");
    expect(after?.labels?.dismiss).toBe("Discard");
  });

  it("视口外建议两阶段 Tab：第 1 次仅定位，第 2 次真正落入文档", () => {
    const view = createTestView(
      "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8\nLine 9\nLine 10",
    );
    Object.defineProperty(view, "visibleRanges", {
      value: [{ from: 0, to: 15 }],
      configurable: true,
    });

    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 50, to: 55, text: "Replacement" })])),
    });

    const docBefore = view.state.doc.toString();
    const step1Result = acceptSuggestion(view);
    expect(step1Result).toBe(true);
    expect(view.state.doc.toString()).toBe(docBefore);
    expect(view.state.field(suggestionField)?.hasScrolledIntoView).toBe(true);

    const step2Result = acceptSuggestion(view);
    expect(step2Result).toBe(true);
    expect(view.state.doc.toString()).not.toBe(docBefore);
    expect(view.state.doc.toString()).toContain("Replacement");
  });

  it("自动过滤修改前和修改后完全相同的建议项", () => {
    const view = createTestView("这是一段测试文字。");

    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 0, to: 4, originalText: "这是一段", text: "这是一段" })]),
      ),
    });
    expect(view.state.field(suggestionField)).toBeNull();

    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 0, to: 4, text: "这是一段" })])),
    });
    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("这是一段测试文字。");
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("基于 DOM 虚拟化与屏幕像素几何正确识别建议相对于视口的位置", () => {
    const view = createTestView("0123456789\n".repeat(20));
    const sample = (from: number, to: number) => item({ from, to, text: "abc" });

    Object.defineProperty(view, "visibleRanges", {
      value: [{ from: 20, to: 50 }],
      configurable: true,
    });
    expect(getSuggestionViewportStatus(view, sample(0, 10))).toBe("above");
    expect(getSuggestionViewportStatus(view, sample(60, 70))).toBe("below");
    expect(getSuggestionViewportStatus(view, sample(25, 35))).toBe("visible");

    const scrollDOMMock = {
      getBoundingClientRect: () => ({
        top: 100,
        bottom: 500,
        height: 400,
        width: 600,
      }),
    };
    Object.defineProperty(view, "scrollDOM", {
      value: scrollDOMMock,
      configurable: true,
    });

    (
      view as unknown as { coordsAtPos: (pos: number) => { top: number; bottom: number } | null }
    ).coordsAtPos = (pos: number) => ({ top: pos * 10, bottom: pos * 10 + 20 });

    Object.defineProperty(view, "visibleRanges", {
      value: [{ from: 0, to: 100 }],
      configurable: true,
    });

    expect(getSuggestionViewportStatus(view, sample(5, 8))).toBe("above");
    expect(getSuggestionViewportStatus(view, sample(30, 35))).toBe("visible");
    expect(getSuggestionViewportStatus(view, sample(55, 60))).toBe("below");
  });

  it("当光标停留在 cursorAnchor 时，选区同步不会误清除文首或文中的建议", () => {
    const view = createTestView("这是一段用于测试光标锚点保留的文本内容。", 20);

    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 0, to: 4, text: "那是" })], { cursorAnchor: 20 }),
      ),
    });

    const suggestionBefore = view.state.field(suggestionField);
    expect(suggestionBefore).not.toBeNull();
    expect(suggestionBefore?.cursorAnchor).toBe(20);

    view.dispatch({
      selection: EditorSelection.cursor(20),
    });
    const suggestionAfter = view.state.field(suggestionField);
    expect(suggestionAfter).not.toBeNull();
    expect(suggestionAfter?.items[0].text).toBe("那是");

    view.dispatch({
      selection: EditorSelection.cursor(10),
    });
    expect(view.state.field(suggestionField)).toBeNull();
  });

  it("当 coordsAtPos 抛错时安全降级为 visible 而不崩溃", () => {
    const view = createTestView("测试文本\n".repeat(5));
    Object.defineProperty(view, "visibleRanges", {
      value: [{ from: 0, to: 50 }],
      configurable: true,
    });
    Object.defineProperty(view, "scrollDOM", {
      value: {
        getBoundingClientRect: () => ({ top: 0, bottom: 200, height: 200, width: 400 }),
      },
      configurable: true,
    });
    (view as unknown as { coordsAtPos: () => never }).coordsAtPos = () => {
      throw new Error("Reading the editor layout isn't allowed during an update");
    };

    const sample = item({ from: 0, to: 4, text: "替换" });
    expect(() => getSuggestionViewportStatus(view, sample)).not.toThrow();
    expect(getSuggestionViewportStatus(view, sample)).toBe("visible");
  });

  it("suggestionViewportCuePlugin 是已装配的视口提示插件", () => {
    expect(suggestionViewportCuePlugin).toBeDefined();
  });
});

describe("suggestion target validity", () => {
  it("rejects an out-of-range continuation without changing text", () => {
    const view = createTestView("hello", 5);
    view.dispatch({
      effects: setSuggestionEffect.of(queue([item({ from: 9, to: 9, text: "!" })])),
    });
    expect(view.state.field(suggestionField)).toBeNull();
    expect(acceptSuggestion(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("hello");
  });

  it.each([
    { label: "non-integer from", from: 1.5, to: 2 },
    { label: "non-integer to", from: 0, to: 2.5 },
    { label: "negative from", from: -1, to: 2 },
    { label: "reversed range", from: 3, to: 2 },
    { label: "to beyond document end", from: 0, to: 6 },
    { label: "NaN coordinate", from: Number.NaN, to: 1 },
    { label: "infinite coordinate", from: 0, to: Number.POSITIVE_INFINITY },
  ])("rejects $label without clamping, editing or moving the selection", ({ from, to }) => {
    const view = createTestView("hello", 2);
    view.dispatch({ effects: setSuggestionEffect.of(queue([item({ from, to, text: "x" })])) });

    expect(view.state.field(suggestionField)).toBeNull();
    expect(view.state.field(suggestionDecorations).size).toBe(0);
    expect(acceptSuggestion(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("hello");
    expect(view.state.selection.main.head).toBe(2);
  });

  it("rejects an originalText mismatch in range without rendering or writing", () => {
    const view = createTestView("hello world", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 0, to: 5, text: "hi", originalText: "HELLO" })]),
      ),
    });

    expect(view.state.field(suggestionField)).toBeNull();
    expect(view.state.field(suggestionDecorations).size).toBe(0);
    expect(acceptSuggestion(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("hello world");
  });

  it("accepts a valid zero-width continuation at document end with matching originalText", () => {
    const view = createTestView("hello", 5);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([item({ from: 5, to: 5, text: "!", originalText: "" })]),
      ),
    });

    expect(view.state.field(suggestionField)).not.toBeNull();
    expect(view.state.field(suggestionDecorations).size).toBe(1);
    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("hello!");
    expect(view.state.selection.main.head).toBe(6);
  });

  it("retains valid queue items when invalid siblings are present and commits them in order", () => {
    const view = createTestView("hello world", 0);
    view.dispatch({
      effects: setSuggestionEffect.of(
        queue(
          [
            item({ from: 0, to: 5, text: "hi", originalText: "hello" }),
            item({ from: 6, to: 11, text: "there", originalText: "wrong" }),
            item({ from: 6, to: 11, text: "earth", originalText: "world" }),
          ],
          { activeIndex: 0 },
        ),
      ),
    });

    const initial = view.state.field(suggestionField);
    expect(initial?.items.map((entry) => entry.text)).toEqual(["hi", "earth"]);
    expect(initial?.activeIndex).toBe(0);

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("hi world");
    const afterFirst = view.state.field(suggestionField);
    expect(afterFirst?.activeIndex).toBe(1);
    expect(afterFirst?.items.map((entry) => entry.text)).toEqual(["hi", "earth"]);

    expect(acceptSuggestion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("hi earth");
    expect(view.state.field(suggestionField)).toBeNull();
  });
});
