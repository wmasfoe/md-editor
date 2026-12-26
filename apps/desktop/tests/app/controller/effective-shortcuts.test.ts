// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeKeyboardShortcuts } from "../../../src/app/events/command-bindings";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import {
  createShortcutDrafts,
  validateShortcutDrafts,
} from "../../../src/app/controller/settings-controller-helpers";
import {
  createDefaultSettings,
  loadAppSettings,
  LOCAL_STORAGE_KEY,
  normalizeSettings,
  saveAppSettings,
} from "../../../src/app/settings/persistence/storage";

const graph = "editor.editGraphicalCodeBlock";
const plugin = "example.tool.draw";
function validate(saved = createDefaultSettings().shortcuts, changes: Record<string, string> = {}) {
  return validateShortcutDrafts({
    saved,
    drafts: { ...createShortcutDrafts(saved), ...changes },
    translate: (key, options) => options?.defaultValue ?? key,
    translateWithOptions: (key, options) => String(options?.defaultValue ?? key),
  });
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("desktop shortcut ownership", () => {
  it.each(["MacIntel", "Win32"])(
    "protects editor keys from live registrations on %s",
    (platform) => {
      vi.stubGlobal("navigator", { platform });
      const key = "Shift-Mod-y";
      const registration = runtime.keymaps.register({ id: plugin, commandId: plugin, key });
      try {
        const result = validate(undefined, { [graph]: "Mod-Shift-Y" });
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining(plugin) });
        const settings = normalizeSettings({ shortcuts: [{ id: graph, key: "Mod-Shift-Y" }] });
        expect(
          createRuntimeKeyboardShortcuts(vi.fn(), settings).some((s) => s.commandId === plugin),
        ).toBe(false);
      } finally {
        registration.dispose();
      }
      expect(validate(undefined, { [graph]: "Mod-Shift-Y" }).ok).toBe(true);
    },
  );

  it("keeps paragraph insertion reserved after a remap or unbind", () => {
    for (const value of ["Mod-Shift-Y", ""]) {
      expect(validate(undefined, { [graph]: value, "file.save": "Mod-Shift-Enter" })).toMatchObject(
        {
          ok: false,
          message: expect.stringContaining("editor.insertParagraphAbove"),
        },
      );
    }
  });

  it.each([
    ["Mod-Shift-Enter", "", "editor.insertParagraphAbove"],
    ["Mod-J", "Mod-Shift-Enter", "ai.continueWriting"],
    ["Mod-K", "Mod-Shift-Enter", "commandPalette.open"],
    ["Mod-Alt-G", "Mod-Shift-Enter", "view.showGraph"],
  ])(
    "round trips a legacy find override %s without approving new conflicts",
    async (key, expected, owner) => {
      localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({ shortcuts: [{ id: "editor.find", key }] }),
      );
      const initial = await loadAppSettings();
      expect(initial.shortcuts.find((s) => s.id === graph)?.key).toBe(expected);
      const result = validate(initial.shortcuts);
      if (!result.ok) throw Error(result.message);
      await saveAppSettings({
        ...initial,
        assetsDirectory: "pictures",
        shortcuts: result.shortcuts,
      });
      const loaded = await loadAppSettings();
      expect(loaded.assetsDirectory).toBe("pictures");
      expect(loaded.shortcuts).toEqual(initial.shortcuts);
      expect(loaded.shortcuts.find((s) => s.id === "editor.find")?.key).toBe(key);
      expect(validate(loaded.shortcuts, { "editor.find": "Mod-F", "file.new": key })).toMatchObject(
        {
          ok: false,
          message: expect.stringContaining(owner),
        },
      );
      expect(validate(loaded.shortcuts, { "file.new": "Mod-Shift-Y" }).ok).toBe(true);
    },
  );

  it.each([
    ["", ""],
    ["   ", ""],
    [undefined, "Mod-Shift-Enter"],
  ])("distinguishes a cleared key from missing (%s)", async (key, expected) => {
    const initial = normalizeSettings({ shortcuts: key === undefined ? [] : [{ id: graph, key }] });
    await saveAppSettings(initial);
    const loaded = await loadAppSettings();
    expect(loaded.shortcuts).toEqual(initial.shortcuts);
    expect(loaded.shortcuts.find((s) => s.id === graph)?.key).toBe(expected);
  });
});
