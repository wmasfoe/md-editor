// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../src/bridge.ts";
import { prepareDesktopImageInsertion } from "../src/desktop-image-insertion.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function mountEditor(
  markdown: string,
  options: { filePath?: string | null; mode?: "wysiwyg" | "source" } = {},
) {
  let controller = new AbortController();
  const documentState = createDocumentState({
    markdown,
    savedMarkdown: markdown,
    filePath: options.filePath === undefined ? "/docs/note.md" : options.filePath,
    mode: options.mode ?? "wysiwyg",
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
  const rotateSignal = () => {
    controller = new AbortController();
    bridge.ports.refreshDocumentEditPolicy?.();
  };
  return { documentState, bridge, ports: bridge.ports, view, parent, lock, rotateSignal };
}

describe("prepareDesktopImageInsertion", () => {
  it("inserts an inline image in body, supports first-save binding, and aborts on lock", () => {
    const { documentState, ports, lock } = mountEditor("Hello world", {
      filePath: null,
      mode: "source",
    });
    ports.setSelection(6, 11);

    const prepared = prepareDesktopImageInsertion(ports, { alt: "pic [1]" });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") throw new Error("expected ready");

    // Reject a forged receipt before any save has settled.
    expect(prepared.acceptFirstSave({ checkpointId: "cp:fake", sequence: 1 })).toBe(false);

    // Perform a real first save settlement and bind the receipt.
    const checkpoint = documentState.beginSave({ kind: "prompt" });
    expect(
      documentState.settleSave(checkpoint, {
        status: "succeeded",
        commit: "committed",
        filePath: "/docs/saved.md",
        version: "v1",
        warnings: [],
      }).status,
    ).toBe("applied");

    expect(
      prepared.acceptFirstSave({
        checkpointId: checkpoint.id,
        sequence: checkpoint.sequence,
      }),
    ).toBe(true);
    expect(prepared.isCurrent()).toBe(true);

    const inserted = prepared.insert("assets/a (1).png");
    expect(inserted.status).toBe("applied");
    expect(documentState.getSnapshot().markdown).toBe(
      "Hello ![pic \\[1\\]](assets/a%20%281%29.png)",
    );

    // Second insert on the same handle is rejected as superseded.
    expect(prepared.insert("assets/b.png").status).toBe("cancelled");

    // Locking blocks preparation immediately with busy.
    lock();
    expect(prepareDesktopImageInsertion(ports, { alt: "blocked" })).toEqual({
      status: "unavailable",
      reason: "busy",
    });
  });

  it("cancels a prepared insertion if the document locks before insert() is called", () => {
    const { documentState, ports, lock } = mountEditor("Draft", { mode: "source" });
    ports.setSelection(5, 5);
    const prepared = prepareDesktopImageInsertion(ports, { alt: "img" });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") throw new Error("expected ready");

    lock();
    expect(prepared.isCurrent()).toBe(false);
    expect(prepared.insert("assets/img.png")).toMatchObject({
      status: "cancelled",
      reason: "aborted",
    });
    expect(documentState.getSnapshot().markdown).toBe("Draft");
  });

  it("inserts an escaped image into a focused WYSIWYG table cell after settling pending cell draft", () => {
    const tableMarkdown = "| Col A | Col B |\n| --- | --- |\n| before | cell |";
    const { documentState, ports, parent } = mountEditor(tableMarkdown, { mode: "wysiwyg" });

    const cellEditor = parent.querySelector<HTMLElement>("tbody .cm-md-table-widget__cell-editor");
    expect(cellEditor).not.toBeNull();
    cellEditor!.focus();
    // Simulate a pending draft edit in the table cell and place caret at the end.
    cellEditor!.textContent = "before draft";
    cellEditor!.dispatchEvent(new Event("input", { bubbles: true }));
    const range = document.createRange();
    range.selectNodeContents(cellEditor!);
    range.collapse(false);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const prepared = prepareDesktopImageInsertion(ports, {
      alt: "a|b",
      eventTarget: cellEditor,
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") throw new Error("expected ready");

    // Pending draft was settled into the document before returning.
    expect(documentState.getSnapshot().markdown).toContain("| before draft | cell |");

    const inserted = prepared.insert("assets/pic.png");
    expect(inserted.status).toBe("applied");
    // Pipe inside alt text must be escaped so it never splits the GFM table row.
    expect(documentState.getSnapshot().markdown).toContain(
      "| before draft![a\\|b](assets/pic.png) | cell |",
    );
  });
});
