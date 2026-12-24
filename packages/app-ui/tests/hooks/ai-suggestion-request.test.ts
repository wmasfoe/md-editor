import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { describe, expect, it, vi } from "vitest";
import { createAiSuggestionRequestController } from "../../src/hooks/ai-suggestion-request";

function createPorts(
  selection = { clientId: "editor-1", documentGeneration: 1, contentRevision: 0 },
) {
  const getSelectionSnapshot = vi.fn(() => ({
    ...selection,
    from: 0,
    to: 0,
    text: "",
    head: 0,
    anchor: 0,
  }));
  const ports = {
    getSelectionSnapshot,
  } as unknown as CodeMirrorEditorPorts;
  return { ports, getSelectionSnapshot, selection };
}

describe("AI suggestion request controller", () => {
  it("accepts only the latest request and aborts the superseded one", () => {
    const controller = createAiSuggestionRequestController();
    const { ports } = createPorts();
    const document = { documentGeneration: 1, contentRevision: 0 };

    const first = controller.begin(ports, document);
    const second = controller.begin(ports, document);

    expect(first.signal.aborted).toBe(true);
    expect(controller.isCurrent(first, ports, document)).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(controller.isCurrent(second, ports, document)).toBe(true);
  });

  it("rejects a response after the editor instance or selection identity changes", () => {
    const controller = createAiSuggestionRequestController();
    const firstEditor = createPorts();
    const document = { documentGeneration: 1, contentRevision: 0 };
    const request = controller.begin(firstEditor.ports, document);

    expect(controller.isCurrent(request, firstEditor.ports, document)).toBe(true);

    const replacementEditor = createPorts();
    expect(controller.isCurrent(request, replacementEditor.ports, document)).toBe(false);

    firstEditor.selection.clientId = "editor-2";
    expect(controller.isCurrent(request, firstEditor.ports, document)).toBe(false);
  });

  it("rejects a response after the document generation or content revision changes", () => {
    const controller = createAiSuggestionRequestController();
    const { ports, selection } = createPorts({
      clientId: "editor-1",
      documentGeneration: 1,
      contentRevision: 3,
    });
    const document = { documentGeneration: 1, contentRevision: 3 };
    const request = controller.begin(ports, document);

    selection.documentGeneration = 2;
    expect(controller.isCurrent(request, ports, document)).toBe(false);

    selection.documentGeneration = 1;
    selection.contentRevision = 4;
    expect(controller.isCurrent(request, ports, document)).toBe(false);

    selection.contentRevision = 3;
    expect(
      controller.isCurrent(request, ports, { documentGeneration: 2, contentRevision: 3 }),
    ).toBe(false);
    expect(
      controller.isCurrent(request, ports, { documentGeneration: 1, contentRevision: 4 }),
    ).toBe(false);
    expect(controller.isCurrent(request, ports, document)).toBe(true);
  });

  it("invalidates and aborts the active request when the host unmounts", () => {
    const controller = createAiSuggestionRequestController();
    const { ports } = createPorts();
    const document = { documentGeneration: 1, contentRevision: 0 };
    const request = controller.begin(ports, document);

    controller.cancelActive();

    expect(request.signal.aborted).toBe(true);
    expect(controller.isCurrent(request, ports, document)).toBe(false);
  });
});
