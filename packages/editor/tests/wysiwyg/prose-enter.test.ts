import { preloadOptionalModules } from "../../src/module-loader.ts";
// @vitest-environment jsdom

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
import { defaultKeymap, history, redo, undo } from "@codemirror/commands";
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
  proseBackspaceCommand,
  proseBackspacePlan,
  proseEnterCommand,
  proseEnterPlan,
} from "../../src/wysiwyg/editing/prose-enter.ts";
import {
  isProseSeparatorLine,
  proseSeparatorTarget,
} from "../../src/wysiwyg/editing/prose-block.ts";
import { pendingSeparatorLines } from "../../src/wysiwyg/editing/prose-pending.ts";
import {
  caretOnProseSeparator,
  snapSelectionOffProseSeparators,
} from "../../src/wysiwyg/editing/prose-separator.ts";

/**
 * 顶层正文 Enter 分段（事项 69）的**纯结构契约**。
 *
 * 为什么不模拟键盘：CM6 的 keymap 派发按 `event.keyCode` + 大小写匹配，在 jsdom 里合成事件
 * 极不稳定；而分段语义本身是 `EditorState → 计划 → 单个事务` 的纯函数，直接断言计划与事务
 * 结果既精确又不依赖事件模拟。键位优先级另有一条顺序断言（`describe("键位装配")`）。
 */

function createHarness(doc: string, cursor = doc.length, mode: "wysiwyg" | "source" = "wysiwyg") {
  const diagnostics = new WysiwygDiagnostics();
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(cursor),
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
  if (mode === "source") {
    state = state.update({ effects: setEditorModeEffect.of("source") }).state;
  }
  const dom = document.createElement("div");
  document.body.appendChild(dom);
  const view = new EditorView({ state, parent: dom });
  return {
    view,
    get state() {
      return view.state;
    },
    /** 在当前光标处按一次 Enter（走生产命令）。 */
    pressEnter(): boolean {
      return proseEnterCommand(view);
    },
    /** 在当前光标处按一次 Backspace（走生产命令）。 */
    pressBackspace(): boolean {
      return proseBackspaceCommand(view);
    },
    type(text: string): void {
      const head = view.state.selection.main.head;
      view.dispatch(
        view.state.update({
          changes: { from: head, insert: text },
          selection: EditorSelection.single(head + text.length),
          userEvent: "input.type",
        }),
      );
    },
    caret(): number {
      return view.state.selection.main.head;
    },
    destroy(): void {
      view.destroy();
      dom.remove();
    },
  };
}

beforeAll(() => {
  preloadOptionalModules();
});

