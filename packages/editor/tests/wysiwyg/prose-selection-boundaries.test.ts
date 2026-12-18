import { preloadOptionalModules } from "../../src/module-loader.ts";
// @vitest-environment jsdom

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
import { defaultKeymap, history } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";
import {
  isHiddenProseNavigationPosition,
  resolveProseNavigationLanding,
  snapSelectionOffProseSeparators,
} from "../../src/wysiwyg/editing/prose-separator.ts";

/**
 * 正文隐藏分隔边界的选区导航回归（顶层正文段之间的折叠空行 + 隐藏硬换行标记）。
 *
 * 旧版失败点：
 * - 非空选区收缩时端点落在折叠行上不吸附，`[4,3]` 会覆盖一个换行并破坏分段；
 * - 硬换行反斜杠与换行被当成两个落点，方向键第一步停在隐藏反斜杠之后；
 * - 多空行场景里折叠行被吸附到内容行，跳过用户手写的可停靠空行。
 */

function createHarness(doc: string, selection: EditorSelection) {
  const diagnostics = new WysiwygDiagnostics();
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      provideWysiwygDiagnostics(diagnostics),
      EditorState.allowMultipleSelections.of(true),
      editorModeField,
      markdownRangeIndexField,
      createWysiwygProjectionExtensions([]),
      keymap.of(defaultKeymap),
    ],
  });
  const dom = document.createElement("div");
  document.body.appendChild(dom);
  const view = new EditorView({ state, parent: dom });
  return {
    view,
    get state() {
      return view.state;
    },
    /** 直接派发与原生选区移动同形的候选选区（会经过生产 transactionFilter）。 */
    dispatchSelection(next: EditorSelection): void {
      view.dispatch({ selection: next, userEvent: "select" });
    },
    destroy(): void {
      view.destroy();
      dom.remove();
    },
  };
}

function singleRange(anchor: number, head: number): EditorSelection {
  return EditorSelection.create([EditorSelection.range(anchor, head)]);
}

function emptySelection(position: number): EditorSelection {
  return EditorSelection.create([EditorSelection.cursor(position)]);
}

beforeAll(() => {
  preloadOptionalModules();
});

describe("折叠分隔与硬换行的隐藏边界落点", () => {
  it("折叠的自动段间分隔行是非停靠位置：向后到上一段末，向前到下一段首", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(4));
    const state = harness.state;
    // line2 是唯一折叠行（from=3）。
    const down = snapSelectionOffProseSeparators(state, emptySelection(3), "above");
    expect(down?.main.head).toBe(2);
    const up = snapSelectionOffProseSeparators(state, emptySelection(3), "below");
    expect(up?.main.head).toBe(4);
    harness.destroy();
  });

  it("额外手写空行保持可停靠：折叠行向前落到手写空行的行首，不跳过它（旧版落到 5）", () => {
    const harness = createHarness("甲乙\n\n\n丙丁", emptySelection(5));
    const state = harness.state;
    // line2=折叠分隔（from=3），line3=用户手写空行（from=4），line4=丙丁（from=5）。
    const forward = snapSelectionOffProseSeparators(state, emptySelection(3), "below");
    expect(forward?.main.head).toBe(4);
    const backward = snapSelectionOffProseSeparators(state, emptySelection(3), "above");
    expect(backward?.main.head).toBe(2);
    harness.destroy();
  });

  it("硬换行的隐藏反斜杠与它的换行是一个视觉边界：落在 2/4 之间不进入隐藏字节", () => {
    const harness = createHarness("甲乙\\\n丙丁", emptySelection(2));
    const state = harness.state;
    // `甲乙\` + LF + `丙丁`：反斜杠在 2，换行在 3，下一行首在 4。
    const backward = snapSelectionOffProseSeparators(state, emptySelection(3), "above");
    expect(backward?.main.head).toBe(2);
    const forward = snapSelectionOffProseSeparators(state, emptySelection(3), "below");
    expect(forward?.main.head).toBe(4);
    harness.destroy();
  });

  it("手写字面反斜杠不是隐藏标记，不被跳过", () => {
    const inline = createHarness("甲乙\\丙丁", emptySelection(2));
    expect(snapSelectionOffProseSeparators(inline.state, emptySelection(3), "below")).toBeNull();
    inline.destroy();

    // `\\` 在行尾是转义的字面反斜杠 + 软换行，不构成 HardBreak。
    const escaped = createHarness("甲乙\\\\\n丙丁", emptySelection(2));
    expect(snapSelectionOffProseSeparators(escaped.state, emptySelection(3), "below")).toBeNull();
    expect(snapSelectionOffProseSeparators(escaped.state, emptySelection(4), "below")).toBeNull();
    escaped.destroy();
  });

  it("源码模式下隐藏边界不生效", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(4));
    harness.view.dispatch({ effects: setEditorModeEffect.of("source") });
    const state = harness.state;
    expect(snapSelectionOffProseSeparators(state, singleRange(4, 3), "above")).toBeNull();
    expect(snapSelectionOffProseSeparators(state, emptySelection(3), "below")).toBeNull();
    harness.destroy();
  });
});

