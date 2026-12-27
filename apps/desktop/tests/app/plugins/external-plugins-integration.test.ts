// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginStatusEvent, StoredPlugin } from "../../../src/app/plugins/storage";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";

const state = vi.hoisted(() => ({
  records: [] as unknown[],
  tauri: false,
  request: undefined as ((event: { payload: { requestId: string } }) => void) | undefined,
  replies: [] as PluginStatusEvent[],
  listener: undefined as (() => void) | undefined,
  commands: new Map<string, { run(): unknown }>(),
  keymaps: new Map<string, { id: string; key: string }>(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => state.tauri,
  invoke: vi.fn(async () => false),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (_event: string, payload: PluginStatusEvent) => {
    if (payload.requestId) state.replies.push(payload);
  },
  listen: async (_event: string, request: typeof state.request) => {
    state.request = request;
    return () => {
      state.request = undefined;
    };
  },
}));
vi.mock("../../../src/app/plugins/storage", () => ({
  loadPlugins: async () => structuredClone(state.records),
  savePlugin: async (plugin: StoredPlugin) => {
    const current = (state.records as StoredPlugin[]).find((item) => item.id === plugin.id);
    if (!current || current.revision !== plugin.revision) throw new Error("Stale plugin revision");
    state.records = (state.records as StoredPlugin[]).map((item) =>
      item.id === plugin.id ? { ...plugin, revision: plugin.revision + 1 } : item,
    );
  },
  listenForPluginChanges: async (listener: () => void) => {
    state.listener = listener;
    return () => {
      state.listener = undefined;
    };
  },
}));
vi.mock("../../../src/app/runtime/editor-runtime", () => ({
  runtime: {
    document: {
      getSnapshot: () => ({ markdown: "before", documentGeneration: 2, contentRevision: 3 }),
    },
    commands: {
      register(command: { id: string; run(): unknown }) {
        state.commands.set(command.id, command);
        return { dispose: () => state.commands.delete(command.id) };
      },
    },
    // Mirrors core's registry: a key already bound is rejected, so tests catch the
    // same conflicts the real runtime would.
    keymaps: {
      register(keymap: { id: string; key: string }) {
        if ([...state.keymaps.values()].some((item) => item.key === keymap.key))
          throw new Error(`Ambiguous key binding: ${keymap.key}`);
        state.keymaps.set(keymap.id, keymap);
        return { dispose: () => state.keymaps.delete(keymap.id) };
      },
      findConflict(key: string) {
        return [...state.keymaps.values()].find((item) => item.key === key);
      },
      list: () => [...state.keymaps.values()],
      version: 0,
    },
  },
}));
import { normalizeSettings } from "../../../src/app/settings/persistence/storage";
import { useExternalPlugins } from "../../../src/app/plugins/use-external-plugins";

async function record(
  id: string,
  updateSettings = false,
  key = `Mod-Shift-${id.length % 10}`,
): Promise<StoredPlugin> {
  const pkg = {
    manifest: { id, name: id, version: "1", description: "test", apiVersion: 1 as const },
    code: `export default { activate(context) {
      context.commands.register({ id: context.manifest.id + '.command', title: 'Command', async run() {
        ${updateSettings ? "await context.settings.update({ enabled: true }); await context.settings.update({ enabled: false });" : ""}
        globalThis.pluginObservation = { settings: context.settings.get(), snapshot: context.editor.getSnapshot() };
        return context.editor.applyEdit({ markdown: 'after', expectedClientId: context.editor.getSnapshot().clientId, expectedGeneration: 2, expectedContentRevision: 3 });
      }});
      context.keymaps.register({ id: context.manifest.id + '.key', key: ${JSON.stringify(key)}, commandId: context.manifest.id + '.command' });
    } }`,
    examples: [],
    settings: { enabled: { type: "boolean" as const, label: "Enabled", default: false } },
  };
  const raw = JSON.stringify(pkg);
  const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    id,
    revision: 1,
    enabled: true,
    settings: { enabled: false },
    keymapOverrides: {},
    current: {
      package: pkg,
      raw,
      source: {
        owner: "author",
        repo: "plugins",
        releaseId: 1,
        tag: "v1",
        assetId: 2,
        pluginId: id,
        sha256,
      },
    },
    previous: null,
    pending: null,
  };
}

function RebindingHarness({ graph }: { graph: string }) {
  const { shortcuts } = normalizeSettings({
    shortcuts: [{ id: "editor.editGraphicalCodeBlock", key: graph }],
  });
  useExternalPlugins(null, shortcuts);
  return null;
}

