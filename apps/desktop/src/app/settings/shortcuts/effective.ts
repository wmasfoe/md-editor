import { resolveKeymaps, type KeymapDescriptor } from "@md-editor/core";
import { isMacPlatform } from "../../../lib/keyboard";
import { DESKTOP_GRAPH_KEYMAPS } from "../../runtime/graph-commands";
import {
  COMMAND_PALETTE_SHORTCUT,
  CONTINUE_WRITING_ALIAS,
  MAC_MENU_ONLY_SHORTCUTS,
} from "./defaults";
import { WINDOW_SHORTCUTS } from "./window-shortcuts";
import { shortcutIdentity } from "./keys";
import type { ShortcutSetting } from "./types";

export type ShortcutOwner = Pick<KeymapDescriptor, "id" | "key">;
const graphicalId = "editor.editGraphicalCodeBlock";
const paragraphAbove = "editor.insertParagraphAbove";

export function findShortcutConflict(
  occupied: readonly ShortcutOwner[],
  candidate: ShortcutOwner,
): ShortcutOwner | undefined {
  const key = shortcutIdentity(candidate.key);
  if (!key) return;
  return occupied.find(
    (item) =>
      item.id !== candidate.id &&
      // The graphical command intentionally falls through to paragraph insertion.
      !(candidate.id === graphicalId && item.id === paragraphAbove) &&
      shortcutIdentity(item.key) === key,
  );
}

type DesktopBinding = KeymapDescriptor & { readonly reservedOnly?: boolean };

function reservedShortcuts(): DesktopBinding[] {
  return [
    ...DESKTOP_GRAPH_KEYMAPS,
    { id: "ai.continueWriting", key: CONTINUE_WRITING_ALIAS, commandId: "ai.continueWriting" },
    // These are handled by CodeMirror, the palette listener or the native menu.
    ...[
      { id: "commandPalette.open", key: COMMAND_PALETTE_SHORTCUT },
      { id: paragraphAbove, key: "Mod-Shift-Enter" },
      { id: "editor.insertParagraphBelow", key: "Mod-Enter" },
      ...(isMacPlatform() ? MAC_MENU_ONLY_SHORTCUTS : []),
    ].map(({ id, key }) => ({ id, key, commandId: id, reservedOnly: true })),
  ];
}

/** Keep editable overrides, non-editable reservations and live contributions in one snapshot.
 * Preserve registry order within each layer. A shadowed key must never reappear when a
 * consumer filters editor-only commands out of the window dispatch list. */
export function resolveDesktopShortcuts(
  shortcuts: readonly Pick<ShortcutSetting, "id" | "commandId" | "key">[],
  registered: readonly KeymapDescriptor[],
) {
  const overrides = Object.fromEntries(shortcuts.map(({ id, key }) => [id, key]));
  const editable = registered.filter((item) => Object.hasOwn(overrides, item.id));
  const known = new Set(editable.map((item) => item.id));
  const base = [...editable, ...shortcuts.filter((item) => !known.has(item.id))];
  const resolved = resolveKeymaps(base, overrides);
  const configured = base.flatMap((item): KeymapDescriptor[] => {
    const key = resolved.get(item.id);
    return key ? [{ ...item, key }] : [];
  });
  const fixed = reservedShortcuts();
  const fixedIds = new Set(fixed.map((item) => item.id));
  const dynamic = registered.filter(
    (item) => !Object.hasOwn(overrides, item.id) && !fixedIds.has(item.id),
  );
  const windowKeys = WINDOW_SHORTCUTS.map(({ id, key }) => ({
    id,
    key,
    commandId: id,
    reservedOnly: isMacPlatform(),
  }));
  const candidates = [...windowKeys, ...configured, ...fixed, ...dynamic];
  const owners = new Map<string, DesktopBinding>();
  for (const item of candidates) {
    const key = shortcutIdentity(item.key);
    if (key && !owners.has(key)) owners.set(key, item);
  }
  return { candidates, occupied: [...owners.values()] };
}