describe("双向扩展 / 回缩的选区落点与折叠", () => {
  it("从第二段段首 Shift+左：锚点保持 4，头落到上一段末 2", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(4));
    const state = harness.state;
    const snapped = snapSelectionOffProseSeparators(
      state,
      singleRange(4, 3),
      "above",
      emptySelection(4),
    );
    expect(snapped?.main.anchor).toBe(4);
    expect(snapped?.main.head).toBe(2);
    harness.destroy();
  });

  it("从 [4,2] Shift+右一步回缩：跨过隐藏分隔后到锚点 4 并彻底折叠（旧版停在 3）", () => {
    const harness = createHarness("甲乙\n\n丙丁", singleRange(4, 2));
    const state = harness.state;
    const snapped = snapSelectionOffProseSeparators(
      state,
      singleRange(4, 3),
      "below",
      singleRange(4, 2),
    );
    expect(snapped?.main.anchor).toBe(4);
    expect(snapped?.main.head).toBe(4);
    expect(snapped?.main.empty).toBe(true);
    harness.destroy();
  });

  it("从第一段段末反向扩展/回缩：锚点保持 2，回缩到锚点彻底折叠", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(2));
    let state = harness.state;
    const extended = snapSelectionOffProseSeparators(
      state,
      singleRange(2, 3),
      "below",
      emptySelection(2),
    );
    expect(extended?.main.anchor).toBe(2);
    expect(extended?.main.head).toBe(4);

    state = harness.state;
    const collapsed = snapSelectionOffProseSeparators(
      state,
      singleRange(2, 3),
      "above",
      singleRange(2, 4),
    );
    expect(collapsed?.main.anchor).toBe(2);
    expect(collapsed?.main.head).toBe(2);
    expect(collapsed?.main.empty).toBe(true);
    harness.destroy();
  });

  it("连续扩展再回缩：每一步按实际移动方向计算有效落点并保留锚点", () => {
    const harness = createHarness("甲乙\n\n丙丁", singleRange(4, 4));
    // 从锚点 4 连续左扩两步：4→2→1（折叠行只算一个边界，之后按普通字符移动）。
    const first = snapSelectionOffProseSeparators(
      harness.state,
      singleRange(4, 3),
      "above",
      singleRange(4, 4),
    );
    expect(first?.main.anchor).toBe(4);
    expect(first?.main.head).toBe(2);

    // 1 不是隐藏位置，保持原生。
    expect(
      snapSelectionOffProseSeparators(harness.state, singleRange(4, 1), "above", singleRange(4, 2)),
    ).toBeNull();

    // 回缩一步到 2 保持原生，再回缩一步跨边界到锚点 4 并折叠。
    expect(
      snapSelectionOffProseSeparators(harness.state, singleRange(4, 2), "below", singleRange(4, 1)),
    ).toBeNull();
    const retractToAnchor = snapSelectionOffProseSeparators(
      harness.state,
      singleRange(4, 3),
      "below",
      singleRange(4, 2),
    );
    expect(retractToAnchor?.main.anchor).toBe(4);
    expect(retractToAnchor?.main.head).toBe(4);
    expect(retractToAnchor?.main.empty).toBe(true);
    harness.destroy();
  });

  it("额外手写空行：收缩端跨过折叠行先落到手写空行 4，再下一步才回到锚点 5（旧版停在 3）", () => {
    const harness = createHarness("甲乙\n\n\n丙丁", singleRange(5, 2));
    const state = harness.state;
    const oneStep = snapSelectionOffProseSeparators(
      state,
      singleRange(5, 3),
      "below",
      singleRange(5, 2),
    );
    expect(oneStep?.main.anchor).toBe(5);
    expect(oneStep?.main.head).toBe(4);

    // 从 4 再向右到锚点 5 是普通原生移动（非隐藏位置，过滤器不接管）。
    expect(
      snapSelectionOffProseSeparators(state, singleRange(5, 5), "below", singleRange(5, 4)),
    ).toBeNull();
    harness.destroy();
  });

  it("旧版失败的 transactionFilter 路径：Shift+左再 Shift+右后输入戊不破坏分段", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(4));
    // 模拟原生 Shift+左：4→3（隐藏折叠行）；过滤器应映射到 2，保留锚点 4。
    harness.dispatchSelection(singleRange(4, 3));
    expect(harness.state.selection.main.anchor).toBe(4);
    expect(harness.state.selection.main.head).toBe(2);
    // 模拟原生 Shift+右：头从 2→3（隐藏折叠行）；旧版保留 3，覆盖一个换行。
    harness.dispatchSelection(singleRange(4, 3));
    expect(harness.state.selection.main.anchor).toBe(4);
    expect(harness.state.selection.main.head).toBe(4);
    expect(harness.state.selection.main.empty).toBe(true);
    // 在折叠后的光标位置输入戊，段落分隔保持完整。
    harness.view.dispatch({
      changes: { from: harness.state.selection.main.head, insert: "戊" },
      selection: EditorSelection.cursor(harness.state.selection.main.head + 1),
      userEvent: "input.type",
    });
    expect(harness.state.doc.toString()).toBe("甲乙\n\n戊丙丁");
    harness.destroy();
  });

  it("反向 transactionFilter 路径：从第一段段末 Shift+右再 Shift+左回缩折叠，输入戊不并入后段", () => {
    const harness = createHarness("甲乙\n\n丙丁", emptySelection(2));
    harness.dispatchSelection(singleRange(2, 3));
    expect(harness.state.selection.main.anchor).toBe(2);
    expect(harness.state.selection.main.head).toBe(4);
    harness.dispatchSelection(singleRange(2, 3));
    expect(harness.state.selection.main.anchor).toBe(2);
    expect(harness.state.selection.main.head).toBe(2);
    expect(harness.state.selection.main.empty).toBe(true);
    harness.view.dispatch({
      changes: { from: harness.state.selection.main.head, insert: "戊" },
      selection: EditorSelection.cursor(harness.state.selection.main.head + 1),
      userEvent: "input.type",
    });
    expect(harness.state.doc.toString()).toBe("甲乙戊\n\n丙丁");
    harness.destroy();
  });

  it("硬换行左右导航：跳过隐藏反斜杠到下一行首/上一行尾，且不改写程序化落点", () => {
    const harness = createHarness("甲乙\\\n丙丁", emptySelection(2));
    const state = harness.state;
    // 模拟左右键的隐藏边界落点（专用导航命令使用同一解析函数）。
    const forward = snapSelectionOffProseSeparators(
      state,
      emptySelection(3),
      "below",
      emptySelection(2),
      { resolveHardBreak: true },
    );
    expect(forward?.main.head).toBe(4);
    const backward = snapSelectionOffProseSeparators(
      state,
      emptySelection(3),
      "above",
      emptySelection(4),
      { resolveHardBreak: true },
    );
    expect(backward?.main.head).toBe(2);
    expect(harness.state.doc.toString()).toBe("甲乙\\\n丙丁");

    // 程序化选择事务（例如 End 的既有落点）不由通用选区过滤改写，仍可停在反斜杠之后。
    harness.dispatchSelection(emptySelection(3));
    expect(harness.state.selection.main.head).toBe(3);
    expect(harness.state.doc.toString()).toBe("甲乙\\\n丙丁");
    harness.destroy();
  });

  it("硬换行 Shift 扩选与回缩：到锚点彻底折叠", () => {
    const harness = createHarness("甲乙\\\n丙丁", emptySelection(2));
    let state = harness.state;
    const extended = snapSelectionOffProseSeparators(
      state,
      singleRange(2, 3),
      "below",
      emptySelection(2),
    );
    expect(extended?.main.anchor).toBe(2);
    expect(extended?.main.head).toBe(4);

    state = harness.state;
    const collapsed = snapSelectionOffProseSeparators(
      state,
      singleRange(2, 3),
      "above",
      singleRange(2, 4),
    );
    expect(collapsed?.main.anchor).toBe(2);
    expect(collapsed?.main.head).toBe(2);
    expect(collapsed?.main.empty).toBe(true);
    harness.destroy();
  });

  it("额外手写空行 transactionFilter 路径：扩展不跳过手写空行", () => {
    const harness = createHarness("甲乙\n\n\n丙丁", emptySelection(2));
    harness.dispatchSelection(emptySelection(3));
    expect(harness.state.selection.main.head).toBe(4);
    harness.destroy();
  });
});

