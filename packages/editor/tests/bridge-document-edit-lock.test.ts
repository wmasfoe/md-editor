// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../src/bridge.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function mountWithEditSignal(markdown: string, mode: "wysiwyg" | "source" = "source") {
  let controller = new AbortController();
  const documentState = createDocumentState({
    markdown,
    savedMarkdown: markdown,
    filePath: "/docs/lock.md",
    mode,
    getEditSignal: () => controller.signal,
  });
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    document: documentState,
    parent,
    openLinkTarget: vi.fn(),
    onSyncError: vi.fn(),
    onQueuedExternalEditResult: vi.fn(),
    onSuggestionAccepted: vi.fn(),
  });
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const lock = () => {
    controller.abort();
    bridge.ports.refreshDocumentEditPolicy?.();
  };
  const unlock = () => {
    controller = new AbortController();
    bridge.ports.refreshDocumentEditPolicy?.();
  };
  return { documentState, bridge, ports: bridge.ports, view, lock, unlock };
}

describe("CodeMirrorEditorBridge document edit signal protection", () => {
  it("preserves selection and undo history across lock and unlock, and blocks read-only undo", () => {
    const { documentState, ports, view, lock, unlock } = mountWithEditSignal("hello world");

    // Make an edit so undo history is non-empty.
    view.dispatch({
      changes: { from: 11, to: 11, insert: "!" },
      selection: { anchor: 6, head: 11 },
    });
    expect(documentState.getSnapshot().markdown).toBe("hello world!");

    lock();
    expect(ports.isReadOnly?.()).toBe(true);
    expect(view.state.selection.main).toMatchObject({ from: 6, to: 11 });

    // Undo dispatched directly against the read-only EditorView must be blocked by DomRendererViewAdapter.
    undo(view);
    expect(view.state.doc.toString()).toBe("hello world!");
    expect(documentState.getSnapshot().markdown).toBe("hello world!");

    // Unlocking restores editability with undo history and selection intact.
    unlock();
    expect(ports.isReadOnly?.()).toBe(false);
    expect(ports.undo()).toBe(true);
    expect(documentState.getSnapshot().markdown).toBe("hello world");

    // Re-locking still permits external disk reconciliation through DomRendererViewAdapter.
    lock();
    const beforeReconcile = documentState.getSnapshot();
    const reconciled = documentState.reconcileExternalContent(
      {
        markdown: "from disk while locked",
        savedMarkdown: "from disk while locked",
        expectedGeneration: beforeReconcile.documentGeneration,
        expectedContentRevision: beforeReconcile.contentRevision,
      },
      { kind: "command", commandId: "disk.reconcile" },
    );
    expect(reconciled.status).toBe("applied");
    expect(view.state.doc.toString()).toBe("from disk while locked");
    expect(ports.isReadOnly?.()).toBe(true);
  });

  it("invalidates insertBlock, applySelectionReplacement, and applyCjkTypographyPlan across lock/unlock", () => {
    const initial = "中文English,混排";
    const { documentState, ports, lock, unlock } = mountWithEditSignal(initial);
    ports.setSelection(0, initial.length);
    const typography = ports.planCjkTypography();
    expect(typography.status).toBe("planned");
    if (typography.status !== "planned") throw new Error("expected planned typography");

    ports.setSelection(0, 2);
    const beforeSelection = ports.getSelectionSnapshot();

    // While locked, applySelectionReplacement must fail as stale without mutating.
    lock();
    expect(
      ports.applySelectionReplacement({
        ...beforeSelection,
        originalText: beforeSelection.text,
        replacement: "替换",
      }),
    ).toEqual({ status: "stale", reason: "document" });

    // After lock -> unlock (same generation and contentRevision), pre-lock targets remain stale.
    unlock();
    expect(
      ports.applySelectionReplacement({
        ...beforeSelection,
        originalText: beforeSelection.text,
        replacement: "替换",
      }),
    ).toEqual({ status: "stale", reason: "document" });
    expect(ports.insertBlock("| A |\n| --- |\n| 1 |", beforeSelection)).toEqual({
      status: "stale",
      reason: "document",
    });
    expect(ports.applyCjkTypographyPlan(typography.plan)).toEqual({
      status: "stale",
      reason: "document",
    });
    expect(documentState.getSnapshot().markdown).toBe("中文English,混排");

    // Capturing a fresh selection snapshot after unlock succeeds cleanly.
    const freshSelection = ports.getSelectionSnapshot();
    expect(
      ports.applySelectionReplacement({
        ...freshSelection,
        originalText: freshSelection.text,
        replacement: "新文",
      }),
    ).toMatchObject({ status: "applied" });
    expect(documentState.getSnapshot().markdown).toBe("新文English,混排");
  });

  it("keeps a pre-lock selection replacement stale after a post-unlock snapshot refresh", () => {
    const initial = "中文English,混排";
    const { documentState, ports, lock, unlock } = mountWithEditSignal(initial);
    ports.setSelection(0, 2);
    const beforeLock = ports.getSelectionSnapshot();

    lock();
    unlock();
    // Refreshing the selection snapshot after unlock must not revive the old request.
    const afterUnlock = ports.getSelectionSnapshot();
    expect(afterUnlock.editSignal).toBeDefined();
    expect(afterUnlock.editSignal).not.toBe(beforeLock.editSignal);
    expect(
      ports.applySelectionReplacement({
        ...beforeLock,
        originalText: beforeLock.text,
        replacement: "旧请求",
      }),
    ).toEqual({ status: "stale", reason: "document" });
    expect(documentState.getSnapshot().markdown).toBe(initial);

    expect(
      ports.applySelectionReplacement({
        ...afterUnlock,
        originalText: afterUnlock.text,
        replacement: "新请求",
      }),
    ).toMatchObject({ status: "applied" });
    expect(documentState.getSnapshot().markdown).toBe("新请求English,混排");
  });

  it("suppresses new suggestions while read-only and dismisses active suggestions on lock", () => {
    const { ports, lock, unlock } = mountWithEditSignal("alpha");
    ports.showSuggestion({ items: [{ id: "s1", from: 5, to: 5, text: " beta" }] });
    expect(ports.getSuggestion()).not.toBeNull();

    lock();
    expect(ports.getSuggestion()).toBeNull();

    ports.showSuggestion({ items: [{ id: "s2", from: 5, to: 5, text: " gamma" }] });
    expect(ports.getSuggestion()).toBeNull();

    unlock();
    ports.showSuggestion({ items: [{ id: "s3", from: 5, to: 5, text: " gamma" }] });
    expect(ports.getSuggestion()).not.toBeNull();
  });
});
