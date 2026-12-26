// @vitest-environment jsdom
import { redo, redoDepth, undoDepth } from "@codemirror/commands";
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorEditorBridge,
  type CodeMirrorEditorExternalEditSettlement,
} from "../../src/bridge.ts";

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function setup(
  markdown = "中文ABC",
  onSettled?: (result: CodeMirrorEditorExternalEditSettlement) => void,
  mode?: EditorMode,
) {
  const state = createDocumentState({ markdown, mode });
  const parent = document.body.appendChild(document.createElement("div"));
  const accepted = vi.fn();
  const onSyncError = vi.fn();
  const settlements: CodeMirrorEditorExternalEditSettlement[] = [];
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: state,
    onSyncError,
    onSuggestionAccepted: accepted,
    onQueuedExternalEditResult(result) {
      settlements.push(result);
      onSettled?.(result);
    },
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const { ports } = bridge;
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const request = (operationId: string, next: string, signal?: AbortSignal) => {
    const { documentGeneration, contentRevision } = state.getSnapshot();
    return {
      operationId,
      markdown: next,
      signal,
      expectedGeneration: documentGeneration,
      expectedContentRevision: contentRevision,
      selection: "end" as const,
    };
  };
  function queue(operationId: string, next = operationId, signal?: AbortSignal) {
    const result = ports.applyExternalEdit(request(operationId, next, signal));
    expect(result.status).toBe("queued-composition");
    if (result.status !== "queued-composition") throw new Error("Expected a queued edit");
    return result;
  }
  function composition(phase: "start" | "end") {
    view.contentDOM.dispatchEvent(new CompositionEvent(`composition${phase}`, { bubbles: true }));
  }
  return {
    bridge,
    state,
    view,
    ports,
    accepted,
    onSyncError,
    settlements,
    request,
    queue,
    composition,
  };
}

function selectionWrite(ports: ReturnType<typeof setup>["ports"], replacement: string) {
  const target = ports.getSelectionSnapshot();
  return { ...target, originalText: target.text, replacement };
}

