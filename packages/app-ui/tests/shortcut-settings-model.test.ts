import { describe, expect, it } from "vitest";
import {
  buildShortcutGroups,
  computeDefaultExpandedGroups,
  resolveShortcutGroup,
  shortcutMatchesQuery,
  tokenizeShortcutKey,
  SHORTCUT_GROUP_ORDER,
  type ShortcutItemData,
} from "../src/components/settings/shortcut-settings-model";

const item = (overrides: Partial<ShortcutItemData>): ShortcutItemData => ({
  id: "editor.find",
  commandId: "editor.find",
  label: "文档内查找",
  key: "Command+F",
  ...overrides,
});

describe("shortcut grouping", () => {
  it("classifies every command into exactly one of four groups", () => {
    expect(resolveShortcutGroup(item({ id: "editor.find", commandId: "editor.find" }))).toBe(
      "documents",
    );
    expect(resolveShortcutGroup(item({ id: "format.bold", commandId: "format.bold" }))).toBe(
      "format",
    );
    expect(
      resolveShortcutGroup(item({ id: "format.heading1", commandId: "format.heading1" })),
    ).toBe("blocks");
    expect(resolveShortcutGroup(item({ id: "table.insert", commandId: "table.insert" }))).toBe(
      "blocks",
    );
    expect(
      resolveShortcutGroup(item({ id: "ai.continueWriting", commandId: "ai.continueWriting" })),
    ).toBe("ai");
    expect(resolveShortcutGroup(item({ id: "custom.action", group: "format" }))).toBe("format");
  });

  it("hides empty groups and preserves fixed group order", () => {
    const groups = buildShortcutGroups([
      item({ id: "ai.continueWriting", commandId: "ai.continueWriting", key: "Mod-J" }),
      item({ id: "editor.find", commandId: "editor.find" }),
      item({ id: "format.bold", commandId: "format.bold" }),
    ]);
    expect(groups.map((group) => group.id)).toEqual(["documents", "format", "ai"]);
    expect(groups.every((group) => group.items.length > 0)).toBe(true);
  });

  it("expands all groups when total count <= 12 and only the first group above 12", () => {
    const small = buildShortcutGroups([
      item({ id: "editor.find" }),
      item({ id: "format.bold", commandId: "format.bold" }),
    ]);
    expect(computeDefaultExpandedGroups(small, 2)).toEqual({
      documents: true,
      format: true,
    });

    const large = buildShortcutGroups([
      item({ id: "editor.find" }),
      item({ id: "format.bold", commandId: "format.bold" }),
      item({ id: "ai.continueWriting", commandId: "ai.continueWriting" }),
    ]);
    expect(computeDefaultExpandedGroups(large, 13)).toEqual({ documents: true });
    expect(SHORTCUT_GROUP_ORDER).toEqual(["documents", "format", "blocks", "ai"]);
  });
});

describe("shortcut search matching", () => {
  const bold = item({
    id: "format.bold",
    commandId: "format.bold",
    label: "加粗 (Bold)",
    key: "Command+Shift+B",
    defaultKey: "Command+Shift+B",
  });
  const utools = item({
    id: "format.bold",
    label: "加粗",
    key: "⌘ / Ctrl + B",
  });

  it("tokenizes platform symbols, key names and separators to the same form", () => {
    expect(tokenizeShortcutKey("⌘⇧B")).toEqual(["cmd", "shift", "b"]);
    expect(tokenizeShortcutKey("Command+Shift+B")).toEqual(["cmd", "shift", "b"]);
    expect(tokenizeShortcutKey("command shift b")).toEqual(["cmd", "shift", "b"]);
    expect(tokenizeShortcutKey("⌘ / Ctrl + /")).toEqual(["cmd", "ctrl", "/"]);
  });

  it("preserves punctuation main keys: comma, minus, plus, pipe and slash", () => {
    expect(tokenizeShortcutKey("Command+,")).toEqual(["cmd", ","]);
    expect(tokenizeShortcutKey("⌘,")).toEqual(["cmd", ","]);
    expect(tokenizeShortcutKey("Mod-,")).toEqual(["mod", ","]);
    expect(tokenizeShortcutKey("⌘ / Ctrl + ,")).toEqual(["cmd", "ctrl", ","]);
    expect(tokenizeShortcutKey("Mod--")).toEqual(["mod", "-"]);
    expect(tokenizeShortcutKey("Command+Shift+-")).toEqual(["cmd", "shift", "-"]);
    expect(tokenizeShortcutKey("Command++")).toEqual(["cmd", "+"]);
    expect(tokenizeShortcutKey("Ctrl+|")).toEqual(["ctrl", "|"]);
    expect(tokenizeShortcutKey("Ctrl+/")).toEqual(["ctrl", "/"]);
    expect(tokenizeShortcutKey("/")).toEqual(["/"]);
  });

  it("matches feature labels and shortcuts by symbols, names, or compact text", () => {
    expect(shortcutMatchesQuery(bold, bold.label, "加粗")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "bold")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "⌘⇧B")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "command+shift+b")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "cmd shift b")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "shiftb")).toBe(true);
    expect(shortcutMatchesQuery(utools, utools.label, "⌘b")).toBe(true);
    expect(shortcutMatchesQuery(utools, utools.label, "ctrl+b")).toBe(true);
    expect(shortcutMatchesQuery(bold, bold.label, "不存在的功能")).toBe(false);
  });

  it("searches the currently displayed draft key and never matches the old saved key", () => {
    const draftItem = {
      ...bold,
      key: "Command+B",
      defaultKey: "Command+B",
      currentKey: "Command+Shift+9",
    } as ShortcutItemData;
    expect(
      shortcutMatchesQuery(draftItem, draftItem.label, "Command+Shift+9", "Command+Shift+9"),
    ).toBe(true);
    expect(shortcutMatchesQuery(draftItem, draftItem.label, "⌘⇧9", "Command+Shift+9")).toBe(true);
    expect(shortcutMatchesQuery(draftItem, draftItem.label, "Command+B", "Command+Shift+9")).toBe(
      false,
    );
    expect(shortcutMatchesQuery(draftItem, draftItem.label, "⌘B", "Command+Shift+9")).toBe(false);
  });

  it("matches comma keys across formatted and Mod spellings", () => {
    const openSettings = item({
      id: "settings.open",
      commandId: "settings.open",
      label: "打开设置",
      key: "Command+,",
      defaultKey: "Command+,",
    });
    expect(shortcutMatchesQuery(openSettings, openSettings.label, ",")).toBe(true);
    expect(shortcutMatchesQuery(openSettings, openSettings.label, "⌘,")).toBe(true);
    expect(shortcutMatchesQuery(openSettings, openSettings.label, "Command+,")).toBe(true);
    expect(shortcutMatchesQuery(openSettings, openSettings.label, "Ctrl+,")).toBe(false);
    const rawMod = { ...openSettings, key: "Mod-," };
    expect(shortcutMatchesQuery(rawMod, rawMod.label, "Mod-,")).toBe(true);
    expect(shortcutMatchesQuery(rawMod, rawMod.label, "⌘,")).toBe(true);
    expect(shortcutMatchesQuery(rawMod, rawMod.label, "Ctrl+,")).toBe(true);
    expect(shortcutMatchesQuery(rawMod, rawMod.label, "⌘B")).toBe(false);
  });
});
