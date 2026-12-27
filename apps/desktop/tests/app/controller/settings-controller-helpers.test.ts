import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateShortcutDrafts } from "../../../src/app/controller/settings-controller-helpers";
import { createDefaultSettings } from "../../../src/app/settings/persistence/storage";
import { MAC_MENU_ONLY_SHORTCUTS } from "../../../src/app/settings/shortcuts/defaults";
import type { ShortcutSetting } from "../../../src/app/settings/shortcuts/types";

const shortcut = (id: string, key: string): ShortcutSetting => ({
  id,
  commandId: id,
  label: id,
  defaultKey: "Mod-f",
  key,
});

const translate = (key: string, options?: { defaultValue?: string }) =>
  options?.defaultValue ?? key;
const translateWithOptions = (key: string, options?: Record<string, unknown>) =>
  String(options?.defaultValue ?? key);

describe("validateShortcutDrafts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accounts for every macOS menu accelerator absent from editable shortcuts", () => {
    const rust = readFileSync(
      new URL("../../../src-tauri/src/app_menu.rs", import.meta.url),
      "utf8",
    );
    const table = rust.match(/const MENU_ACCELERATOR_SHORTCUTS:[^=]+=\s*&\[([\s\S]*?)\];/)![1];
    const editable = new Set(createDefaultSettings().shortcuts.map(({ id }) => id));
    const menu = Array.from(table.matchAll(/\("([^"]+)", "([^"]+)"\)/g), ([, id, key]) => ({
      id,
      key,
    }));
    expect(menu.filter(({ id }) => !editable.has(id))).toEqual(MAC_MENU_ONLY_SHORTCUTS);
    expect(
      menu.some(
        ({ id, key }) => id === "editor.editGraphicalCodeBlock" || key === "Mod-Shift-Enter",
      ),
    ).toBe(false);
  });

  it("accepts the graphical remap when the previous owner has been unbound", () => {
    const result = validateShortcutDrafts({
      saved: createDefaultSettings().shortcuts,
      drafts: { "editor.find": "", "editor.editGraphicalCodeBlock": "Mod-F" },
      translate,
      translateWithOptions,
    });
    expect(result.ok).toBe(true);
  });

  it.each(["Mod-S", "Mod-F", "Mod-Alt-F", "Mod-Alt-Y", "Mod-Alt-G", "Mod-J", "Mod-K"])(
    "rejects graphical editor collisions with %s",
    (key) => {
      vi.stubGlobal("navigator", { platform: "MacIntel" });
      const result = validateShortcutDrafts({
        saved: createDefaultSettings().shortcuts,
        drafts: { "editor.editGraphicalCodeBlock": key },
        translate,
        translateWithOptions,
      });
      expect(result.ok).toBe(false);
    },
  );

  it("preserves an explicit empty draft as unbind and ignores it for duplicate checks", () => {
    const result = validateShortcutDrafts({
      saved: [shortcut("format.bold", "Mod-b"), shortcut("editor.find", "Mod-f")],
      drafts: { "format.bold": "", "editor.find": "   " },
      translate,
      translateWithOptions,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected valid unbind settings");
    expect(result.shortcuts.map((item) => [item.id, item.key])).toEqual([
      ["format.bold", ""],
      ["editor.find", ""],
    ]);
  });

  it("still rejects malformed non-empty keys and real duplicates", () => {
    const malformed = validateShortcutDrafts({
      saved: [shortcut("format.bold", "Mod-b")],
      drafts: { "format.bold": "Shift+B" },
      translate,
      translateWithOptions,
    });
    expect(malformed.ok).toBe(false);

    const duplicate = validateShortcutDrafts({
      saved: [shortcut("format.bold", "Mod-b"), shortcut("editor.find", "Mod-f")],
      drafts: { "format.bold": "Mod-f", "editor.find": "Mod-f" },
      translate,
      translateWithOptions,
    });
    expect(duplicate.ok).toBe(false);
  });
});
