// @vitest-environment jsdom
import { history, redo, redoSelection, undo, undoSelection } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  taskToggleHistoryScrollField,
  taskToggleHistoryScrollGuard,
  toggleTaskMarkerAt,
} from "../../src/wysiwyg/editing/task-toggle.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";

interface Harness {
  readonly state: EditorState;
  readonly diagnostics: WysiwygDiagnostics;
}

function createHarness(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
): Harness {
  const diagnostics = new WysiwygDiagnostics();
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      // 生产 WYSIWYG 装配包含 virtualTrailingLineExtension / armVirtualTrailingLineOnCaret
      // 与任务历史滚动守卫；测试直接复用真实装配。
      createWysiwygProjectionExtensions(["blocks"]),
    ],
  });
  return { state, diagnostics };
}

function toggleAt(
  state: EditorState,
  taskIndex = 0,
): { readonly state: EditorState; readonly focusCount: number } {
  const task = state.field(markdownRangeIndexField).byKind("task")[taskIndex]!;
  const marker = task.markerRanges[0]!;
  let nextState = state;
  let focusCount = 0;
  const view = {
    state,
    composing: false,
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      nextState = state.update(spec).state;
    },
    focus() {
      focusCount += 1;
    },
  } as unknown as EditorView;
  expect(toggleTaskMarkerAt(view, { recordId: task.id, from: marker.from, to: marker.to })).toBe(
    true,
  );
  return { state: nextState, focusCount };
}

function runHistoryCommand(
  state: EditorState,
  command: StateCommand,
): { readonly handled: boolean; readonly transaction: Transaction | null } {
  let captured: Transaction | null = null;
  const handled = command({
    state,
    dispatch(transaction) {
      captured = transaction;
    },
  });
  return { handled, transaction: captured };
}

const SCROLL_OPTIONS = {
  x: "nearest",
  y: "nearest",
  xMargin: 0,
  yMargin: 0,
} as const;

/** 运行实际注册在 state 上的 scrollHandler 链；返回是否有人声明已处理滚动。 */
function runScrollHandlers(state: EditorState): boolean {
  const view = { state } as unknown as EditorView;
  for (const handler of state.facet(EditorView.scrollHandler)) {
    if (handler(view, state.selection.main, SCROLL_OPTIONS)) {
      return true;
    }
  }
  return false;
}

function expectScrollSuppressedOnce(state: EditorState): void {
  expect(state.field(taskToggleHistoryScrollField)).toBe(true);
  expect(runScrollHandlers(state)).toBe(true);
  // 同一状态被消费一次后不得吞掉后续正常滚动请求。
  expect(runScrollHandlers(state)).toBe(false);
}

function expectScrollAllowed(state: EditorState): void {
  expect(state.field(taskToggleHistoryScrollField)).toBe(false);
  expect(runScrollHandlers(state)).toBe(false);
}