describe("顶层正文 Enter：写出合法段落分隔", () => {
  it("文末段末：123 + Enter → 123\\n\\n，光标落在新段", () => {
    const harness = createHarness("123");
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });

  it("段中：12|3 → 12\\n\\n3，光标在 3 之前", () => {
    const harness = createHarness("123", 2);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("12\n\n3");
    expect(harness.caret()).toBe(4);
    harness.destroy();
  });

  it("已有两段的第一段末：先写四条换行，光标停在新增空段", () => {
    const harness = createHarness("123\n\n456", 3);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n456");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });

  it("第二段段首插段：光标停在两段之间的新空段，不粘进后段", () => {
    const harness = createHarness("123\n\n456", 5);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n456");
    expect(harness.caret()).toBe(5);
    harness.type("X");
    expect(harness.state.doc.toString()).toBe("123\n\nX\n\n456");
    harness.destroy();
  });

  it("续行行首：只补一条换行，不写多余空行", () => {
    const harness = createHarness("12\n3", 3);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("12\n\n3");
    expect(harness.caret()).toBe(4);
    harness.destroy();
  });

  it("段内行末（下一行是同段续行）：复用已有换行，只补一条", () => {
    const harness = createHarness("123\n456", 3);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });

  it("文档首段段首：新段落在正文之上", () => {
    const harness = createHarness("456", 0);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("\n\n456");
    expect(harness.caret()).toBe(0);
    harness.type("X");
    expect(harness.state.doc.toString()).toBe("X\n\n456");
    harness.destroy();
  });

  it("文末段末（后面已有一条空行）：光标在空行上不是段落，交回既有键位", () => {
    const harness = createHarness("123\n\n", 5);
    expect(harness.pressEnter()).toBe(false);
    harness.destroy();
  });

  it("文末段末（磁盘常见的尾随换行）：复用那条换行，不多出可见空行", () => {
    const harness = createHarness("123\n", 3);
    expect(harness.pressEnter()).toBe(true);
    // 与「无尾随换行」的 123 完全同一结果：段落分隔 + 新空段。
    expect(harness.state.doc.toString()).toBe("123\n\n");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });

  it("文末已有手写空行：Enter 后仍只多出可停靠的一行，不叠加", () => {
    const harness = createHarness("123\n\n\n", 3);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });
});

describe("顶层正文 Enter：只拦裸 Enter，其余场景交回既有键位", () => {
  const cases: Array<{ name: string; doc: string; cursor: number; mode?: "source" }> = [
    { name: "引用行", doc: "> 123", cursor: 5 },
    { name: "列表行", doc: "- 123", cursor: 5 },
    { name: "ATX 标题", doc: "# 123", cursor: 5 },
    { name: "Setext 标题下划线行", doc: "123\n===", cursor: 3 },
    { name: "围栏代码", doc: "```\ncode\n```", cursor: 7 },
    { name: "表格单元格", doc: "| a | b |\n| - | - |\n| c | d |", cursor: 4 },
    { name: "Frontmatter", doc: "---\ntitle: x\n---", cursor: 9 },
    { name: "分割线", doc: "---", cursor: 2 },
    { name: "源码模式", doc: "123", cursor: 3, mode: "source" },
  ];
  it.each(cases)("$name", (item) => {
    const harness = createHarness(item.doc, item.cursor, item.mode);
    expect(harness.pressEnter()).toBe(false);
    expect(harness.state.doc.toString()).toBe(item.doc);
    harness.destroy();
  });

  it("非空选区（选区替换 / 原子选中）不接管", () => {
    const harness = createHarness("123", 0);
    harness.view.dispatch({ selection: EditorSelection.range(0, 2) });
    expect(harness.pressEnter()).toBe(false);
    expect(harness.state.doc.toString()).toBe("123");
    harness.destroy();
  });

  it("多光标不接管", () => {
    const harness = createHarness("123 456", 2);
    harness.view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(6)], 0),
    });
    expect(harness.pressEnter()).toBe(false);
    expect(harness.state.doc.toString()).toBe("123 456");
    harness.destroy();
  });

  it("组合输入（IME）不接管", () => {
    const harness = createHarness("123");
    Object.defineProperty(harness.view, "composing", { value: true, configurable: true });
    expect(harness.pressEnter()).toBe(false);
    expect(harness.state.doc.toString()).toBe("123");
    harness.destroy();
  });
});

/** 不带编辑器视图的最小状态（只装语法树与 range-index）。 */
function bareState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      provideWysiwygDiagnostics(new WysiwygDiagnostics()),
      editorModeField,
      markdownRangeIndexField,
    ],
  });
}

/** 被折叠的行号列表（与装饰插件同一判定）。 */
function folded(doc: string): number[] {
  const state = bareState(doc);
  const lines: number[] = [];
  for (let number = 1; number <= state.doc.lines; number += 1) {
    if (isProseSeparatorLine(state, number)) {
      lines.push(number);
    }
  }
  return lines;
}

describe("段距折叠：只折两条顶层正文段之间的第一条空行", () => {
  it("单空行：两条正文段之间折第一条", () => {
    expect(folded("123\n\n456")).toEqual([2]);
  });

  it("多空行：只折第一条，其余保持整行高可停靠", () => {
    expect(folded("123\n\n\n\n456")).toEqual([2]);
  });

  it("文末空行：Enter 新段的段后分隔仍然折叠", () => {
    expect(folded("123\n\n")).toEqual([2]);
    expect(folded("123\n\n\n\n")).toEqual([2]);
  });

  it("标题 / 列表 / 引用与正文之间不折（各自几何保持不变）", () => {
    expect(folded("123\n\n# H")).toEqual([]);
    expect(folded("# H\n\n123")).toEqual([]);
    expect(folded("- a\n\n- b")).toEqual([]);
    expect(folded("> a\n\n456")).toEqual([]);
    expect(folded("123\n\n> a")).toEqual([]);
  });

  it("围栏代码里的空行不是段落分隔", () => {
    expect(folded("```\n\n```")).toEqual([]);
  });

  it("源码模式不折", () => {
    const state = bareState("123\n\n456").update({
      effects: setEditorModeEffect.of("source"),
    }).state;
    expect(isProseSeparatorLine(state, 2)).toBe(false);
  });
});

