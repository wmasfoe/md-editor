// @vitest-environment jsdom
if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
// jsdom 没有布局高度；给 scroller 一个非零视口高度，让 EditorView.measure 进入
// scrollTarget → scrollHandler 的真实滚动处理分支（不改 CodeMirror 私有字段）。
if (typeof HTMLElement !== "undefined") {
  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList?.contains("cm-scroller")) return 600;
      return originalClientHeight?.get?.call(this) ?? 0;
    },
  });
}
import { history, redoSelection, undoSelection } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Prec, type SelectionRange } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  taskToggleHistoryScrollField,
  toggleTaskMarkerAt,
} from "../../src/wysiwyg/editing/task-toggle.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";

interface ViewHarness {
  readonly view: EditorView;
  readonly diagnostics: WysiwygDiagnostics;
  readonly scrollHandlers: string[];
  dispose(): void;
}

const harnesses: ViewHarness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    harness.dispose();
  }
});

function createViewHarness(
  doc: string,
  selection: SelectionRange = EditorSelection.cursor(0),
): ViewHarness {
  const diagnostics = new WysiwygDiagnostics();
  const scrollHandlers: string[] = [];
  const parent = document.createElement("div");
  document.body.append(parent);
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
      Prec.highest(
        EditorView.scrollHandler.of(() => {
          scrollHandlers.push("observer");
          return false;
        }),
      ),
      createWysiwygProjectionExtensions(["blocks"]),
      Prec.lowest(
        EditorView.scrollHandler.of(() => {
          scrollHandlers.push("default");
          return false;
        }),
      ),
    ],
  });
  const view = new EditorView({ state, parent });
  const harness: ViewHarness = {
    view,
    diagnostics,
    scrollHandlers,
    dispose() {
      view.destroy();
      parent.remove();
    },
  };
  harnesses.push(harness);
  return harness;
}

async function settleView(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

function toggleTask(view: EditorView, taskIndex: number): void {
  const task = view.state.field(markdownRangeIndexField).byKind("task")[taskIndex]!;
  const marker = task.markerRanges[0]!;
  expect(toggleTaskMarkerAt(view, { recordId: task.id, from: marker.from, to: marker.to })).toBe(
    true,
  );
}

describe("task toggle history scroll guard on real EditorView", () => {
  it("redoSelection on a task toggle uses the original transaction and suppresses only its scroll", async () => {
    const doc = "- [ ] Top task\n\n- [ ] Bottom task\n";
    const selection = EditorSelection.cursor(doc.indexOf("Top task"));
    const harness = createViewHarness(doc, selection);
    const { view, scrollHandlers } = harness;
    toggleTask(view, 1);
    await settleView();
    expect(view.state.doc.toString()).toBe(doc.replace("- [ ] Bottom task", "- [x] Bottom task"));
    expect(view.state.field(taskToggleHistoryScrollField)).toBe(false);

    view.scrollDOM.scrollTop = 320;
    scrollHandlers.length = 0;
    const beforeUndo = harness.diagnostics.snapshot();
    expect(undoSelection(view)).toBe(true);
    await settleView();
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.state.selection.main.eq(selection)).toBe(true);
    expect(view.state.field(taskToggleHistoryScrollField)).toBe(true);
    expect(scrollHandlers).toEqual(["observer"]);
    expect(view.scrollDOM.scrollTop).toBe(320);
    expect(harness.diagnostics.snapshot().dirtyBlockRebuildCount).toBe(
      beforeUndo.dirtyBlockRebuildCount + 1,
    );

    scrollHandlers.length = 0;
    const beforeRedo = harness.diagnostics.snapshot();
    expect(redoSelection(view)).toBe(true);
    await settleView();
    expect(view.state.doc.toString()).toBe(doc.replace("- [ ] Bottom task", "- [x] Bottom task"));
    expect(view.state.selection.main.eq(selection)).toBe(true);
    expect(view.state.field(taskToggleHistoryScrollField)).toBe(true);
    expect(scrollHandlers).toEqual(["observer"]);
    expect(view.scrollDOM.scrollTop).toBe(320);
    expect(harness.diagnostics.snapshot().dirtyBlockRebuildCount).toBe(
      beforeRedo.dirtyBlockRebuildCount + 1,
    );
  });

  it("keeps default scroll path for pure selection history on a real EditorView", async () => {
    const harness = createViewHarness("plain text\n", EditorSelection.cursor(0));
    const { view, scrollHandlers } = harness;
    view.dispatch({
      selection: EditorSelection.cursor(4),
      userEvent: "select.pointer",
    });
    await settleView();

    scrollHandlers.length = 0;
    expect(undoSelection(view)).toBe(true);
    await settleView();
    expect(view.state.doc.toString()).toBe("plain text\n");
    expect(view.state.selection.main.head).toBe(0);
    expect(view.state.field(taskToggleHistoryScrollField)).toBe(false);
    expect(scrollHandlers).toEqual(["observer", "default"]);

    scrollHandlers.length = 0;
    expect(redoSelection(view)).toBe(true);
    await settleView();
    expect(view.state.doc.toString()).toBe("plain text\n");
    expect(view.state.selection.main.head).toBe(4);
    expect(view.state.field(taskToggleHistoryScrollField)).toBe(false);
    expect(scrollHandlers).toEqual(["observer", "default"]);
  });
});