describe("task toggle focus and history viewport stability", () => {
  it("focuses the editor after pointer toggle without moving the selection", () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    const { state: toggled, focusCount } = toggleAt(createHarness(doc, selection).state, 1);

    expect(focusCount).toBe(1);
    expect(toggled.doc.toString()).toBe(doc.replace("- [ ] Bottom task", "- [x] Bottom task"));
    expect(toggled.selection.main.eq(selection)).toBe(true);
    // 正常勾选事务本身不是历史撤销/重做，不触发视口抑制。
    expectScrollAllowed(toggled);
  });

  it("marks undo/redo and undoSelection/redoSelection task history and suppresses scroll once", () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    const checkedDoc = doc.replace("- [ ] Bottom task", "- [x] Bottom task");
    let state = toggleAt(createHarness(doc, selection).state, 1).state;

    const undoResult = runHistoryCommand(state, undo);
    expect(undoResult.handled).toBe(true);
    expect(undoResult.transaction!.scrollIntoView).toBe(true);
    state = undoResult.transaction!.state;
    expect(state.doc.toString()).toBe(doc);
    expect(state.selection.main.eq(selection)).toBe(true);
    expectScrollSuppressedOnce(state);

    const redoResult = runHistoryCommand(state, redo);
    expect(redoResult.handled).toBe(true);
    expect(redoResult.transaction!.scrollIntoView).toBe(true);
    state = redoResult.transaction!.state;
    expect(state.doc.toString()).toBe(checkedDoc);
    expect(state.selection.main.eq(selection)).toBe(true);
    expectScrollSuppressedOnce(state);

    const undoSelectionResult = runHistoryCommand(state, undoSelection);
    expect(undoSelectionResult.handled).toBe(true);
    expect(undoSelectionResult.transaction!.scrollIntoView).toBe(true);
    state = undoSelectionResult.transaction!.state;
    expect(state.doc.toString()).toBe(doc);
    expect(state.selection.main.eq(selection)).toBe(true);
    expectScrollSuppressedOnce(state);

    const redoSelectionResult = runHistoryCommand(state, redoSelection);
    expect(redoSelectionResult.handled).toBe(true);
    expect(redoSelectionResult.transaction!.scrollIntoView).toBe(true);
    state = redoSelectionResult.transaction!.state;
    expect(state.doc.toString()).toBe(checkedDoc);
    expect(state.selection.main.eq(selection)).toBe(true);
    expectScrollSuppressedOnce(state);
  });

  it("keeps default scroll behavior for normal edits, mixed history, and pure selection history", () => {
    const doc = "- [ ] Top task\n";
    let state = createHarness(doc, EditorSelection.cursor(doc.length)).state;
    state = state.update({
      changes: { from: doc.length, insert: " tail" },
      userEvent: "input.type",
    }).state;

    const normalUndo = runHistoryCommand(state, undo);
    expect(normalUndo.handled).toBe(true);
    expect(normalUndo.transaction!.scrollIntoView).toBe(true);
    state = normalUndo.transaction!.state;
    expect(state.doc.toString()).toBe(doc);
    expectScrollAllowed(state);

    const normalRedo = runHistoryCommand(state, redo);
    expect(normalRedo.handled).toBe(true);
    expect(normalRedo.transaction!.scrollIntoView).toBe(true);
    state = normalRedo.transaction!.state;
    expectScrollAllowed(state);

    const marker = state.field(markdownRangeIndexField).byKind("task")[0]!.markerRanges[0]!;
    state = state.update({
      changes: [
        { from: marker.from, to: marker.to, insert: "[x]" },
        { from: 0, to: 0, insert: "X" },
      ],
      userEvent: "input.type",
    }).state;
    const mixedUndo = runHistoryCommand(state, undo);
    expect(mixedUndo.handled).toBe(true);
    expect(mixedUndo.transaction!.scrollIntoView).toBe(true);
    expectScrollAllowed(mixedUndo.transaction!.state);

    // 纯选区历史：docChanged=false，不进入任务历史抑制；默认滚动/选区撤销行为保持。
    let selectionState = createHarness("plain text\n", EditorSelection.cursor(0)).state;
    selectionState = selectionState.update({
      selection: EditorSelection.cursor(4),
      userEvent: "select.pointer",
    }).state;
    const selectionUndo = runHistoryCommand(selectionState, undoSelection);
    expect(selectionUndo.handled).toBe(true);
    expect(selectionUndo.transaction!.docChanged).toBe(false);
    expect(selectionUndo.transaction!.scrollIntoView).toBe(true);
    expectScrollAllowed(selectionUndo.transaction!.state);
    const selectionRedo = runHistoryCommand(selectionUndo.transaction!.state, redoSelection);
    expect(selectionRedo.handled).toBe(true);
    expect(selectionRedo.transaction!.docChanged).toBe(false);
    expect(selectionRedo.transaction!.scrollIntoView).toBe(true);
    expectScrollAllowed(selectionRedo.transaction!.state);
  });

  it("computes the state and range index exactly once per task history transaction with production extender", () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    const harness = createHarness(doc, selection);
    const checkedDoc = doc.replace("- [ ] Bottom task", "- [x] Bottom task");
    let state = toggleAt(harness.state, 1).state;
    expect(state.field(taskToggleHistoryScrollField)).toBe(false);

    const runAndAssertSingleCompute = (command: StateCommand, expectedDoc: string): EditorState => {
      const before = harness.diagnostics.snapshot();
      let deltaAtDispatch: number | null = null;
      let captured: Transaction | null = null;
      const handled = command({
        state,
        dispatch(transaction) {
          captured = transaction;
          deltaAtDispatch =
            harness.diagnostics.snapshot().dirtyBlockRebuildCount - before.dirtyBlockRebuildCount;
        },
      });
      expect(handled).toBe(true);
      expect(captured).not.toBeNull();
      // 生产 transactionExtender（armVirtualTrailingLineOnCaret）在历史事务构建时已读取
      // 一次 state；dispatch 时不得再重建/重复更新 range index。
      expect(deltaAtDispatch).toBe(1);
      expect(captured!.scrollIntoView).toBe(true);
      const nextState = captured!.state;
      const after = harness.diagnostics.snapshot();
      expect(nextState.doc.toString()).toBe(expectedDoc);
      expect(nextState.field(taskToggleHistoryScrollField)).toBe(true);
      expect(after.dirtyBlockRebuildCount - before.dirtyBlockRebuildCount).toBe(1);
      expect(after.fullIndexBuildCount).toBe(before.fullIndexBuildCount);
      // 再次读取已缓存的 transaction.state 不得触发第二次字段更新。
      expect(captured!.state).toBe(nextState);
      expect(harness.diagnostics.snapshot().dirtyBlockRebuildCount).toBe(
        after.dirtyBlockRebuildCount,
      );
      return nextState;
    };

    state = runAndAssertSingleCompute(undo, doc);
    state = runAndAssertSingleCompute(redo, checkedDoc);
    state = runAndAssertSingleCompute(undoSelection, doc);
    state = runAndAssertSingleCompute(redoSelection, checkedDoc);
    expect(state.field(taskToggleHistoryScrollField)).toBe(true);
    // 后续普通历史事务仍可正常滚动（guard 未吞掉非任务历史）。
    state = state.update({
      changes: { from: state.doc.length, insert: "tail" },
      userEvent: "input.type",
    }).state;
    const normalUndo = runHistoryCommand(state, undo);
    expect(normalUndo.handled).toBe(true);
    expect(normalUndo.transaction!.scrollIntoView).toBe(true);
    expectScrollAllowed(normalUndo.transaction!.state);
  });

  it("mounts the scroll guard in production projection extensions", () => {
    const { state } = createHarness("- [ ] Task\n");
    expect(state.facet(EditorView.scrollHandler).length).toBeGreaterThan(0);
    expect(taskToggleHistoryScrollGuard).toBeDefined();
  });
});
