// @vitest-environment jsdom
import { undoDepth } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { createDocumentState } from "@md-editor/core";
import type { EditorMessageTranslator } from "@md-editor/plugin-sdk/syntax";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import {
  markdownRangeIndexField,
  refreshMarkdownParseCoverageEffect,
} from "../../src/markdown/range-index.ts";
import { forwardEditorMessageTranslator } from "../../src/plugins/editor-messages.ts";
import { createRendererTestHarness, findLayoutDecorationsForTesting } from "../../src/testing.ts";
import { wysiwygProjectionField } from "../../src/wysiwyg/state/projection-field.ts";
import { refreshWysiwygProjectionEffect } from "../../src/wysiwyg/state/types.ts";
import { controllerByRenderer } from "../../src/renderer/view-adapter.ts";
import type { CodeMirrorRenderer } from "../../src/renderer/index.ts";

const REFRESH_CHANNEL = Symbol.for("@md-editor/editor/internal:refresh-editor-messages");
const SOURCE = ["---", "title: Hello", "---", "", "# Heading", "", "Paragraph", ""].join("\n");
const cleanup: Array<() => void> = [];

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function labels(locale: "zh" | "en"): EditorMessageTranslator {
  return (key, fallback) => {
    if (locale === "zh") {
      if (key === "editor.frontmatter.title") return "属性";
      if (key === "editor.fold.collapse") return "收起";
      if (key === "editor.fold.expand") return "展开";
      if (key === "editor.suggestion.originalTextAria") return "建议替换的原文";
    } else {
      if (key === "editor.frontmatter.title") return "Properties EN";
      if (key === "editor.fold.collapse") return "Collapse EN";
      if (key === "editor.fold.expand") return "Expand EN";
      if (key === "editor.suggestion.originalTextAria") return "Original EN";
    }
    return fallback;
  };
}

function privateRefresh(ports: object): (() => void) | undefined {
  return (ports as unknown as Record<symbol, (() => void) | undefined>)[REFRESH_CHANNEL];
}

function completeParse(view: EditorView): void {
  const index = view.state.field(markdownRangeIndexField, false);
  if (index?.coverage.complete) return;
  const tree = ensureSyntaxTree(view.state, view.state.doc.length, 60_000);
  if (!tree || tree.length < view.state.doc.length) throw new Error("parse did not complete");
  view.dispatch({
    effects: [refreshMarkdownParseCoverageEffect.of(null), refreshWysiwygProjectionEffect.of(null)],
  });
}

function setupBridge(initial: EditorMessageTranslator) {
  let current = initial;
  const translateEditorMessage = forwardEditorMessageTranslator(() => current);
  const model = createDocumentState({ markdown: SOURCE, mode: "wysiwyg" });
  const parent = document.body.appendChild(document.createElement("div"));
  const onSyncError = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: model,
    translateEditorMessage,
    onSyncError,
    onQueuedExternalEditResult() {},
  });
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-content")!)!;
  completeParse(view);
  return {
    bridge,
    model,
    parent,
    view,
    setTranslator(next: EditorMessageTranslator) {
      current = next;
    },
    summary: () => parent.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary"),
    fold: () => parent.querySelector<HTMLElement>(".cm-md-fold-toggle"),
  };
}

