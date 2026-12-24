// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "../src/index.ts";

describe("non-React host configuration", () => {
  it("dynamically configures the renderer and keeps lint changes atomic", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const bridge = createCodeMirrorEditorBridge({
      parent,
      document: createDocumentState({ markdown: "hello" }),
      onSyncError() {},
      onQueuedExternalEditResult() {},
    });
    const { ports } = bridge;
    const engine = { lint: () => ({}) };
    try {
      expect(ports.setCodeBlockLineNumbers(true).status).toBe("applied");
      expect(ports.setInlineStyleMarkers(true).status).toBe("applied");
      expect(ports.configureMarkdownLint({ engine, enabled: true }).status).toBe("applied");
      expect(ports.getMarkdownLintState()).toEqual({ enabled: true, hasEngine: true });
      expect(() => ports.configureMarkdownLint({ engine: undefined, enabled: true })).toThrow(
        /Cannot enable markdown lint/u,
      );
      expect(ports.getMarkdownLintState()).toEqual({ enabled: true, hasEngine: true });
      expect(ports.configureMarkdownLint({ engine: undefined, enabled: false }).status).toBe(
        "applied",
      );
      ports.setLanguage("ja");
      ports.setHostVisibility(true);
      ports.setHostVisibility(false);
      ports.setSuggestionLabels(undefined);
      ports.setSyntaxPlugins([]);
      ports.requestMeasure();
    } finally {
      bridge.destroy();
      parent.remove();
    }
  });
});
