import { describe, expect, it } from "vitest";
import { buildShortcutGroups, computeDefaultExpandedGroups } from "@md-editor/app-ui/settings";
import { buildWebShortcutItems } from "../src/lib/web-settings-shortcuts";

describe("Web settings shortcuts", () => {
  const items = buildWebShortcutItems(
    (key) => key,
    () =>
      [
        { id: "editor.editGraphicalCodeBlock", key: "Mod-Shift-Y" },
        { id: "view.toggleSource", key: "Mod-/" },
        { id: "view.toggleSidebarPrimary", key: "Mod-Shift-B" },
        { id: "ai.continueWriting", key: "Mod-Shift-A" },
        { id: "file.save", key: "Mod-s" },
        { id: "settings.open", key: "Mod-," },
      ] as never,
  );

  it("uses the shared four-group taxonomy, hides empty groups, and expands all when <= 12", () => {
    const groups = buildShortcutGroups(items);
    expect(groups.map((group) => group.id)).toEqual(["documents", "ai"]);
    expect(items.length).toBeLessThanOrEqual(12);
    expect(computeDefaultExpandedGroups(groups, items.length)).toEqual({
      documents: true,
      ai: true,
    });
  });

  it("renders platform key parts including Tab/Escape key names", () => {
    expect(items.find((item) => item.id === "editor.editGraphicalCodeBlock")?.key).toContain("Y");
    expect(items.find((item) => item.id === "ai.accept")?.key).toBe("Tab");
    expect(items.find((item) => item.id === "view.closeOverlay")?.key).toBe("Escape");
    expect(items.find((item) => item.id === "file.save")?.key).toContain("S");
  });
});