describe("desktop external plugin lifecycle", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const edits: unknown[] = [];
  beforeEach(() => {
    state.records = [];
    state.tauri = false;
    state.replies.length = 0;
    state.commands.clear();
    state.keymaps.clear();
    edits.length = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("crypto", webcrypto);
    // Node imports data URLs; the application uses blob URLs in a real browser.
    vi.stubGlobal(
      "Blob",
      class {
        constructor(public parts: string[]) {}
      },
    );
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: (blob: { parts: string[] }) =>
        `data:text/javascript,${encodeURIComponent(blob.parts.join(""))}`,
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it("loads independent contributions, synchronizes settings, applies edits, and cleans up on disable and removal", async () => {
    state.records = [
      await record("author.one", false, "Mod-Shift-1"),
      await record("author.two", false, "Mod-Shift-2"),
    ];
    let pendingSettlement: Promise<{ status: "cancelled" }> | undefined;
    const ports = {
      clientId: "editor-test",
      getSelectionSnapshot: () => ({
        clientId: "editor-test",
        documentGeneration: 2,
        contentRevision: 3,
        anchor: 1,
        head: 4,
      }),
      applyExternalEdit: (request: unknown) => {
        edits.push(request);
        if (pendingSettlement) return { status: "queued-composition", settled: pendingSettlement };
        return { status: "applied" };
      },
    } as unknown as CodeMirrorEditorPorts;
    function Harness() {
      useExternalPlugins(ports, normalizeSettings({}).shortcuts);
      return null;
    }
    await act(async () => {
      root.render(createElement(Harness));
    });
    await vi.waitFor(() => expect(state.commands.size).toBe(2));
    expect(state.keymaps.size).toBe(0);
    state.records = (state.records as StoredPlugin[]).map((item) =>
      item.id === "author.two" ? { ...item, settings: { enabled: true } } : item,
    );
    await act(async () => {
      state.listener?.();
    });
    await vi.waitFor(async () => {
      await state.commands.get("author.two.command")!.run();
      expect(
        (globalThis as unknown as { pluginObservation: { settings: { enabled: boolean } } })
          .pluginObservation.settings.enabled,
      ).toBe(true);
    });
    expect(
      (globalThis as unknown as { pluginObservation: { snapshot: unknown } }).pluginObservation
        .snapshot,
    ).toEqual({
      clientId: "editor-test",
      markdown: "before",
      selection: { anchor: 1, head: 4 },
      documentGeneration: 2,
      contentRevision: 3,
    });
    expect(edits.at(-1)).toMatchObject({
      markdown: "after",
      expectedGeneration: 2,
      expectedContentRevision: 3,
      selection: "preserve-offset-clamped",
    });
    let finish!: (result: { status: "cancelled" }) => void;
    pendingSettlement = new Promise((resolve) => {
      finish = resolve;
    });
    const completed = vi.fn();
    const editCount = edits.length;
    const running = Promise.resolve(state.commands.get("author.two.command")!.run()).then(
      completed,
    );
    await vi.waitFor(() => expect(edits).toHaveLength(editCount + 1));
    expect(completed).not.toHaveBeenCalled();
    finish({ status: "cancelled" });
    await running;
    expect(completed).toHaveBeenCalledTimes(1);
    pendingSettlement = undefined;

    state.records = (state.records as StoredPlugin[]).map((item) =>
      item.id === "author.one" ? { ...item, enabled: false } : item,
    );
    await act(async () => {
      state.listener?.();
    });
    await vi.waitFor(() => expect(state.commands.has("author.one.command")).toBe(false));
    expect(state.commands.has("author.two.command")).toBe(true);
    expect(state.keymaps.has("author.one.key")).toBe(false);
    state.records = (state.records as StoredPlugin[]).map((item) =>
      item.id === "author.one" ? { ...item, settings: { enabled: true } } : item,
    );
    await act(async () => {
      state.listener?.();
    });
    expect(state.commands.has("author.one.command")).toBe(false);
    expect(state.commands.has("author.two.command")).toBe(true);
    state.records = [];
    await act(async () => {
      state.listener?.();
    });
    await vi.waitFor(() => expect(state.commands.size).toBe(0));
    expect(state.keymaps.size).toBe(0);
  });

  it("applies, clears and restores a saved command binding without a plugin default", async () => {
    const plugin = await record("author.user");
    state.records = [plugin];
    const ports = {
      getSelectionSnapshot: () => ({ anchor: 0, head: 0 }),
      applyExternalEdit: () => ({ status: "applied" }),
    } as unknown as CodeMirrorEditorPorts;
    function Harness() {
      useExternalPlugins(ports, normalizeSettings({}).shortcuts);
      return null;
    }
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(state.commands.size).toBe(1));
    expect(state.keymaps.size).toBe(0);
    for (const binding of ["Mod-Shift-Y", "", "Mod-Alt-Q"]) {
      state.records = (state.records as StoredPlugin[]).map((item) => ({
        ...item,
        keymapOverrides: binding ? { "author.user.command": binding } : {},
      }));
      await act(async () => state.listener?.());
      await vi.waitFor(() =>
        expect(state.keymaps.get("author.user.command")?.key).toBe(binding || undefined),
      );
    }
    state.records = (state.records as StoredPlugin[]).map((item) => ({ ...item, enabled: false }));
    await act(async () => state.listener?.());
    await vi.waitFor(() => expect(state.keymaps.size).toBe(0));
    state.records = (state.records as StoredPlugin[]).map((item) => ({ ...item, enabled: true }));
    await act(async () => state.listener?.());
    await vi.waitFor(() => expect(state.keymaps.get("author.user.command")?.key).toBe("Mod-Alt-Q"));
  });

  it("answers a correlated request only after a queued plugin rebind has settled", async () => {
    state.tauri = true;
    const plugin = await record("author.refresh");
    const id = "author.refresh.command";
    const key = "Mod-Shift-Y";
    const shortcuts = normalizeSettings({}).shortcuts;
    function Harness() {
      useExternalPlugins(null, shortcuts);
      return null;
    }
    state.records = [plugin];
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(state.commands.has(id)).toBe(true));
    state.records = [{ ...plugin, keymapOverrides: { [id]: key } }];
    await act(async () => {
      state.listener!();
      state.request!({ payload: { requestId: "rebind" } });
    });
    await vi.waitFor(() => expect(state.replies).toHaveLength(1));
    expect(state.replies[0]?.occupiedKeys).toContainEqual({ id, key });
    expect(state.replies[0]?.keymaps[0]).toMatchObject({ id, effectiveKey: key });
  });

  it("rechecks live plugin assignments on settings refresh without restarting the commands", async () => {
    const plugin = await record("author.draw");
    const id = "author.draw.command";
    const key = "Shift-Mod-y";
    state.records = [{ ...plugin, keymapOverrides: { [id]: key } }];
    const render = async (graph: string) =>
      act(async () => root.render(createElement(RebindingHarness, { graph })));
    await render("Mod-Shift-Y");
    await vi.waitFor(() => expect(state.commands.has(id)).toBe(true));
    const original = state.commands.get(id);
    expect(state.keymaps.has(id)).toBe(false);
    await render("");
    expect(state.keymaps.get(id)?.key).toBe(key);
    await render("Mod-Shift-Y");
    expect(state.keymaps.has(id)).toBe(false);
    expect(state.commands.get(id)).toBe(original);
    await render("Mod-Shift-X");
    expect(state.keymaps.get(id)?.key).toBe(key);
    state.records = [];
    await act(async () => state.listener?.());
    await vi.waitFor(() => expect(state.keymaps.size).toBe(0));
    state.records = [{ ...plugin, keymapOverrides: { [id]: "Mod-Shift-Enter" } }];
    await act(async () => state.listener?.());
    await vi.waitFor(() => expect(state.commands.has(id)).toBe(true));
    expect(state.keymaps.has(id)).toBe(false);
  });

  it("persists consecutive SDK settings updates before storage events arrive", async () => {
    state.records = [await record("author.settings", true)];
    const ports = {
      getSelectionSnapshot: () => ({ anchor: 0, head: 0 }),
      applyExternalEdit: () => ({ status: "applied" }),
    } as unknown as CodeMirrorEditorPorts;
    function Harness() {
      useExternalPlugins(ports, normalizeSettings({}).shortcuts);
      return null;
    }
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(state.commands.size).toBe(1));
    // No storage event is delivered between these writes, as can happen across windows.
    await state.commands.get("author.settings.command")!.run();
    expect(state.records[0]).toMatchObject({ revision: 3, settings: { enabled: false } });
  });

  it("leaves invalid or taken user bindings unbound, keeping the plugin active", async () => {
    const plugin = await record("author.keys", false, "Mod-Shift-3");
    state.keymaps.set("builtin.save", { id: "builtin.save", key: "Mod-s" });
    const ports = {
      getSelectionSnapshot: () => ({ anchor: 0, head: 0 }),
      applyExternalEdit: () => ({ status: "applied" }),
    } as unknown as CodeMirrorEditorPorts;
    function Harness() {
      useExternalPlugins(ports, normalizeSettings({}).shortcuts);
      return null;
    }
    for (const override of ["Mod-s", "Ctrl-x"]) {
      state.commands.clear();
      for (const id of state.keymaps.keys()) if (id !== "builtin.save") state.keymaps.delete(id);
      state.records = [{ ...plugin, keymapOverrides: { "author.keys.key": override } }];
      await act(async () => root.render(createElement(Harness)));
      // The command still registers, so a bad shortcut no longer disables the whole plugin.
      await vi.waitFor(() => expect(state.commands.has("author.keys.command")).toBe(true));
      expect(state.keymaps.has("author.keys.command")).toBe(false);
      await act(async () => root.render(createElement("div")));
    }
  });

  it("never registers a plugin suggestion automatically", async () => {
    state.keymaps.set("builtin.taken", { id: "builtin.taken", key: "Mod-Shift-4" });
    state.records = [await record("author.clash", false, "Mod-Shift-4")];
    const ports = {
      getSelectionSnapshot: () => ({ anchor: 0, head: 0 }),
      applyExternalEdit: () => ({ status: "applied" }),
    } as unknown as CodeMirrorEditorPorts;
    function Harness() {
      useExternalPlugins(ports, normalizeSettings({}).shortcuts);
      return null;
    }
    await act(async () => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(state.commands.has("author.clash.command")).toBe(true));
    expect(state.keymaps.has("author.clash.command")).toBe(false);
    expect(state.keymaps.get("builtin.taken")?.key).toBe("Mod-Shift-4");
  });
});