describe("临时段后分隔：Enter 之后两侧几何稳定，键入首字后交回结构规则", () => {
  it("第一段末 Enter：前后两条都折，只有新段是可停靠空行", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    const state = harness.state;
    expect(state.doc.toString()).toBe("123\n\n\n\n456");
    const pending = pendingSeparatorLines(state);
    // 结构规则折第 2 行；临时身份补第 4 行 —— 中间第 3 行是新段本身。
    expect(isProseSeparatorLine(state, 2)).toBe(true);
    expect(isProseSeparatorLine(state, 3)).toBe(false);
    expect(isProseSeparatorLine(state, 4)).toBe(false);
    expect(pending).toEqual([state.doc.line(4).from]);
    expect(caretOnProseSeparator(state, state.doc.line(3).from)).toBe(false);
    harness.destroy();
  });

  it("键入首字后没有双重装饰：两条间隙各自折叠，临时身份自然退役", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    harness.type("X");
    const state = harness.state;
    expect(state.doc.toString()).toBe("123\n\nX\n\n456");
    expect(isProseSeparatorLine(state, 2)).toBe(true);
    expect(isProseSeparatorLine(state, 4)).toBe(true);
    expect(pendingSeparatorLines(state)).toEqual([]);
    harness.destroy();
  });

  it("用户手写的多空行不会被临时身份长期压掉", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    harness.type("X");
    // 用户又手按两次空行：字面空行必须全部可见、可停靠（只有间隙第一条折）。
    harness.view.dispatch(
      harness.state.update({
        changes: { from: harness.state.doc.length, insert: "\n\n" },
      }),
    );
    const state = harness.state;
    expect(state.doc.toString()).toBe("123\n\nX\n\n456\n\n");
    expect(pendingSeparatorLines(state)).toEqual([]);
    harness.destroy();
  });
});

describe("Backspace 反演：紧跟新分段一次按键完整回到 Enter 之前", () => {
  const cases: Array<{ name: string; doc: string; cursor: number }> = [
    { name: "文末", doc: "123", cursor: 3 },
    { name: "段中", doc: "123", cursor: 2 },
    { name: "已有两段的第一段末", doc: "123\n\n456", cursor: 3 },
    { name: "第二段段首", doc: "123\n\n456", cursor: 5 },
    { name: "续行行首", doc: "12\n3", cursor: 3 },
    { name: "段内行末（下一行是同段续行）", doc: "123\n456", cursor: 3 },
    { name: "文档首段段首", doc: "456", cursor: 0 },
    { name: "文末带尾随换行", doc: "123\n", cursor: 3 },
    { name: "文末已有一条空行", doc: "123\n\n\n", cursor: 3 },
  ];
  it.each(cases)("$name", (item) => {
    const harness = createHarness(item.doc, item.cursor);
    expect(harness.pressEnter()).toBe(true);
    expect(harness.pressBackspace()).toBe(true);
    expect(harness.state.doc.toString()).toBe(item.doc);
    expect(harness.caret()).toBe(item.cursor);
    harness.destroy();
  });

  it("撤销序列：Cmd+Z 只撤消这一次 Enter，重做可再回", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n456");
    expect(undo(harness.view)).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    expect(harness.caret()).toBe(3);
    expect(redo(harness.view)).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n456");
    expect(harness.caret()).toBe(5);
    harness.destroy();
  });

  it("撤销反演：重做后身份仍在，Backspace 依旧一次回到 Enter 之前", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    undo(harness.view);
    redo(harness.view);
    expect(harness.pressBackspace()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    expect(harness.caret()).toBe(3);
    harness.destroy();
  });

  it("撤销 Backspace 反演后身份仍在：再按一次仍完整回到 Enter 之前", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    expect(harness.pressBackspace()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    expect(undo(harness.view)).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n\n\n456");
    expect(harness.caret()).toBe(5);
    // 身份的 invertedEffects 反演把「被删掉的本次身份」装回来了。
    expect(harness.pressBackspace()).toBe(true);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    expect(harness.caret()).toBe(3);
    harness.destroy();
  });

  it("输入过内容后不再接管（交回原生退格）", () => {
    const harness = createHarness("123", 3);
    harness.pressEnter();
    harness.type("X");
    expect(proseBackspacePlan(harness.state)).toBeNull();
    expect(harness.pressBackspace()).toBe(false);
    expect(harness.state.doc.toString()).toBe("123\n\nX");
    harness.destroy();
  });

  it("用户自己写下的空行（没有 Enter 身份）不被按形状删除", () => {
    const harness = createHarness("123\n\n456", 5);
    expect(proseBackspacePlan(harness.state)).toBeNull();
    expect(harness.pressBackspace()).toBe(false);
    expect(harness.state.doc.toString()).toBe("123\n\n456");
    harness.destroy();
  });

  it("外部整篇替换后身份失效，不误删用户字节", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    harness.view.dispatch(
      harness.state.update({
        changes: { from: 0, to: harness.state.doc.length, insert: "全新的\n\n正文" },
        selection: EditorSelection.single(0),
      }),
    );
    expect(proseBackspacePlan(harness.state)).toBeNull();
    harness.destroy();
  });

  it("源码模式下不接管退格", () => {
    const harness = createHarness("123", 3);
    harness.pressEnter();
    harness.view.dispatch({ effects: setEditorModeEffect.of("source") });
    expect(proseBackspacePlan(harness.state)).toBeNull();
    harness.destroy();
  });
});

