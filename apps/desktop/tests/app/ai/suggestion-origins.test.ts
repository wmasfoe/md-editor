import { describe, expect, it, vi } from "vitest";
import type { CodeMirrorEditorPorts, SuggestionInput } from "@md-editor/editor";
import {
  clearSuggestionOrigins,
  consumeAcceptedAiSuggestion,
  nextSuggestionId,
  pruneSuggestionOrigins,
  showHostSuggestion,
  takeAcceptedSuggestionOrigin,
} from "../../../src/app/ai/suggestion-origins";

function createFakePorts() {
  let current: SuggestionInput | null = null;
  const showSuggestion = vi.fn((input: SuggestionInput) => {
    current = input;
  });
  const ports = {
    showSuggestion,
    getSuggestion: () => current,
  } as unknown as CodeMirrorEditorPorts;
  return {
    ports,
    showSuggestion,
    setCurrent(next: SuggestionInput | null) {
      current = next;
    },
  };
}

const input = (items: SuggestionInput["items"]): SuggestionInput => ({ items, activeIndex: 0 });

describe("desktop suggestion origin registry", () => {
  it("correlates registered AI ids and ignores unknown/manual acceptance ids", () => {
    const { ports } = createFakePorts();
    showHostSuggestion(ports, input([{ id: "ai-1", from: 0, to: 0, text: "hello" }]), "ai");
    expect(consumeAcceptedAiSuggestion(ports, "unknown")).toBe(false);
    expect(consumeAcceptedAiSuggestion(ports, "ai-1")).toBe(true);
    // Consuming once removes the association; a replay of the same event is ignored.
    expect(consumeAcceptedAiSuggestion(ports, "ai-1")).toBe(false);
  });

  it("clears old associations when a new queue overwrites them", () => {
    const { ports } = createFakePorts();
    showHostSuggestion(ports, input([{ id: "old", from: 0, to: 1, text: "x" }]));
    showHostSuggestion(ports, input([{ id: "new", from: 0, to: 1, text: "y" }]));
    expect(takeAcceptedSuggestionOrigin(ports, "old")).toBeUndefined();
    expect(takeAcceptedSuggestionOrigin(ports, "new")).toBe("ai");
  });

  it("prunes rejected items while retaining remaining active queue items", () => {
    const { ports, setCurrent } = createFakePorts();
    showHostSuggestion(
      ports,
      input([
        { id: "a", from: 0, to: 1, text: "A" },
        { id: "b", from: 2, to: 3, text: "B" },
      ]),
    );
    // Reject item a: engine keeps array history but activeIndex moves to item b.
    const suggestion = ports.getSuggestion()!;
    setCurrent({ ...suggestion, activeIndex: 1 });
    pruneSuggestionOrigins(ports);
    expect(consumeAcceptedAiSuggestion(ports, "a")).toBe(false);
    expect(consumeAcceptedAiSuggestion(ports, "b")).toBe(true);
  });

  it("keeps multiple editor instances isolated and supports unmount cleanup", () => {
    const first = createFakePorts();
    const second = createFakePorts();
    showHostSuggestion(first.ports, input([{ id: "same-id", from: 0, to: 0, text: "1" }]));
    clearSuggestionOrigins(second.ports);
    expect(consumeAcceptedAiSuggestion(first.ports, "same-id")).toBe(true);

    showHostSuggestion(second.ports, input([{ id: "same-id", from: 0, to: 0, text: "2" }]));
    clearSuggestionOrigins(second.ports);
    expect(consumeAcceptedAiSuggestion(second.ports, "same-id")).toBe(false);
  });

  it("generates opaque unique ids", () => {
    const one = nextSuggestionId("auto");
    const two = nextSuggestionId("auto");
    expect(one).not.toBe(two);
    expect(one.startsWith("auto-")).toBe(true);
  });
});
