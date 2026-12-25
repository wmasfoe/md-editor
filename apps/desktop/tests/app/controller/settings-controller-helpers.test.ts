import { describe, expect, it } from "vitest";
import { validateShortcutDrafts } from "../../../src/app/controller/settings-controller-helpers";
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
