import { describe, expect, it, vi } from "vitest";
import { runtime } from "../../../src/app/runtime/editor-runtime";

describe("desktop command runtime registry", () => {
  it("registers document lock and workspace search commands without restoring the orphan link id", () => {
    const ids = runtime.commands.list().map((command) => command.id);
    expect(ids).toHaveLength(56);
    expect(new Set(ids).size).toBe(56);
    expect(ids).toEqual(
      expect.arrayContaining([
        "file.lockEditing",
        "file.unlockEditing",
        "workspace.search",
        "workspace.returnFromSearch",
      ]),
    );
    expect(ids).not.toContain("format.link");
  });

  it("dispatches plugin format.extra.run by exact id without prefix interception", async () => {
    const run = vi.fn();
    const registration = runtime.commands.register({
      id: "format.extra.run",
      title: "Extra formatting command",
      placement: ["command-palette"],
      run,
    });
    try {
      expect(
        await runtime.commands.dispatch("format.extra.run", { document: runtime.document }),
      ).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(
        runtime.commands
          .listAvailable({ document: runtime.document }, "command-palette")
          .map((command) => command.id),
      ).toContain("format.extra.run");
    } finally {
      registration.dispose();
    }
    expect(
      await runtime.commands.dispatch("format.extra.run", { document: runtime.document }),
    ).toBe(false);
  });

  it("rejects duplicate command ids instead of double-registering", () => {
    expect(() =>
      runtime.commands.register({
        id: "format.bold",
        title: "Duplicate Bold",
        run: () => undefined,
      }),
    ).toThrow("Command already registered: format.bold");
  });

  it("empty actions exposes only action-free commands and rejects action commands", async () => {
    const context = { document: runtime.document, actions: {} };
    const paletteIds = runtime.commands
      .listAvailable(context, "command-palette")
      .map((command) => command.id);
    // Every action-backed command (core + host) is unavailable; only direct desktop graph command remains.
    expect(paletteIds).toEqual(["view.showGraph"]);
    for (const id of [
      "format.bold",
      "editor.find",
      "file.exportHtml",
      "edit.cjkTypography",
      "view.toggleSource",
      "block.moveUp",
      "lint.run",
      "file.save",
      "file.lockEditing",
      "file.unlockEditing",
      "table.insert",
      "mdx.openComponentMenu",
      "insert.mermaid.flowchart",
    ]) {
      expect(await runtime.commands.dispatch(id, context)).toBe(false);
    }
  });
});
