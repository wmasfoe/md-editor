import { describe, expect, it } from "vitest";
import {
  SHOWCASE_AI_FLOW_DATA,
  remapGrammarItemsAfterEdit,
} from "../components/showcase-ai-samples";

function applyGrammarEdit(
  markdown: string,
  item: { readonly from: number; readonly to: number; readonly text: string },
): string {
  return markdown.slice(0, item.from) + item.text + markdown.slice(item.to);
}

describe("English showcase grammar queue alignment", () => {
  it("recalls thoughts at its shifted offset after accepting demand -> demands", () => {
    const data = SHOWCASE_AI_FLOW_DATA.en;
    const demandItem = data.grammarItems[0];
    expect(demandItem.originalText).toBe("demand");
    expect(demandItem.text).toBe("demands");

    let markdown = applyGrammarEdit(data.initialMarkdown, demandItem);
    const remapped = remapGrammarItemsAfterEdit(data.grammarItems, demandItem);

    // After accepting demand -> demands, the remapped queue keeps later items
    // aligned so a grammar retrigger from index 1 targets the shifted thoughts
    // range instead of writing over the stale coordinates.
    const recalled = remapped[1];
    expect(recalled.id).toBe(data.grammarItems[1].id);
    expect(recalled.originalText).toBe("thoughts");
    expect(markdown.slice(recalled.from, recalled.to)).toBe("thoughts");

    markdown = applyGrammarEdit(markdown, recalled);
    expect(markdown).not.toContain("thoughtss");
    expect(markdown).toContain("true thinking demands a quiet sanctuary");
    expect(markdown).toContain("Between thoughtful margins , thoughts crystallize");

    const afterSecond = remapGrammarItemsAfterEdit(remapped, recalled);
    const third = afterSecond[2];
    expect(markdown.slice(third.from, third.to)).toBe("lasting prose.");
  });
});
