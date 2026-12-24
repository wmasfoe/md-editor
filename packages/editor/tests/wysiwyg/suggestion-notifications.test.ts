import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { createRendererTestHarness } from "../../src/testing.ts";
import {
  acceptSuggestion,
  setSuggestionEffect,
  suggestionExtension,
} from "../../src/wysiwyg/view/suggestion.ts";
import {
  suggestionAcceptedAnnotation,
  type SuggestionAcceptedEvent,
  type SuggestionInput,
} from "../../src/wysiwyg/view/suggestion-model.ts";

function createHarness(markdown: string) {
  const document = createDocumentState({ markdown });
  const accepted: SuggestionAcceptedEvent[] = [];
  const changes: string[] = [];
  const harness = createRendererTestHarness({
    initialSnapshot: document.getSnapshot(),
    onSuggestionAccepted(event) {
      accepted.push(event);
    },
    onEditorChange(change) {
      changes.push(change.markdown);
      document.applyEditorChange(change.markdown, change.origin);
    },
    onQueuedExternalEditReady() {},
    onQueuedExternalEditCancelled() {},
  });
  return { document, harness, accepted, changes };
}

const queue = (
  items: readonly SuggestionInput["items"][number][],
  activeIndex = 0,
): SuggestionInput => ({ items, activeIndex });

describe("suggestion acceptance notifications", () => {
  it("notifies once per actual text-changing transaction and skips undo/redo", () => {
    const { harness, accepted } = createHarness("alpha beta\n");
    harness.renderer.showSuggestion(queue([{ id: "s1", from: 5, to: 5, text: "gamma " }]));

    expect(accepted).toEqual([]);
    expect(harness.renderer.acceptSuggestion()).toBe(true);
    expect(accepted).toEqual([{ id: "s1", from: 5, to: 5, text: "gamma ", originalText: "" }]);

    expect(harness.undo()).toBe(true);
    expect(harness.redo()).toBe(true);
    expect(accepted).toHaveLength(1);
  });

  it("dismissal and defensive no-op acceptance never notify", () => {
    const { harness, accepted } = createHarness("alpha beta\n");
    harness.renderer.showSuggestion(queue([{ id: "dismiss-me", from: 0, to: 5, text: "alpha" }]));
    expect(harness.renderer.dismissSuggestion()).toBe(true);
    expect(accepted).toEqual([]);

    harness.renderer.showSuggestion(queue([{ id: "noop", from: 0, to: 5, text: "alpha" }]));
    expect(harness.renderer.acceptSuggestion()).toBe(true);
    expect(accepted).toEqual([]);
    expect(harness.renderer.getSuggestion()).toBeNull();
  });

  it("queued batch items each notify once with their own opaque id", () => {
    const { harness, accepted } = createHarness("one two\n");
    harness.renderer.showSuggestion(
      queue([
        { id: "batch-1", from: 0, to: 3, text: "ONE" },
        { id: "batch-2", from: 4, to: 7, text: "TWO" },
      ]),
    );

    expect(harness.renderer.acceptSuggestion()).toBe(true);
    expect(harness.renderer.acceptSuggestion()).toBe(true);
    expect(accepted.map((event) => event.id)).toEqual(["batch-1", "batch-2"]);
    expect(accepted).toHaveLength(2);
  });

  it("first Tab positioning outside the viewport does not notify; second Tab does", () => {
    const accepted: SuggestionAcceptedEvent[] = [];
    let state = EditorState.create({
      doc: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8",
      selection: EditorSelection.cursor(0),
      extensions: [
        history(),
        suggestionExtension,
        EditorView.updateListener.of((update) => {
          for (const transaction of update.transactions) {
            if (!transaction.docChanged) continue;
            const event = transaction.annotation(suggestionAcceptedAnnotation);
            if (event) accepted.push(event);
          }
        }),
      ],
    });
    const dispatch = (spec: TransactionSpec | Transaction) => {
      const transaction = spec instanceof Transaction ? spec : state.update(spec);
      state = transaction.state;
      const update = {
        state,
        transactions: [transaction],
        docChanged: transaction.docChanged,
        selectionSet: transaction.selection !== undefined,
      } as unknown as ViewUpdate;
      for (const listener of state.facet(EditorView.updateListener)) {
        listener(update);
      }
    };
    const view = {
      get state() {
        return state;
      },
      dispatch,
      focus() {},
    } as unknown as EditorView;
    Object.defineProperty(view, "visibleRanges", {
      value: [{ from: 0, to: 10 }],
      configurable: true,
    });

    view.dispatch({
      effects: setSuggestionEffect.of(
        queue([{ id: "far", from: 35, to: 41, text: "Replacement" }]),
      ),
    });

    expect(acceptSuggestion(view)).toBe(true);
    expect(accepted).toEqual([]);

    expect(acceptSuggestion(view)).toBe(true);
    expect(accepted).toEqual([
      { id: "far", from: 35, to: 41, text: "Replacement", originalText: "Line 6" },
    ]);

    expect(undo(view)).toBe(true);
    expect(redo(view)).toBe(true);
    expect(accepted).toHaveLength(1);
  });

  it("keeps multiple editor instances isolated", () => {
    const first = createHarness("first\n");
    const second = createHarness("second\n");
    first.harness.renderer.showSuggestion(queue([{ id: "first-1", from: 0, to: 5, text: "ONE" }]));
    second.harness.renderer.showSuggestion(
      queue([{ id: "second-1", from: 0, to: 6, text: "TWO" }]),
    );

    expect(first.harness.renderer.acceptSuggestion()).toBe(true);
    expect(first.accepted.map((event) => event.id)).toEqual(["first-1"]);
    expect(second.accepted).toEqual([]);
    expect(second.harness.renderer.getSuggestion()?.items[0].id).toBe("second-1");
  });
});
