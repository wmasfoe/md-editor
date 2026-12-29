import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareSettingsSave } from "../../../src/app/controller/prepare-settings-save";
import {
  APP_SETTINGS_CHANGED_EVENT,
  LOCAL_STORAGE_KEY,
  commandPalettePins,
  createDefaultSettings,
  loadAppSettings,
  normalizeCommandPaletteSettings,
  saveAppSettings,
} from "../../../src/app/settings/app-settings";
import { createCommandPinWriter } from "../../../src/app/settings/command-palette/write-queue";
import type { CommandPinChange } from "../../../src/app/settings/command-palette/types";

function installLocalStorage(settings: unknown = {}) {
  const events = new EventTarget();
  const storage = {
    getItem: vi.fn((): string | null => JSON.stringify(settings)),
    setItem: vi.fn((_key: string, value: string) => {
      settings = JSON.parse(value);
    }),
  };
  vi.stubGlobal("window", events);
  vi.stubGlobal("localStorage", storage);
  return { events, storage };
}

async function updatePins() {
  await commandPalettePins({ commandId: "file.save", pinned: false });
  await commandPalettePins({ commandId: "view.toggleSource", pinned: true });
  await commandPalettePins({ commandId: "plugin.uninstalled", pinned: true });
}

afterEach(() => vi.unstubAllGlobals());

describe("command palette pin settings", () => {
  it("normalizes malformed entries and retains unknown IDs in first appearance order", () => {
    expect(createDefaultSettings().commandPalette).toEqual({ pinnedCommandIds: [] });
    expect(normalizeCommandPaletteSettings(["file.save"])).toEqual({ pinnedCommandIds: [] });
    expect(normalizeCommandPaletteSettings({ pinnedCommandIds: "file.save" })).toEqual({
      pinnedCommandIds: [],
    });
    expect(
      normalizeCommandPaletteSettings({
        pinnedCommandIds: [" plugin.missing ", 2, null, "file.save", "plugin.missing", "", "   "],
      }),
    ).toEqual({ pinnedCommandIds: ["plugin.missing", "file.save"] });
  });

  it.each(["pins-first", "settings-first"] as const)(
    "merges a stale settings draft with independent pin updates (%s)",
    async (order) => {
      const { events, storage } = installLocalStorage({
        assetsDirectory: "fixtures",
        commandPalette: { pinnedCommandIds: ["plugin.uninstalled", "file.save"], future: true },
        futureSetting: 42,
      });
      const changeEvent = vi.fn();
      events.addEventListener(APP_SETTINGS_CHANGED_EVENT, changeEvent);
      const baseline = await loadAppSettings();
      const draft = {
        shortcutDrafts: {},
        assetsDirectoryDraft: baseline.assetsDirectory,
        editorSettingsDraft: baseline.editor,
        themeDraft: { ...baseline.theme, mode: "dark" as const },
        aiSettingsDraft: baseline.ai,
        updateSettingsDraft: baseline.update,
        pluginsDraft: baseline.plugins,
        mcpBridgeDraft: baseline.mcpBridge,
        dictationDraft: baseline.dictation,
        languageDraft: "ja" as const,
        errorReportingDraft: baseline.errorReporting,
      };
      const stale = await prepareSettingsSave({
        draft,
        baseline: () => baseline,
        isCurrent: () => true,
        confirmDestination: async () => "confirm",
        pauseBackgroundProcessing: () => {},
        translate: (_key, options) => String(options?.defaultValue ?? ""),
        checkPluginShortcuts: false,
        onValidationError: () => {},
      });
      if (!stale) throw new Error("Expected a valid settings draft");
      if (order === "pins-first") await updatePins();
      const saved = await saveAppSettings(stale);
      if (order === "settings-first") await updatePins();

      const newest = ["plugin.uninstalled", "view.toggleSource"];
      expect(saved.commandPalette.pinnedCommandIds).toEqual(
        order === "pins-first" ? newest : baseline.commandPalette.pinnedCommandIds,
      );
      expect(changeEvent).toHaveBeenCalledTimes(1);
      expect(changeEvent.mock.calls[0]?.[0].detail).toEqual(saved);
      const restarted = await loadAppSettings();
      expect(restarted.language).toBe("ja");
      expect(restarted.theme.mode).toBe("dark");
      expect(restarted.assetsDirectory).toBe("fixtures");
      expect(restarted.commandPalette.pinnedCommandIds).toEqual(newest);
      expect(JSON.parse(storage.getItem() ?? "{}")).toMatchObject({
        commandPalette: { pinnedCommandIds: newest, future: true },
        futureSetting: 42,
      });
    },
  );

  it("does not revive a removed section from a stale settings draft", async () => {
    const { storage } = installLocalStorage();
    const stale = {
      ...createDefaultSettings(),
      commandPalette: { pinnedCommandIds: ["file.save"] },
    };
    await expect(saveAppSettings(stale)).resolves.toMatchObject({
      commandPalette: { pinnedCommandIds: [] },
    });
    expect(JSON.parse(storage.getItem() ?? "{}")).not.toHaveProperty("commandPalette");
  });

  it("rejects writes when the existing JSON cannot be read or the replacement fails", async () => {
    const { storage } = installLocalStorage({
      commandPalette: { pinnedCommandIds: ["file.save"] },
    });
    const change = { commandId: "file.save", pinned: false };
    storage.getItem.mockReturnValueOnce("{bad JSON");
    await expect(commandPalettePins(change)).rejects.toThrow(/JSON/);
    storage.getItem.mockReturnValueOnce("[]");
    await expect(saveAppSettings(createDefaultSettings())).rejects.toThrow(
      "Existing settings must be an object",
    );
    expect(storage.setItem).not.toHaveBeenCalled();

    storage.setItem.mockImplementationOnce(() => {
      throw new Error("quota exceeded");
    });
    await expect(commandPalettePins(change)).rejects.toThrow("quota exceeded");
    await expect(commandPalettePins()).resolves.toEqual(["file.save"]);
    expect(storage.setItem).toHaveBeenCalledWith(LOCAL_STORAGE_KEY, expect.any(String));
  });
});