describe("折叠行不可停靠：选区吸附与段边界落点", () => {
  it("段边界落点：上方到上一段末行行末，下方到下一段首行行首", () => {
    const harness = createHarness("123\n\n456", 5);
    const state = harness.state;
    const separator = state.doc.line(2).from;
    expect(proseSeparatorTarget(state, separator, "above")).toBe(3);
    expect(proseSeparatorTarget(state, separator, "below")).toBe(5);
    harness.destroy();
  });

  it("程序化把光标放到折叠行上会被吸附回段边界", () => {
    const harness = createHarness("123\n\n456", 5);
    const state = harness.state;
    const separator = state.doc.line(2).from;
    const snapped = snapSelectionOffProseSeparators(
      state,
      EditorSelection.single(separator),
      "below",
    );
    expect(snapped?.main.head).toBe(5);
    harness.destroy();
  });

  it("Enter 之后新段本身不吸附（它是真实可停靠的空行）", () => {
    const harness = createHarness("123\n\n456", 3);
    harness.pressEnter();
    const state = harness.state;
    expect(caretOnProseSeparator(state, harness.caret())).toBe(false);
    expect(snapSelectionOffProseSeparators(state)).toBeNull();
    harness.destroy();
  });
});

describe("键位装配：Enter / Backspace 的派发顺序", () => {
  it("结构命令之后、文末虚拟行与 defaultKeymap 之前", () => {
    const state = EditorState.create({
      doc: "123",
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
        provideWysiwygDiagnostics(new WysiwygDiagnostics()),
        editorModeField,
        markdownRangeIndexField,
        createWysiwygProjectionExtensions([]),
        keymap.of(defaultKeymap),
      ],
    });
    const bindings = state.facet(keymap);
    const indexOf = (key: string, run: unknown): number =>
      bindings.findIndex((group) =>
        group.some((binding) => binding.key === key && binding.run === run),
      );
    const enter = indexOf("Enter", proseEnterCommand);
    const backspace = indexOf("Backspace", proseBackspaceCommand);
    const defaults = indexOf(
      "Enter",
      defaultKeymap.find((binding) => binding.key === "Enter")?.run,
    );
    expect(enter).toBeGreaterThanOrEqual(0);
    expect(backspace).toBeGreaterThanOrEqual(0);
    expect(defaults).toBeGreaterThan(enter);
    expect(defaults).toBeGreaterThan(backspace);
    // 顶层正文的两条绑定必须在同一组里（同一次 `keymap.of`），且不绑 Shift-Enter。
    const group = bindings[enter];
    expect(group.some((binding) => binding.key === "Shift-Enter")).toBe(false);
    expect(
      group.some((binding) => binding.key === "Backspace" && binding.run === proseBackspaceCommand),
    ).toBe(true);
    expect(enter).toBe(backspace);
  });
});

describe("Enter 计划对文档的映射（不依赖语法树的长解析）", () => {
  it("计划给出插入区间、换行条数与块下方落点", () => {
    const state = bareState("123\n\n456");
    const plan = proseEnterPlan(state, EditorSelection.single(3).main);
    expect(plan).not.toBeNull();
    expect(plan!.from).toBe(3);
    expect(plan!.insert).toBe("\n\n");
    expect(plan!.breaks).toBe(2);
    expect(plan!.caret).toBe(5);
    expect(plan!.blockBelow).toBe(7);
  });
});