describe.each(["source", "wysiwyg"] as const)("selection replacement in %s", (mode) => {
  it("rejects writes after the target becomes read-only without changing selection or history", () => {
    const { ports, state, view } = setup("sample", undefined, mode);
    view.dispatch({ changes: { from: 6, insert: "!" } });
    expect(ports.undo()).toBe(true);
    ports.setSelection(2, 4);
    const request = { ...selectionWrite(ports, "BLOCK"), highlightInserted: true };
    expect(request.originalText).toBe("mp");
    ports.setSelection(5, 1);
    const lock = new Compartment();
    view.dispatch({ effects: StateEffect.appendConfig.of(lock.of(EditorState.readOnly.of(true))) });
    const before = state.getSnapshot();
    const viewBefore = view.state;
    const selection = ports.getSelectionSnapshot();
    expect(redoDepth(viewBefore)).toBe(1);

    for (const replacement of ["BLOCK", ""]) {
      expect(ports.applySelectionReplacement({ ...request, replacement })).toEqual({
        status: "rejected",
      });
    }
    expect(state.getSnapshot()).toBe(before);
    expect(view.state).toBe(viewBefore);
    expect(view.state.doc.toString()).toBe("sample");
    expect(ports.getSelectionSnapshot()).toEqual(selection);
    expect(undoDepth(view.state)).toBe(0);
    expect(redoDepth(view.state)).toBe(1);
    expect(view.contentDOM.querySelector("[data-insertion-highlight]")).toBeNull();

    // The same snapshot is still valid after unlocking, even with DOM input disabled.
    view.dispatch({ effects: lock.reconfigure(EditorView.editable.of(false)) });
    expect(view.state.facet(EditorView.editable)).toBe(false);
    expect(ports.applySelectionReplacement(request).status).toBe("applied");
    expect(state.getSnapshot().markdown).toBe("saBLOCKle");
    expect(view.contentDOM.querySelector("[data-insertion-highlight]")?.textContent).toBe("BLOCK");
    expect(ports.undo()).toBe(true);
    expect(state.getSnapshot().markdown).toBe("sample");
    expect(ports.undo()).toBe(false);
  });

  it("keeps an earlier highlight when a new write is rejected", () => {
    const { ports, view } = setup("Sample", undefined, mode);
    ports.setSelection(0, 1);
    expect(
      ports.applySelectionReplacement({
        ...selectionWrite(ports, "s"),
        highlightInserted: true,
      }).status,
    ).toBe("applied");
    ports.setSelection(2, 4);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
    const mark = view.contentDOM.querySelector("[data-insertion-highlight]");
    expect(mark?.textContent).toBe("s");
    expect(
      ports.applySelectionReplacement({
        ...selectionWrite(ports, "new"),
        highlightInserted: true,
      }),
    ).toEqual({ status: "rejected" });
    expect(view.contentDOM.querySelector("[data-insertion-highlight]")).toBe(mark);
    expect(undoDepth(view.state)).toBe(1);
  });

  it("preserves validation precedence and never queues a replacement during composition", async () => {
    const { ports, view, state, composition, settlements } = setup("sample", undefined, mode);
    ports.setSelection(2, 4);
    const request = selectionWrite(ports, "next");
    const lock = new Compartment();
    view.dispatch({ effects: StateEffect.appendConfig.of(lock.of(EditorState.readOnly.of(true))) });
    const before = state.getSnapshot();
    expect(ports.applySelectionReplacement({ ...request, replacement: "mp" })).toEqual({
      status: "noop",
    });
    composition("start");
    expect(ports.applySelectionReplacement({ ...request, originalText: "xx" })).toEqual({
      status: "stale",
      reason: "original-text",
    });
    expect(ports.applySelectionReplacement(request)).toEqual({ status: "composing" });
    view.dispatch({ effects: lock.reconfigure([]) });
    composition("end");
    // Let the DOM flush and the renderer’s composition-end microtask finish.
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(ports.isComposing()).toBe(false);
    expect(state.getSnapshot()).toBe(before);
    expect(view.state.doc.toString()).toBe("sample");
    expect(undoDepth(view.state)).toBe(0);
    expect(settlements).toEqual([]);
  });
});

