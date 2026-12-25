import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ShowcaseSuggestionTracker,
  activeSuggestionItemIds,
} from "../components/showcase-suggestion-tracker";

describe("showcase suggestion host tracking", () => {
  it("only consumes a known accepted id once and ignores manual/unknown ids", () => {
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace([{ id: "grammar-0" }, { id: "grammar-1" }], (index) => ({
      stage: "grammar",
      index,
    }));

    expect(tracker.take("typed-by-user")).toBeUndefined();
    expect(tracker.take("grammar-0")).toEqual({ stage: "grammar", index: 0 });
    expect(tracker.take("grammar-0")).toBeUndefined();
    expect(tracker.take("grammar-1")).toEqual({ stage: "grammar", index: 1 });
  });

  it("rejects/removes stale ids when rejection shrinks the active queue", () => {
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace([{ id: "a" }, { id: "b" }, { id: "c" }], (index) => ({
      stage: "grammar",
      index,
    }));
    tracker.retain(activeSuggestionItemIds([{ id: "b" }, { id: "c" }]));
    expect(tracker.has("a")).toBe(false);
    expect(tracker.take("b")).toEqual({ stage: "grammar", index: 1 });
    expect(tracker.take("c")).toEqual({ stage: "grammar", index: 2 });
  });

  it("clears previous associations on overwrite and unmount clear", () => {
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace([{ id: "old" }], () => ({ stage: "grammar", index: 0 }));
    tracker.replace([{ id: "new" }], () => ({ stage: "continuation", index: 0 }));
    expect(tracker.take("old")).toBeUndefined();
    expect(tracker.take("new")).toEqual({ stage: "continuation", index: 0 });
    tracker.replace([{ id: "again" }], () => ({ stage: "grammar", index: 0 }));
    tracker.clear();
    expect(tracker.has("again")).toBe(false);
  });

  it("site component wires acceptance callback and does not advance on document transitions", () => {
    const source = readFileSync(
      new URL("../components/ai-showcase-editor.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("onSuggestionAccepted={handleSuggestionAccepted}");
    expect(source).not.toContain("subscribeTransitions");
  });
});
