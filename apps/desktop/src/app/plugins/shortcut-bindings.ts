import { validateKeymapKey } from "@md-editor/core";
import { createPluginCommandBindings, type PluginCommandBinding } from "@md-editor/plugin-host";
import type { Disposable } from "@md-editor/plugin-sdk";
import { runtime } from "../runtime/editor-runtime";
import { findShortcutConflict, resolveDesktopShortcuts } from "../settings/shortcuts/effective";
import type { ShortcutSetting } from "../settings/shortcuts/types";

/** The SDK owns command lifetime, validation and legacy suggestion ids. Keep its requested
 * bindings separate from the active desktop registrations so settings refreshes can suspend
 * and restore a shortcut without running a plugin's activation code again. */
export function createDesktopPluginBindings(
  getBindings: (pluginId: string) => Readonly<Record<string, string>>,
  onChange: () => void,
) {
  const requested = new Map<string, string>();
  const active = new Map<string, { key: string; registration: Disposable }>();
  const bindings = createPluginCommandBindings({
    commands: {
      register: (command) =>
        runtime.commands.register({ ...command, placement: ["command-palette"] }),
    },
    keymaps: {
      // Record every valid request, including duplicates. Only reconcile() may
      // decide ownership: a blocked command can become eligible after unload.
      findConflict: () => undefined,
      register({ id, key }) {
        requested.set(id, key);
        return {
          dispose() {
            requested.delete(id);
          },
        };
      },
    },
    validateKey: validateKeymapKey,
    getBindings,
    onChange,
  });

  function reconcile(shortcuts: readonly ShortcutSetting[]) {
    const registered = runtime.keymaps.list().filter((item) => !active.has(item.id));
    const { occupied } = resolveDesktopShortcuts(shortcuts, registered);
    for (const [id, { key, registration }] of active) {
      if (requested.get(id) !== key || findShortcutConflict(occupied, { id, key })) {
        registration.dispose();
        active.delete(id);
      }
    }
    // Keep existing plugin owners ahead of new contributions during hot reload.
    for (const [id, { key }] of active) occupied.push({ id, key, commandId: id });
    const keymaps = bindings.getStatuses().map((item): PluginCommandBinding => {
      const { id, effectiveKey: key } = item;
      if (!key || active.has(id)) return item;
      const conflict = findShortcutConflict(occupied, { id, key });
      if (conflict)
        return {
          ...item,
          effectiveKey: null,
          overrideError: { kind: "conflict", message: conflict.id },
        };
      try {
        // Core's unscoped registry holds factory defaults even after users unbind them.
        // Desktop overrides have their own scope; the effective table arbitrates both.
        const descriptor = { id, key, commandId: id, when: "desktop" };
        const registration = runtime.keymaps.register(descriptor);
        active.set(id, { key, registration });
        occupied.push(descriptor);
        return item;
      } catch (error) {
        return {
          ...item,
          effectiveKey: null,
          overrideError: {
            kind: "registration",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    });
    return { keymaps, occupiedKeys: occupied.map(({ id, key }) => ({ id, key })) };
  }

  return { commands: bindings.commands, keymaps: bindings.keymaps, reconcile };
}