describe("任务项隐藏硬换行标记的选区导航边界", () => {
  it.each([
    { name: "unchecked task", source: "- [ ] 甲\\\n      乙" },
    { name: "checked task", source: "- [x] 甲\\\n      乙" },
    { name: "task inside quote", source: "> - [ ] 甲\\\n>       乙" },
    { name: "ordinary list control", source: "- 甲\\\n  乙" },
  ])("treats task hard-break backslash as one hidden boundary ($name)", ({ source }) => {
    const slash = source.indexOf("\\");
    expect(slash).toBeGreaterThan(0);
    const hidden = slash + 1;
    const nextLineStart = slash + 2;
    const harness = createHarness(source, emptySelection(slash));
    const state = harness.state;
    expect(isHiddenProseNavigationPosition(state, slash)).toBe(false);
    expect(isHiddenProseNavigationPosition(state, hidden)).toBe(true);
    expect(resolveProseNavigationLanding(state, hidden, "forward")).toBe(nextLineStart);
    expect(resolveProseNavigationLanding(state, hidden, "backward")).toBe(slash);

    const forward = snapSelectionOffProseSeparators(
      state,
      emptySelection(hidden),
      "below",
      emptySelection(slash),
      { resolveHardBreak: true },
    );
    expect(forward?.main.head).toBe(nextLineStart);
    const backward = snapSelectionOffProseSeparators(
      state,
      emptySelection(hidden),
      "above",
      emptySelection(nextLineStart),
      { resolveHardBreak: true },
    );
    expect(backward?.main.head).toBe(slash);

    const extended = snapSelectionOffProseSeparators(
      state,
      singleRange(slash, hidden),
      "below",
      emptySelection(slash),
      { resolveHardBreak: true },
    );
    expect(extended?.main.anchor).toBe(slash);
    expect(extended?.main.head).toBe(nextLineStart);
    const collapsed = snapSelectionOffProseSeparators(
      state,
      singleRange(slash, hidden),
      "above",
      singleRange(slash, nextLineStart),
      { resolveHardBreak: true },
    );
    expect(collapsed?.main.anchor).toBe(slash);
    expect(collapsed?.main.head).toBe(slash);
    expect(collapsed?.main.empty).toBe(true);
    expect(harness.state.doc.toString()).toBe(source);
    harness.destroy();
  });

  it("does not treat handwritten backslash or source-mode task text as hidden boundary", () => {
    const literal = createHarness("- [ ] 甲\\丙", emptySelection(8));
    expect(isHiddenProseNavigationPosition(literal.state, 8)).toBe(false);
    expect(
      snapSelectionOffProseSeparators(
        literal.state,
        emptySelection(8),
        "below",
        emptySelection(7),
        {
          resolveHardBreak: true,
        },
      ),
    ).toBeNull();
    literal.destroy();

    const sourceMode = createHarness("- [ ] 甲\\\n      乙", emptySelection(7));
    sourceMode.view.dispatch({ effects: setEditorModeEffect.of("source") });
    expect(isHiddenProseNavigationPosition(sourceMode.state, 8)).toBe(false);
    expect(
      snapSelectionOffProseSeparators(
        sourceMode.state,
        emptySelection(8),
        "below",
        emptySelection(7),
        { resolveHardBreak: true },
      ),
    ).toBeNull();
    sourceMode.destroy();
  });
});
