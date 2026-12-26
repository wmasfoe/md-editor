import { describe, expect, it } from "vitest";
import {
  buildShortcutGroups,
  computeDefaultExpandedGroups,
  resolveShortcutGroup,
} from "@md-editor/app-ui/settings";
import { UTOOLS_SHORTCUTS } from "../src/components/settings-shortcuts";

describe("uTools settings shortcuts", () => {
  it("distinguishes graphical editing from paste back", () => {
    expect(UTOOLS_SHORTCUTS.find((item) => item.id === "editor.editGraphicalCodeBlock")?.key).toBe(
      "⌘ / Ctrl + Shift + Enter",
    );
    expect(UTOOLS_SHORTCUTS.find((item) => item.id === "window.pasteBack")?.key).toBe(
      "⌘ / Ctrl + Enter",
    );
  });

  it("classifies every item into one of four groups with no empty group hidden unexpectedly", () => {
    const ids = new Set<string>();
    for (const item of UTOOLS_SHORTCUTS) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      expect(["documents", "format", "blocks", "ai"]).toContain(resolveShortcutGroup(item));
    }
    const groups = buildShortcutGroups(UTOOLS_SHORTCUTS);
    expect(groups.map((group) => group.id)).toEqual(["documents", "format", "blocks", "ai"]);
    expect(groups.every((group) => group.items.length > 0)).toBe(true);
  });

  it("expands only the first group by default because uTools shows more than 12 shortcuts", () => {
    expect(UTOOLS_SHORTCUTS.length).toBeGreaterThan(12);
    const groups = buildShortcutGroups(UTOOLS_SHORTCUTS);
    expect(computeDefaultExpandedGroups(groups, UTOOLS_SHORTCUTS.length)).toEqual({
      documents: true,
    });
  });
});
