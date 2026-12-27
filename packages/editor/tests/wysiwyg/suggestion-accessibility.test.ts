// @vitest-environment jsdom
import { createDocumentState } from "@md-editor/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createCodeMirrorEditorBridge,
  type CodeMirrorEditorBridgeOptions,
} from "../../src/index.ts";

const originalTextKey = "editor.suggestion.originalTextAria";
const fallback = "Original text suggested for replacement";

function mountProofreader(
  options: Pick<
    CodeMirrorEditorBridgeOptions,
    "translateEditorMessage" | "syntaxPluginHostPorts"
  > = {},
) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const doc = createDocumentState({ markdown: "old text" });
  const accepted = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    ...options,
    document: doc,
    parent,
    language: "en",
    onSuggestionAccepted: accepted,
    onSyncError: (error) => {
      throw error;
    },
    onQueuedExternalEditResult() {},
  });
  onTestFinished(() => {
    bridge.destroy();
    parent.remove();
  });
  const { ports } = bridge;
  ports.setSelection(0, 3);
  ports.showSuggestion({
    items: [
      { id: "first", from: 0, to: 3, text: "new", originalText: "old", badge: "Proofread" },
      { id: "second", from: 4, to: 8, text: "copy", originalText: "text" },
    ],
  });
  const original = () => parent.querySelector(".cm-md-ai-diff-deleted");
  return { original, ports, doc, accepted };
}

describe("replacement suggestion accessibility", () => {
  it("names the original text without attributing the suggestion to a provider", () => {
    const { original } = mountProofreader();
    expect(original()?.getAttribute("aria-label")).toBe(fallback);
    expect(original()?.getAttribute("role")).toBe("group");
    expect(original()?.textContent).toBe("old");
  });

  it("refreshes the host translation in place without accepting or resetting the queue", () => {
    let label = "Proofreader original";
    const translateEditorMessage = vi.fn((key: string, defaultValue: string) =>
      key === originalTextKey ? label : defaultValue,
    );
    const { original, ports, doc, accepted } = mountProofreader({ translateEditorMessage });
    const queue = ports.getSuggestion();
    const selection = ports.getSelectionSnapshot();
    expect(translateEditorMessage).toHaveBeenCalledWith(originalTextKey, fallback);
    expect(original()?.getAttribute("aria-label")).toBe(label);
    for (const [language, name] of [
      ["zh", "校对原文"],
      ["en", "Proofreader original"],
    ] as const) {
      label = name;
      ports.setLanguage(language);
      expect(original()?.getAttribute("aria-label")).toBe(name);
      expect(original()?.textContent).toBe("old");
      expect(ports.getSelectionSnapshot()).toEqual(selection);
      expect(ports.getSuggestion()).toEqual(queue);
      expect(doc.getSnapshot().markdown).toBe("old text");
      expect(accepted).not.toHaveBeenCalled();
    }

    expect(ports.acceptSuggestion()).toBe(true);
    expect(original()?.textContent).toBe("text");
    expect(doc.getSnapshot().markdown).toBe("new text");
    expect(accepted).toHaveBeenCalledWith({
      id: "first",
      from: 0,
      to: 3,
      text: "new",
      originalText: "old",
    });
    expect(ports.undo()).toBe(true);
    expect(doc.getSnapshot().markdown).toBe("old text");
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it("keeps the editor translator when a host disables optional plugin ports", () => {
    const { original } = mountProofreader({
      syntaxPluginHostPorts: {},
      translateEditorMessage: (key, defaultValue) =>
        key === originalTextKey ? "Original passage" : defaultValue,
    });
    expect(original()?.getAttribute("aria-label")).toBe("Original passage");
  });
});
