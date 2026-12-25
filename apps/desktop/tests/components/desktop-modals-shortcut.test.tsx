// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findCommandShortcut } from "../../src/components/DesktopModals";

function shortcut(
  id: string,
  commandId: string,
  key: string,
): { readonly id: string; readonly commandId: string; readonly key: string } {
  return { id, commandId, key };
}

describe("findCommandShortcut", () => {
  it("uses the built-in keymap when no custom override exists", () => {
    expect(findCommandShortcut("view.toggleSource", [])).toBe("Mod-/");
  });

  it("uses the rebound custom shortcut", () => {
    expect(
      findCommandShortcut("view.toggleSource", [
        shortcut("view.toggleSource", "view.toggleSource", "Mod-Shift-P"),
      ]),
    ).toBe("Mod-Shift-P");
  });

  it("matches a custom override by built-in keymap id", () => {
    expect(
      findCommandShortcut("view.toggleSource", [
        shortcut("view.toggleSource", "alias.toggleSource", "Mod-Shift-P"),
      ]),
    ).toBe("Mod-Shift-P");
  });

  it("returns undefined for explicit empty or whitespace unbinding instead of falling back", () => {
    for (const key of ["", "   ", "\t"]) {
      expect(
        findCommandShortcut("view.toggleSource", [
          shortcut("view.toggleSource", "view.toggleSource", key),
        ]),
      ).toBeUndefined();
    }
  });
});