describe("confirmed document edits", () => {
  it("rejects reserved selection, typography and suggestion writes before changing view or history", () => {
    const editor = setup();
    const { ports, view, state, accepted, onSyncError } = editor;
    ports.setSelection(0, 5);
    const plan = ports.planCjkTypography();
    expect(plan.status).toBe("planned");
    if (plan.status !== "planned") throw new Error("Expected a plan");
    const lock = state.reserveExternalEdit(editor.request("hold", ""));
    if (lock.status !== "reserved") throw new Error("Expected a reservation");
    ports.showSuggestion({ items: [{ id: "accepted-edit", from: 0, to: 5, text: "suggested" }] });
    ports.acceptSuggestion(); // The first activation may only reveal the suggestion.
    const before = state.getSnapshot();
    const viewBefore = view.state;

    expect(ports.applySelectionReplacement(selectionWrite(ports, "replacement"))).toEqual({
      status: "rejected",
    });
    expect(ports.applyCjkTypographyPlan(plan.plan)).toEqual({ status: "rejected" });
    expect(ports.acceptSuggestion()).toBe(false);
    expect(view.state).toBe(viewBefore);
    expect(state.getSnapshot()).toBe(before);
    expect(onSyncError).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();

    state.releaseExternalEdit(lock.reservation, "cancelled");
    expect(ports.acceptSuggestion()).toBe(true);
    expect(state.getSnapshot().markdown).toBe("suggested");
    expect(view.state.doc.toString()).toBe("suggested");
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveBeenCalledWith(expect.objectContaining({ text: "suggested" }));
    expect(ports.undo()).toBe(true);
    expect(redo(view)).toBe(true);
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it("does not count typing a suggestion's text or replaying that edit as an acceptance", () => {
    const { accepted, ports, state, view } = setup("abc");
    ports.setSelection(3, 3);
    ports.showSuggestion({ items: [{ id: "manual", from: 3, to: 3, text: " typed" }] });
    view.dispatch({ changes: { from: 3, insert: " typed" }, userEvent: "input.type" });
    expect(state.getSnapshot().markdown).toBe("abc typed");
    expect(accepted).not.toHaveBeenCalled();
    expect(ports.undo()).toBe(true);
    expect(ports.redo()).toBe(true);
    expect(accepted).not.toHaveBeenCalled();
  });

  it("reports formatting and history only after the actual editor transaction commits", () => {
    const editor = setup("alpha");
    const { ports, state, view } = editor;
    ports.setSelection(0, 5);
    expect(ports.executeFormatting("format.bold")).toBe(true);
    expect(state.getSnapshot().markdown).toBe("**alpha**");
    expect(ports.getSelectionSnapshot()).toMatchObject({ from: 2, to: 7, text: "alpha" });

    const lock = state.reserveExternalEdit(editor.request("hold-format", ""));
    if (lock.status !== "reserved") throw new Error("Expected a reservation");
    const before = view.state;
    expect(ports.executeFormatting("format.bold")).toBe(false);
    expect(ports.undo()).toBe(false);
    expect(view.state).toBe(before);

    state.releaseExternalEdit(lock.reservation, "cancelled");
    expect(ports.executeFormatting("format.bold")).toBe(true);
    expect(state.getSnapshot().markdown).toBe("alpha");
    expect(ports.getSelectionSnapshot().text).toBe("alpha");
    expect(ports.undo()).toBe(true);
    expect(state.getSnapshot().markdown).toBe("**alpha**");
    expect(ports.redo()).toBe(true);
    expect(state.getSnapshot().markdown).toBe("alpha");
    expect(ports.redo()).toBe(false);
  });

  it("rejects a local edit invoked from a core listener and permits a retry", () => {
    const { ports, state, view } = setup("abc");
    ports.setSelection(0, 3);
    const reenter = vi.fn(() => ({
      result: ports.applySelectionReplacement(selectionWrite(ports, "nested")),
      markdown: view.state.doc.toString(),
    }));
    const unsubscribe = state.subscribeSnapshot(reenter);
    expect(ports.applySelectionReplacement(selectionWrite(ports, "first")).status).toBe("applied");
    unsubscribe();
    expect(reenter.mock.results[0]?.value).toEqual({
      result: { status: "rejected" },
      markdown: "first",
    });
    ports.setSelection(0, 5);
    expect(ports.applySelectionReplacement(selectionWrite(ports, "retry")).status).toBe("applied");
    expect(state.getSnapshot().markdown).toBe("retry");
  });

  it("rejects an altered transaction without installing its effects", () => {
    const { ports, state, view, accepted } = setup("abc");
    ports.setSelection(0, 3);
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorState.transactionFilter.of((transaction) =>
          transaction.docChanged ? [] : transaction,
        ),
      ),
    });
    const before = view.state;
    expect(ports.applySelectionReplacement(selectionWrite(ports, "outside"))).toEqual({
      status: "rejected",
    });
    expect(view.state).toBe(before);
    expect(state.getSnapshot().markdown).toBe("abc");
    expect(accepted).not.toHaveBeenCalled();
  });

  it("rejects identical snapshots from another instance and normalizes CRLF before setting the caret", () => {
    const a = setup();
    const b = setup();
    a.ports.setSelection(0, 5);
    b.ports.setSelection(0, 5);
    const target = selectionWrite(a.ports, "a\r\nb\rc");
    const plan = a.ports.planCjkTypography();
    expect(b.ports.applySelectionReplacement(target)).toEqual({
      status: "stale",
      reason: "document",
    });
    if (plan.status !== "planned") throw new Error("Expected a plan");
    expect(b.ports.applyCjkTypographyPlan(plan.plan)).toEqual({
      status: "stale",
      reason: "document",
    });
    expect(a.ports.applySelectionReplacement(target)).toMatchObject({
      status: "applied",
      insertedLength: 5,
    });
    expect(a.ports.getSelectionSnapshot().head).toBe(5);
    expect(a.state.getSnapshot().markdown).toBe("a\nb\nc");
    expect(a.ports.applySelectionReplacement(target)).toEqual({
      status: "stale",
      reason: "document",
    });
    expect(a.ports.undo()).toBe(true);
    a.ports.setSelection(0, 5);
    expect(a.ports.applySelectionReplacement(selectionWrite(a.ports, "中文ABC"))).toEqual({
      status: "noop",
    });
    expect(a.ports.applySelectionReplacement(selectionWrite(a.ports, "")).status).toBe("applied");
    expect(a.state.getSnapshot().markdown).toBe("");
    expect(a.ports.undo()).toBe(true);
    expect(a.state.getSnapshot().markdown).toBe("中文ABC");
  });
});

