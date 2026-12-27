import { describe, expect, it } from "vitest";
import { useDocumentUiStore } from "../src/app/stores/document-ui-store";

describe("table dialog target", () => {
  it("clears the earlier target on cancel and uses the newly opened view's snapshot", () => {
    const store = useDocumentUiStore.getState();
    const target = {
      clientId: "first",
      documentGeneration: 1,
      contentRevision: 0,
      from: 0,
      to: 0,
      text: "",
      head: 0,
      anchor: 0,
    };
    store.openBlockInsertion({ source: "table", target });
    expect(useDocumentUiStore.getState().pendingBlockInsertion).toEqual({
      source: "table",
      target,
    });
    store.closeBlockInsertion(useDocumentUiStore.getState().pendingBlockInsertion!);
    expect(useDocumentUiStore.getState().pendingBlockInsertion).toBeNull();

    const current = { ...target, clientId: "second", contentRevision: 1 };
    store.openBlockInsertion({ source: "table", target: current });
    expect(useDocumentUiStore.getState().pendingBlockInsertion?.target).toBe(current);
    store.closeBlockInsertion(useDocumentUiStore.getState().pendingBlockInsertion!);
  });
});
