import { afterEach, describe, expect, it, vi } from "vitest";
import { createDesktopPluginBindings } from "../../../src/app/plugins/shortcut-bindings";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { normalizeSettings } from "../../../src/app/settings/persistence/storage";
import { findShortcutConflict } from "../../../src/app/settings/shortcuts/effective";

const id = "example.tool.draw";
const graph = "editor.editGraphicalCodeBlock";
const settings = (overrides: Record<string, string> = {}) =>
  normalizeSettings({
    shortcuts: Object.entries(overrides).map(([commandId, key]) => ({ id: commandId, key })),
  }).shortcuts;
const command = { id, title: "Draw", run: vi.fn() };

afterEach(() => vi.unstubAllGlobals());

describe("desktop command binding ports", () => {
  it.each([
    ["Mod-j", "ai.continueWriting"],
    ["Mod-K", "commandPalette.open"],
    ["Alt-Mod-g", "view.showGraph"],
    ["Mod-Shift-enter", graph],
    ["Mod-Enter", "editor.insertParagraphBelow"],
    ["Mod-Alt-F", "view.toggleFocusMode"],
    ["Mod-Alt-y", "view.toggleTypewriterMode"],
  ])("publishes and enforces the owner of %s", (key, owner) => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const shortcuts = settings();
    const bindings = createDesktopPluginBindings(
      () => ({ [id]: key }),
      () => bindings.reconcile(shortcuts),
    );
    const registration = bindings.commands.register(command, "example.tool");
    try {
      const status = bindings.reconcile(shortcuts);
      expect(status.keymaps[0]).toMatchObject({
        effectiveKey: null,
        overrideError: { kind: "conflict", message: owner },
      });
      expect(findShortcutConflict(status.occupiedKeys, { id, key })?.id).toBe(owner);
      expect(runtime.keymaps.list().some((item) => item.id === id)).toBe(false);
    } finally {
      registration.dispose();
    }
  });

  it.each(["", "Mod-Shift-Y"])(
    "allows exact reuse of a factory key after a desktop override (%s)",
    (value) => {
      let shortcuts = settings({ "editor.find": value });
      const key = "Mod-f";
      const bindings = createDesktopPluginBindings(
        () => ({ [id]: key }),
        () => bindings.reconcile(shortcuts),
      );
      const registration = bindings.commands.register(command, "example.tool");
      try {
        const active = bindings.reconcile(shortcuts);
        expect(active.keymaps[0]?.effectiveKey).toBe(key);
        expect(findShortcutConflict(active.occupiedKeys, { id, key })).toBeUndefined();
        expect(runtime.keymaps.list().filter((item) => item.id === id)).toHaveLength(1);
        shortcuts = settings();
        const suspended = bindings.reconcile(shortcuts);
        expect(suspended.keymaps[0]).toMatchObject({
          effectiveKey: null,
          overrideError: { message: "editor.find" },
        });
        expect(runtime.keymaps.list().some((item) => item.id === id)).toBe(false);
      } finally {
        registration.dispose();
      }
    },
  );

  it.each(["Mod-Shift-y", "Shift-Mod-Y"])(
    "retains the first plugin owner and recovers %s on unload",
    (secondKey) => {
      const shortcuts = settings();
      const other = "example.tool.paint";
      const bindings = createDesktopPluginBindings(
        () => ({ [id]: "Mod-Shift-y", [other]: secondKey }),
        () => bindings.reconcile(shortcuts),
      );
      const first = bindings.commands.register(command, "example.tool");
      const second = bindings.commands.register({ ...command, id: other }, "example.tool");
      try {
        expect(bindings.reconcile(shortcuts).keymaps[1]).toMatchObject({
          effectiveKey: null,
          overrideError: { message: id },
        });
        first.dispose();
        expect(bindings.reconcile(shortcuts).keymaps[0]).toMatchObject({
          id: other,
          effectiveKey: secondKey,
        });
      } finally {
        first.dispose();
        second.dispose();
      }
    },
  );
});
