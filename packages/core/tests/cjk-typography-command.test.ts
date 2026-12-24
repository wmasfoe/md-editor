import { describe, expect, it } from "vitest";

import {
  createBuiltInEditorFeature,
  createCommandRegistry,
  createDocumentState,
  createKeymapRegistry,
} from "../src/index.ts";

describe("CJK typography command", () => {
  it("is discoverable in the command palette", () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    createBuiltInEditorFeature().setup({ commands, keymaps });

    const palette = commands.listAvailable(
      {
        document: createDocumentState(),
        actions: { openCjkTypography: () => undefined },
      },
      "command-palette",
    );
    expect(palette.map((command) => command.id)).toContain("edit.cjkTypography");
    expect(palette.find((command) => command.id === "edit.cjkTypography")?.keywords).toContain(
      "排版",
    );
  });

  it("has no default shortcut so it cannot shadow existing key bindings", () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    createBuiltInEditorFeature().setup({ commands, keymaps });

    expect(keymaps.list().some((keymap) => keymap.commandId === "edit.cjkTypography")).toBe(false);
  });

  it("forwards to the host action that opens the diff preview", async () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    createBuiltInEditorFeature().setup({ commands, keymaps });

    let opened = 0;
    expect(
      await commands.dispatch("edit.cjkTypography", {
        document: createDocumentState(),
        actions: {
          openCjkTypography: () => {
            opened += 1;
          },
        },
      }),
    ).toBe(true);
    expect(opened).toBe(1);
  });
});
