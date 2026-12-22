import { history, redo, undo, undoSelection } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  EditorSelection,
  EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  preserveTaskToggleViewport,
  toggleTaskMarkerAt,
} from "../../src/wysiwyg/editing/task-toggle.ts";

function createState(
  doc: string,
  selection: EditorSelection | EditorSelection["main"] = EditorSelection.cursor(0),
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
    ],
  });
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
  capture: (transaction: Transaction) => void,
): boolean {
  return command({
    state,
    dispatch(transaction) {
      capture(preserveTaskToggleViewport(transaction.startState, transaction));
    },
  });
}

describe("task toggle focus and history viewport stability", () => {
  it("focuses the editor after pointer toggle without moving the selection", () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    const { state: toggled, focusCount } = toggleAt(createState(doc, selection), 1);

    expect(focusCount).toBe(1);
    expect(toggled.doc.toString()).toBe(doc.replace("- [ ] Bottom task", "- [x] Bottom task"));
    expect(toggled.selection.main.eq(selection)).toBe(true);
  });

  it("clears scrollIntoView only for undo/redo transactions that are exact task toggles", () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    let state = toggleAt(createState(doc, selection), 1).state;

    let undoTransaction: Transaction | null = null;
    expect(runHistoryCommand(state, undo, (transaction) => (undoTransaction = transaction))).toBe(
      true,
    );
    expect(undoTransaction!.scrollIntoView).toBe(false);
    state = undoTransaction!.state;
    expect(state.doc.toString()).toBe(doc);
    expect(state.selection.main.eq(selection)).toBe(true);

    let redoTransaction: Transaction | null = null;
    expect(runHistoryCommand(state, redo, (transaction) => (redoTransaction = transaction))).toBe(
      true,
    );
    expect(redoTransaction!.scrollIntoView).toBe(false);
    state = redoTransaction!.state;
    expect(state.doc.toString()).toBe(doc.replace("- [ ] Bottom task", "- [x] Bottom task"));
    expect(state.selection.main.eq(selection)).toBe(true);
  });

  it("leaves scrollIntoView untouched for normal edits and mixed history transactions", () => {
    const doc = "- [ ] Top task\n";
    let state = createState(doc, EditorSelection.cursor(doc.length));
    state = state.update({
      changes: { from: doc.length, insert: " tail" },
      userEvent: "input.type",
    }).state;

    let normalUndo: Transaction | null = null;
    expect(
      undo({
        state,
        dispatch(transaction) {
          normalUndo = transaction;
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(normalUndo!.scrollIntoView).toBe(true);
    expect(state.doc.toString()).toBe(doc);

    const marker = state.field(markdownRangeIndexField).byKind("task")[0]!.markerRanges[0]!;
    state = state.update({
      changes: [
        { from: marker.from, to: marker.to, insert: "[x]" },
        { from: 0, to: 0, insert: "X" },
      ],
      userEvent: "input.type",
    }).state;

    let mixedUndo: Transaction | null = null;
    expect(
      undo({
        state,
        dispatch(transaction) {
          mixedUndo = transaction;
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(mixedUndo!.scrollIntoView).toBe(true);
  });

  it("keeps selection-only undo scrolling behavior unchanged", () => {
    const doc = "plain text\n";
    let state = createState(doc, EditorSelection.cursor(0));
    state = state.update({
      selection: EditorSelection.cursor(4),
      userEvent: "select.pointer",
    }).state;
    let selectionUndo: Transaction | null = null;
    expect(
      undoSelection({
        state,
        dispatch(transaction) {
          selectionUndo = transaction;
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(selectionUndo!.scrollIntoView).toBe(true);
  });
});