describe("command palette pin write queue", () => {
  it("serializes fast A/B/remove A, retaining newer intent while older receipts arrive", async () => {
    const writes = Array.from({ length: 3 }, () => Promise.withResolvers<readonly string[]>());
    const persist = vi.fn((_change?: CommandPinChange) => Promise.reject(new Error("extra write")));
    for (const write of writes) persist.mockReturnValueOnce(write.promise);
    const visible = vi.fn();
    const failed = vi.fn();
    const writer = createCommandPinWriter(persist);
    writer.hydrate(["plugin.missing"]);

    writer.toggle("A", visible, failed);
    writer.toggle("B", visible, failed);
    writer.toggle("A", visible, failed);
    expect(visible).toHaveBeenLastCalledWith(["plugin.missing", "B"]);
    expect(persist.mock.calls).toEqual([[{ commandId: "A", pinned: true }]]);

    writes[0]?.resolve(["plugin.missing", "A"]);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(2));
    expect(visible).toHaveBeenLastCalledWith(["plugin.missing", "B"]);
    writes[1]?.resolve(["plugin.missing", "A", "B"]);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(3));
    expect(visible).toHaveBeenLastCalledWith(["plugin.missing", "B"]);
    writes[2]?.resolve(["plugin.missing", "B"]);
    await vi.waitFor(() => expect(visible).toHaveBeenCalledTimes(6));
    expect(persist.mock.calls).toEqual([
      [{ commandId: "A", pinned: true }],
      [{ commandId: "B", pinned: true }],
      [{ commandId: "A", pinned: false }],
    ]);
    expect(failed).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "rereads an unknown outcome before settling it (disk changed=%s)",
    async (written) => {
      const firstWrite = Promise.withResolvers<readonly string[]>();
      const persist = vi.fn((_change?: CommandPinChange) => Promise.resolve<readonly string[]>([]));
      persist.mockReturnValueOnce(firstWrite.promise);
      persist.mockResolvedValueOnce(written ? ["A"] : []);
      persist.mockResolvedValueOnce(written ? ["A", "B"] : ["B"]);
      const publish = vi.fn();
      const failure = vi.fn();
      const writer = createCommandPinWriter(persist);
      writer.toggle("A", publish, failure);
      writer.toggle("B", publish, failure);

      firstWrite.reject(new Error("receipt lost"));
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(4));
      expect(persist.mock.calls).toEqual([
        [{ commandId: "A", pinned: true }],
        [],
        [{ commandId: "B", pinned: true }],
      ]);
      expect(publish).toHaveBeenLastCalledWith(written ? ["A", "B"] : ["B"]);
      expect(failure).toHaveBeenCalledTimes(written ? 0 : 1);
    },
  );
});