describe("instance-bound private editor message refresh", () => {
  it("refreshes cached projection and toolbar labels without input, history or selection changes", () => {
    const editor = setupBridge(labels("zh"));
    expect(editor.summary()?.textContent).toBe("属性");
    expect(editor.fold()?.getAttribute("aria-label")).toBe("收起");
    expect(typeof privateRefresh(editor.bridge.ports)).toBe("function");

    // Create one real history entry and a non-empty selection before refreshing.
    const bodyFrom = editor.view.state.doc.toString().indexOf("Paragraph");
    editor.view.dispatch({
      changes: { from: bodyFrom, insert: "X" },
      selection: { anchor: bodyFrom + 1 },
      userEvent: "input.type",
    });
    const selectionBefore = editor.view.state.selection;
    const docBefore = editor.view.state.doc.toString();
    const undoDepthBefore = undoDepth(editor.view.state);
    const projectionBefore = editor.view.state.field(wysiwygProjectionField);

    // A real dictionary mutation rotates the forwarding target before the private call.
    editor.setTranslator(labels("en"));
    expect(editor.summary()?.textContent).toBe("属性");
    privateRefresh(editor.bridge.ports)?.();

    expect(editor.summary()?.textContent).toBe("Properties EN");
    expect(editor.fold()?.getAttribute("aria-label")).toBe("Collapse EN");
    expect(editor.view.state.doc.toString()).toBe(docBefore);
    expect(editor.view.state.selection.eq(selectionBefore)).toBe(true);
    expect(undoDepth(editor.view.state)).toBe(undoDepthBefore);
    expect(editor.view.state.field(wysiwygProjectionField)).not.toBe(projectionBefore);

    // Undo still reverts the prior user edit in one step; refresh was not in history.
    expect(editor.bridge.ports.undo()).toBe(true);
    expect(editor.view.state.doc.toString()).toBe(SOURCE);
    expect(editor.summary()?.textContent).toBe("Properties EN");

    // Destroyed bridge ignores late private calls.
    editor.bridge.destroy();
    expect(() => privateRefresh(editor.bridge.ports)?.()).not.toThrow();
  });

  it("defers refresh during IME composition and lets compositionend apply the new labels", async () => {
    let current = labels("zh");
    const translateEditorMessage = forwardEditorMessageTranslator(() => current);
    const model = createDocumentState({ markdown: SOURCE, mode: "wysiwyg" });
    const harness = createRendererTestHarness({
      initialSnapshot: model.getSnapshot(),
      translateEditorMessage,
      onEditorChange(change) {
        model.applyEditorChange(change.markdown, change.origin);
      },
      onQueuedExternalEditReady() {},
      onQueuedExternalEditCancelled() {},
    });
    cleanup.push(() => harness.renderer.destroy());
    const controller = controllerByRenderer.get(harness.renderer as unknown as CodeMirrorRenderer);
    expect(controller).toBeDefined();
    const readState = (): EditorState => controller!.portContext().view.state;

    harness.typeAsUser(SOURCE.indexOf("Paragraph"), SOURCE.indexOf("Paragraph"), "Q");
    harness.setSelection(2, 5);
    const docBefore = readState().doc.toString();
    const selectionBefore = readState().selection;
    const undoDepthBefore = undoDepth(readState());
    const projectionBefore = readState().field(wysiwygProjectionField);

    harness.startComposition();
    expect(readState().field(wysiwygProjectionField).compositionGuardRanges.length).toBeGreaterThan(
      0,
    );
    const projectionDuring = readState().field(wysiwygProjectionField);
    current = labels("en");
    controller!.refreshEditorMessages();
    // While composing the private refresh is deferred: no state/transaction yet.
    expect(readState().field(wysiwygProjectionField)).toBe(projectionDuring);
    expect(readState().doc.toString()).toBe(docBefore);
    expect(readState().selection.eq(selectionBefore)).toBe(true);

    harness.endComposition();
    const afterComposition = readState();
    expect(afterComposition.field(wysiwygProjectionField).compositionGuardRanges).toEqual([]);
    expect(afterComposition.doc.toString()).toBe(docBefore);
    expect(afterComposition.selection.eq(selectionBefore)).toBe(true);
    expect(undoDepth(afterComposition)).toBe(undoDepthBefore);
    expect(afterComposition.field(wysiwygProjectionField)).not.toBe(projectionBefore);
    const widgets = findLayoutDecorationsForTesting(afterComposition, "frontmatter-properties");
    expect(widgets.length).toBeGreaterThan(0);
    const widget = widgets[0]?.spec.widget as
      { readonly value: { readonly labels: { readonly title: string } } } | undefined;
    expect(widget?.value.labels.title).toBe("Properties EN");

    // The compositionend transaction already refreshed; no queued second refresh remains.
    const stateAfterComposition = afterComposition;
    await Promise.resolve();
    expect(readState()).toBe(stateAfterComposition);
  });
});
