import { describe, expect, it, vi } from "vitest";
import {
  createBuiltInEditorFeature,
  createCommandRegistry,
  createEditorSearchFeature,
  createDocumentState,
  createKeymapRegistry,
  createMarkdownFormattingFeature,
  type CommandContext,
  type CommandDescriptor,
} from "../src/index.ts";

function createContext(actions: CommandContext["actions"] = {}): CommandContext {
  return { document: createDocumentState({ markdown: "" }), actions };
}

function command(id: string, overrides: Partial<CommandDescriptor> = {}): CommandDescriptor {
  return {
    id,
    title: id,
    run: () => undefined,
    ...overrides,
  };
}

describe("command dispatch/list contract", () => {
  it("checks when in both listAvailable and dispatch, fail-closed on throw", async () => {
    const commands = createCommandRegistry();
    const run = vi.fn();
    commands.register(
      command("cmd.false", { placement: ["command-palette"], when: () => false, run }),
    );
    commands.register(
      command("cmd.throws", {
        placement: ["command-palette"],
        when: () => {
          throw new Error("boom");
        },
        run,
      }),
    );
    commands.register(
      command("cmd.true", { placement: ["command-palette"], when: () => true, run }),
    );

    const listed = commands.listAvailable(createContext(), "command-palette").map((c) => c.id);
    expect(listed).toEqual(["cmd.true"]);
    expect(await commands.dispatch("cmd.false", createContext())).toBe(false);
    expect(await commands.dispatch("cmd.throws", createContext())).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await commands.dispatch("cmd.true", createContext())).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("requires when to return the boolean true: non-boolean truthy values are unavailable", async () => {
    const commands = createCommandRegistry();
    const run = vi.fn();
    // `1` 与 `"yes"` 都是 truthy，但 `when` 的契约是“返回布尔值 true”。
    // 若实现退化成 `Boolean(when(ctx))`，这两条会在列表里可见、dispatch 也会跑 `run`。
    commands.register(
      command("cmd.number", {
        placement: ["command-palette"],
        when: () => 1 as unknown as boolean,
        run,
      }),
    );
    commands.register(
      command("cmd.string", {
        placement: ["command-palette"],
        when: () => "yes" as unknown as boolean,
        run,
      }),
    );
    commands.register(
      command("cmd.true", { placement: ["command-palette"], when: () => true, run }),
    );

    expect(commands.listAvailable(createContext(), "command-palette").map((c) => c.id)).toEqual([
      "cmd.true",
    ]);
    expect(await commands.dispatch("cmd.number", createContext())).toBe(false);
    expect(await commands.dispatch("cmd.string", createContext())).toBe(false);
    expect(run).not.toHaveBeenCalled();

    expect(await commands.dispatch("cmd.true", createContext())).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("preserves void and async handled semantics while rejecting explicit false", async () => {
    const commands = createCommandRegistry();
    commands.register(command("sync.void", { placement: ["command-palette"] }));
    commands.register(command("sync.true", { placement: ["command-palette"], run: () => true }));
    commands.register(command("sync.false", { placement: ["command-palette"], run: () => false }));
    commands.register(
      command("async.void", {
        placement: ["command-palette"],
        run: async () => {
          await Promise.resolve();
        },
      }),
    );
    commands.register(
      command("async.false", {
        placement: ["command-palette"],
        run: async () => {
          await Promise.resolve();
          return false;
        },
      }),
    );

    for (const id of ["sync.void", "sync.true", "async.void"]) {
      expect(await commands.dispatch(id, createContext())).toBe(true);
    }
    for (const id of ["sync.false", "async.false"]) {
      expect(await commands.dispatch(id, createContext())).toBe(false);
    }
  });

  it("treats missing/invalid handlers as unavailable for list and dispatch", async () => {
    const commands = createCommandRegistry();
    commands.register(
      command("invalid.run", {
        placement: ["command-palette"],
        run: null as unknown as CommandDescriptor["run"],
      }),
    );
    expect(commands.listAvailable(createContext(), "command-palette")).toEqual([]);
    expect(await commands.dispatch("invalid.run", createContext())).toBe(false);

    const builtin = createCommandRegistry();
    createBuiltInEditorFeature().setup({
      commands: builtin,
      keymaps: createKeymapRegistry(),
    });
    const empty = createContext({});
    expect(await builtin.dispatch("edit.cjkTypography", empty)).toBe(false);
    expect(builtin.listAvailable(empty, "command-palette").map((c) => c.id)).not.toContain(
      "edit.cjkTypography",
    );
    expect(
      await builtin.dispatch("edit.cjkTypography", {
        ...empty,
        actions: { openCjkTypography: "not-a-function" as never },
      }),
    ).toBe(false);
    expect(
      builtin
        .listAvailable({ ...empty, actions: { openCjkTypography: () => false } }, "command-palette")
        .map((c) => c.id),
    ).toContain("edit.cjkTypography");
    expect(
      await builtin.dispatch("edit.cjkTypography", {
        ...empty,
        actions: { openCjkTypography: () => false },
      }),
    ).toBe(false);
  });

  it("propagates handler false for formatting/search features", async () => {
    const commands = createCommandRegistry();
    const keymaps = {
      register: () => ({ dispose: () => undefined }),
      unregister: () => false,
      list: () => [],
      findConflict: () => undefined,
      version: 0,
    };
    createMarkdownFormattingFeature().setup({ commands, keymaps: keymaps as never });
    createEditorSearchFeature().setup({ commands, keymaps: keymaps as never });

    expect(
      await commands.dispatch("format.bold", createContext({ executeFormatting: () => false })),
    ).toBe(false);
    expect(
      await commands.dispatch("format.bold", createContext({ executeFormatting: () => true })),
    ).toBe(true);
    expect(
      await commands.dispatch(
        "format.bold",
        createContext({ executeFormatting: async () => true }),
      ),
    ).toBe(true);
    expect(
      await commands.dispatch(
        "format.bold",
        createContext({ executeFormatting: async () => false }),
      ),
    ).toBe(false);
    expect(await commands.dispatch("editor.find", createContext({ openFind: () => false }))).toBe(
      false,
    );
    expect(
      await commands.dispatch("editor.replace", createContext({ openReplace: async () => false })),
    ).toBe(false);
  });

  it("tracks registry version and notifies subscribers only on real changes", () => {
    const commands = createCommandRegistry();
    const changes = vi.fn();
    const unsubscribe = commands.subscribe(changes);
    expect(commands.version).toBe(0);

    const first = commands.register(command("cmd.one"));
    expect(commands.version).toBe(1);
    expect(changes).toHaveBeenCalledTimes(1);

    first.dispose();
    expect(commands.version).toBe(2);
    expect(changes).toHaveBeenCalledTimes(2);

    const replacement = commands.register(command("cmd.one"));
    expect(commands.version).toBe(3);
    first.dispose(); // stale handle must not remove or notify replacement
    expect(commands.list().map((c) => c.id)).toEqual(["cmd.one"]);
    expect(commands.version).toBe(3);
    expect(changes).toHaveBeenCalledTimes(3);

    expect(commands.unregister("missing")).toBe(false);
    expect(commands.version).toBe(3);
    expect(commands.unregister("cmd.one")).toBe(true);
    expect(commands.version).toBe(4);
    replacement.dispose(); // stale after unregister
    expect(commands.version).toBe(4);
    expect(changes).toHaveBeenCalledTimes(4);
    unsubscribe();
  });
});