describe("queued external edit settlement", () => {
  it("settles a superseded request and a reentrantly destroyed replacement with their own IDs", async () => {
    const editor = setup("before", (result) => {
      if (result.status === "cancelled" && result.reason === "superseded") editor.bridge.destroy();
    });
    editor.composition("start");
    const first = editor.queue("first");
    const second = editor.queue("second");
    await expect(first.settled).resolves.toEqual({
      status: "cancelled",
      reason: "superseded",
      operationId: "first",
    });
    await expect(second.settled).resolves.toEqual({
      status: "cancelled",
      reason: "destroyed",
      operationId: "second",
    });
    expect(editor.settlements.map((result) => result.operationId)).toEqual(["first", "second"]);
    expect(editor.state.getSnapshot().markdown).toBe("before");
  });

  it("defers image text and caret together, then resolves the image operation", async () => {
    const editor = setup("abc");
    editor.ports.setSelection(1, 1);
    const insert = editor.ports.prepareImageInsertion();
    editor.composition("start");
    const result = insert({ src: "a.png", alt: "" });
    expect(result.status).toBe("queued-composition");
    if (result.status !== "queued-composition") throw new Error("Expected a queued image");
    expect(editor.ports.getSelectionSnapshot().head).toBe(1);
    expect(editor.state.getSnapshot().markdown).toBe("abc");
    editor.composition("end");
    await expect(result.settled).resolves.toMatchObject({
      status: "applied",
      operationId: result.operationId,
    });
    expect(editor.ports.getSelectionSnapshot().head).toBe(11);
    expect(editor.state.getSnapshot().markdown).toBe("a![](a.png)bc");
  });

  it("rechecks the installed queue after a callback supersedes it again", async () => {
    let reentrant: ReturnType<ReturnType<typeof setup>["queue"]> | undefined;
    const editor = setup("before", (result) => {
      if (result.operationId === "first") reentrant = editor.queue("third");
    });
    editor.composition("start");
    const first = editor.queue("first");
    const second = editor.queue("second");
    editor.composition("end");
    await expect(first.settled).resolves.toMatchObject({
      status: "cancelled",
      operationId: "first",
    });
    await expect(second.settled).resolves.toMatchObject({
      status: "cancelled",
      operationId: "second",
    });
    await expect(reentrant?.settled).resolves.toMatchObject({
      status: "applied",
      operationId: "third",
    });
    expect(editor.settlements.map((result) => result.operationId)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(editor.state.getSnapshot().markdown).toBe("third");
    expect(editor.view.state.doc.toString()).toBe("third");
  });

  it("contains callback failures and settles another queued request normally", async () => {
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const editor = setup("before", () => {
        throw new Error("host callback failed");
      });
      editor.composition("start");
      const next = editor.queue("first", "a\r\nb");
      editor.composition("end");
      await expect(next.settled).resolves.toMatchObject({
        status: "applied",
        operationId: "first",
      });
      expect(editor.state.getSnapshot().markdown).toBe("a\nb");
      expect(editor.ports.getSelectionSnapshot().head).toBe(3);
      editor.composition("start");
      const last = editor.queue("last");
      editor.composition("end");
      await expect(last.settled).resolves.toMatchObject({ status: "applied", operationId: "last" });
      expect(editor.settlements.map((result) => result.operationId)).toEqual(["first", "last"]);
      expect(diagnostic).toHaveBeenCalledTimes(2);
    } finally {
      diagnostic.mockRestore();
    }
  });

  it("keeps the committed settlement after abort, later edits and destruction", async () => {
    const editor = setup("before");
    const controller = new AbortController();
    editor.composition("start");
    const queued = editor.queue("complete", "after", controller.signal);
    expect(editor.settlements).toEqual([]);
    expect(editor.state.getSnapshot().markdown).toBe("before");
    editor.composition("end");
    const settled = await queued.settled;
    expect(settled).toMatchObject({ status: "applied", operationId: "complete" });
    expect(editor.view.state.doc.toString()).toBe("after");
    expect(editor.state.getSnapshot().markdown).toBe("after");

    controller.abort();
    editor.state.replaceDocument({ markdown: "another" }, { kind: "command", commandId: "test" });
    editor.bridge.destroy();
    await expect(queued.settled).resolves.toBe(settled);
    expect(editor.settlements).toHaveLength(1);
    expect(editor.settlements[0]).toBe(settled);
  });

  it("prioritizes explicit abort over staleness without turning IME input into edit feedback", async () => {
    const editor = setup("a");
    const controller = new AbortController();
    const original = editor.request("already-aborted", "outside", controller.signal);
    const snapshots: string[] = [];
    const unsubscribe = editor.state.subscribeSnapshot(() => {
      snapshots.push(editor.state.getSnapshot().markdown);
    });
    cleanup.push(unsubscribe);

    editor.ports.setSelection(1, 1);
    editor.ports.showSuggestion({ items: [{ id: "suggested", from: 1, to: 1, text: "你好" }] });
    editor.composition("start");
    const queued = editor.queue("queued", "outside", controller.signal);
    expect(editor.ports.acceptSuggestion()).toBe(false);
    editor.view.dispatch({ changes: { from: 1, insert: "你" }, userEvent: "input.type.compose" });
    editor.view.dispatch({ changes: { from: 2, insert: "好" }, userEvent: "input.type.compose" });
    expect(snapshots.slice(-2)).toEqual(["a你", "a你好"]);
    expect(editor.state.getSnapshot().contentRevision).toBeGreaterThan(
      original.expectedContentRevision,
    );
    expect(editor.settlements).toEqual([]);
    expect(editor.accepted).not.toHaveBeenCalled();

    controller.abort();
    editor.composition("end");
    const cancelled = { status: "cancelled", reason: "aborted" };
    await expect(queued.settled).resolves.toMatchObject({ ...cancelled, operationId: "queued" });
    expect(editor.ports.applyExternalEdit(original)).toMatchObject({
      ...cancelled,
      operationId: "already-aborted",
    });
    expect(editor.settlements).toEqual([{ ...cancelled, operationId: "queued" }]);
    expect(editor.accepted).not.toHaveBeenCalled();
    expect(editor.state.getSnapshot().markdown).toBe("a你好");
    expect(editor.view.state.doc.toString()).toBe("a你好");
  });

  it.each(["aborted", "document-replaced", "stale", "noop"] as const)(
    "settles %s exactly once",
    async (scenario) => {
      const editor = setup("before");
      const abort = new AbortController();
      editor.composition("start");
      const queued = editor.queue("edit", scenario === "noop" ? "before" : "after", abort.signal);
      switch (scenario) {
        case "aborted":
          abort.abort();
          break;
        case "document-replaced":
          editor.state.replaceDocument({ markdown: "new" }, { kind: "command", commandId: "test" });
          break;
        case "stale":
          editor.view.dispatch({ changes: { from: 0, insert: "IME " } });
          break;
      }
      editor.composition("end");
      await expect(queued.settled).resolves.toMatchObject({
        status: scenario === "aborted" || scenario === "document-replaced" ? "cancelled" : scenario,
        operationId: "edit",
      });
      editor.bridge.destroy();
      expect(editor.settlements).toHaveLength(1);
      expect(editor.state.getSnapshot().markdown).not.toBe("after");
    },
  );
});
