import { describe, expect, it } from "vitest";

import {
  computeDirtyState,
  createBuiltInEditorFeature,
  createMarkdownFormattingFeature,
  createEditorSearchFeature,
  createCommandRegistry,
  collectRawFragments,
  createDocumentState,
  createEditorContent,
  createFeatureRegistry,
  createKeymapRegistry,
  getRawFragmentSaveSource,
  markSaved,
  RawFragmentRangeError,
  serializeWithRawFragments,
  serializeEditorContent,
  updateRawMarkdown,
  type RawFragment,
} from "../src/index.ts";

describe("core domain feature", () => {
  it("leaves host-owned table/MDX/Mermaid insertion UI out of core", () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    createBuiltInEditorFeature().setup({ commands, keymaps });

    const commandIds = commands.list().map((command) => command.id);
    const keymapCommands = keymaps.list().map((keymap) => keymap.commandId);
    for (const id of [
      "mdx.openComponentMenu",
      "table.insert",
      "insert.mermaid.flowchart",
      "insert.mermaid.sequence",
    ]) {
      expect(commandIds).not.toContain(id);
      expect(keymapCommands).not.toContain(id);
    }
  });

  it("registers formatting and search commands and keymaps", async () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    let formattedCommand: string | null = null;
    let findOpened = false;
    let replaceOpened = false;

    createMarkdownFormattingFeature().setup({ commands, keymaps });
    createEditorSearchFeature().setup({ commands, keymaps });

    expect(keymaps.list().map((k) => k.id)).toContain("format.strikethrough");
    expect(keymaps.list().map((k) => k.id)).toContain("editor.find");
    expect(keymaps.list().map((k) => k.id)).toContain("editor.replace");
    expect(
      commands
        .listAvailable(
          {
            document: createDocumentState(),
            actions: {
              executeFormatting: () => true,
              openFind: () => true,
              openReplace: () => true,
            },
          },
          "command-palette",
        )
        .map((command) => command.id),
    ).toEqual(expect.arrayContaining(["format.strikethrough", "editor.find", "editor.replace"]));

    expect(
      await commands.dispatch("format.strikethrough", {
        document: createDocumentState(),
        actions: {
          executeFormatting: (id) => {
            formattedCommand = id;
          },
        },
      }),
    ).toBe(true);
    expect(formattedCommand).toBe("format.strikethrough");

    expect(
      await commands.dispatch("editor.find", {
        document: createDocumentState(),
        actions: {
          openFind: () => {
            findOpened = true;
          },
        },
      }),
    ).toBe(true);
    expect(findOpened).toBe(true);

    expect(
      await commands.dispatch("editor.replace", {
        document: createDocumentState(),
        actions: {
          openReplace: () => {
            replaceOpened = true;
          },
        },
      }),
    ).toBe(true);
    expect(replaceOpened).toBe(true);

    // 缺失 handler 不算已处理，列表也不把该命令当作可用。
    const withoutActions = {
      document: createDocumentState(),
      actions: {},
    };
    expect(await commands.dispatch("format.strikethrough", withoutActions)).toBe(false);
    expect(await commands.dispatch("editor.find", withoutActions)).toBe(false);
    expect(
      commands.listAvailable(withoutActions, "command-palette").map((command) => command.id),
    ).not.toContain("format.strikethrough");
  });
});

describe("Markdown round trips", () => {
  it("keeps fixture helpers out of the runtime entry", async () => {
    const core = await import("../src/index.ts");
    for (const name of [
      "parseMarkdownFixture",
      "roundTripMarkdownFixture",
      "serializeMarkdownDocument",
      "normalizeMarkdownForComparison",
    ]) {
      expect(core).not.toHaveProperty(name);
    }
  });

  it("treats two trailing spaces as a hard break even when normalizing CRLF", () => {
    const document = createDocumentState({ markdown: "A\r\nB\t\r\n\r\n\r\nC" });
    // 唯一的内容改动是硬换行，去掉行尾空格会误判为未修改。
    const change = document.applyEditorChange("A  \r\nB\t\r\n\r\n\r\nC", {
      kind: "renderer",
      clientId: "hard-break",
      sequence: 1,
    });
    expect(change.status).toBe("applied");
    expect(document.getSnapshot().isDirty).toBe(true);
    const saved = document.beginSave({ kind: "prompt" }).markdownLf;
    expect(saved).toBe("A  \nB\t\n\n\nC");
    expect(createDocumentState({ markdown: saved }).getSnapshot().markdown).toBe(saved);
  });

  it("rewrites a code fence without changing the surrounding Markdown", () => {
    const markdown = [
      "# Heading",
      "",
      "A paragraph with *emphasis*, **strong**, and [a link](https://example.com).",
      "",
      "- First item",
      "- Second item",
      "",
      "> Quoted text",
      "",
      "![Alt text](./image.png)",
      "",
      "```ts meta",
      "const value = 1;",
      "```",
      "",
    ].join("\n");

    const { rawFragments } = collectRawFragments(markdown);
    expect(rawFragments.map((fragment) => fragment.kind)).toEqual(["codeFence"]);
    expect(serializeWithRawFragments(markdown, rawFragments)).toBe(markdown);
    const edited = rawFragments.map((fragment) => ({
      ...fragment,
      dirty: true,
      serializedMarkdown: "```ts meta\nconst value = 42;\n```",
    }));
    expect(serializeWithRawFragments(markdown, edited)).toBe(markdown.replace("1;", "42;"));
  });

  it("keeps ordered lists and thematic breaks across an edit and reload", () => {
    const document = createDocumentState({ markdown: "1. One\n2. Two\n\n---\n" });
    document.applyEditorChange(document.getSnapshot().markdown.replace("Two", "Second"), {
      kind: "renderer",
      clientId: "ordered-list",
      sequence: 1,
    });
    const saved = document.beginSave({ kind: "prompt" }).markdownLf;
    expect(saved).toBe("1. One\n2. Second\n\n---\n");
    expect(createDocumentState({ markdown: saved }).getSnapshot().markdown).toBe(saved);
  });
});

describe("raw fragment preservation", () => {
  it("collects byte-equal raw fragments for M0 preservation risks", () => {
    const markdown = [
      "---",
      "# keep comment",
      'title:  "Spacing"',
      "date: 2026-06-06",
      "---",
      "",
      "import Demo from './Demo.mdx'",
      "export const value = 1",
      "",
      "{value + 1}",
      "",
      '<div class="raw">',
      "  HTML stays raw.",
      "</div>",
      "",
      '<UnknownCard prop = " spaced " />',
      "",
      'Paragraph with <InlineThing value="x" /> and {inlineValue}.',
      "",
      '```ts {1,3} title="demo.ts"',
      "const value = '<Unknown />';",
      "```",
      "",
    ].join("\n");

    const result = collectRawFragments(markdown);

    expect(result.rawFragments.map((fragment) => fragment.kind)).toEqual([
      "frontmatter",
      "mdxEsm",
      "mdxEsm",
      "mdxExpression",
      "htmlBlock",
      "unknownMdxFlow",
      "unknownMdxText",
      "mdxExpression",
      "codeFence",
    ]);
    expect(serializeWithRawFragments(markdown, result.rawFragments)).toBe(markdown);
  });

  it("localizes dirty raw fragment replacement by source range", () => {
    const markdown = ["Before", "<UnknownCard old />", "After", ""].join("\n");
    const result = collectRawFragments(markdown);
    const fragment = result.rawFragments[0];

    if (fragment === undefined) {
      throw new Error("Expected unknown MDX flow fragment");
    }

    expect(fragment?.rawSource).toBe("<UnknownCard old />\n");

    const serialized = serializeWithRawFragments(markdown, [
      {
        ...fragment,
        dirty: true,
        serializedMarkdown: "<UnknownCard new />",
      } satisfies RawFragment,
    ]);

    expect(serialized).toBe(["Before", "<UnknownCard new />", "After", ""].join("\n"));
  });

  it("fails explicitly instead of replacing a stale raw fragment range", () => {
    const markdown = ["Before", "<UnknownCard old />", "After", ""].join("\n");
    const fragment = collectRawFragments(markdown).rawFragments[0];

    if (fragment === undefined) {
      throw new Error("Expected unknown MDX flow fragment");
    }

    expect(() =>
      serializeWithRawFragments(`Inserted\n${markdown}`, [
        {
          ...fragment,
          dirty: true,
          serializedMarkdown: "<UnknownCard new />",
        } satisfies RawFragment,
      ]),
    ).toThrow(RawFragmentRangeError);
  });

  it("preserves CRLF frontmatter bytes", () => {
    const markdown = '---\r\ntitle:  "Spacing"\r\n---\r\n\r\nBody\r\n';
    const fragment = collectRawFragments(markdown).rawFragments[0];

    if (fragment === undefined) {
      throw new Error("Expected frontmatter fragment");
    }

    expect(fragment.kind).toBe("frontmatter");
    expect(fragment.rawSource).toBe('---\r\ntitle:  "Spacing"\r\n---\r\n');
    expect(serializeWithRawFragments(markdown, [fragment])).toBe(markdown);
  });
});

describe("content authority contracts", () => {
  it("derives dirty state from rawMarkdown and savedRawMarkdown only", () => {
    const content = createEditorContent({
      rawMarkdown: "# Current\n",
      savedRawMarkdown: "# Saved\n",
    });

    expect(content.dirty).toBe(true);
    expect(computeDirtyState(content)).toBe(true);
  });

  it("keeps rawMarkdown as the serialize/save authority", () => {
    const content = createEditorContent({
      rawMarkdown: "# Current\n\n<Unknown />\n",
      savedRawMarkdown: "# Current\n",
    });

    expect(serializeEditorContent(content)).toEqual({
      rawMarkdown: "# Current\n\n<Unknown />\n",
      rawFragments: [],
      dirty: true,
      saveAuthority: "rawMarkdown",
    });
  });

  it("updates the current raw content without moving the saved baseline", () => {
    const saved = createEditorContent({ rawMarkdown: "# Saved\n" });
    const edited = updateRawMarkdown(saved, "# Saved\n\nNew paragraph.\n");

    expect(edited.savedRawMarkdown).toBe("# Saved\n");
    expect(edited.dirty).toBe(true);
  });

  it("resets dirty state only after a successful save baseline update", () => {
    const edited = createEditorContent({
      rawMarkdown: "# Current\n",
      savedRawMarkdown: "# Saved\n",
    });

    expect(markSaved(edited)).toMatchObject({
      rawMarkdown: "# Current\n",
      savedRawMarkdown: "# Current\n",
      dirty: false,
    });
  });

  it("preserves untouched raw fragments byte-for-byte", () => {
    const fragment: RawFragment = {
      id: "frontmatter-1",
      kind: "frontmatter",
      rawSource: "---\ntitle:  Test\n---\n",
      dirty: false,
      serializedMarkdown: "---\ntitle: Test\n---\n",
    };

    expect(getRawFragmentSaveSource(fragment)).toBe("---\ntitle:  Test\n---\n");
  });

  it("accepts serializer output only for dirty raw fragments", () => {
    const fragment: RawFragment = {
      id: "mdx-1",
      kind: "unknownMdxFlow",
      rawSource: '<Widget type="info">Old</Widget>',
      dirty: true,
      serializedMarkdown: '<Widget type="warning">New</Widget>',
    };

    expect(getRawFragmentSaveSource(fragment)).toBe('<Widget type="warning">New</Widget>');
  });
});

describe("built-in feature registry", () => {
  it("registers editor commands and keymaps through FeatureRegistry", async () => {
    const commands = createCommandRegistry();
    const keymaps = createKeymapRegistry();
    const features = createFeatureRegistry();
    const calls: string[] = [];

    features.register(createBuiltInEditorFeature());
    features.activateAll({ commands, keymaps });

    // 域内内置命令清单：宿主自有命令（file.new/open/save、settings.open、app.about、
    // view.toggleSidebarPrimary、ai.*）与产品插入 UI（表格/MDX/Mermaid）已移交应用层，
    // core 不再认识这些 id。
    expect(commands.list().map((command) => command.id)).toEqual([
      "file.exportHtml",
      "file.exportPdf",
      "edit.copyAsHtml",
      "file.checkLinks",
      "edit.cjkTypography",
      "view.toggleSource",
      "view.toggleFocusMode",
      "view.toggleTypewriterMode",
      "view.showWysiwyg",
      "lint.run",
      "lint.fixAll",
      "lint.clear",
    ]);
    // 守卫：宿主命令的 id 不得回到 core 的内置清单（否则外部宿主会被 Inkpoint 的功能清单牵着走）。
    const hostOwnedIds = [
      "file.new",
      "file.open",
      "file.openRecent",
      "file.openFolder",
      "file.save",
      "file.saveAs",
      "file.history",
      "settings.open",
      "app.about",
      "view.toggleSidebarPrimary",
      "ai.continueWriting",
      "ai.fixGrammar",
    ];
    for (const id of hostOwnedIds) {
      expect(commands.list().map((command) => command.id)).not.toContain(id);
      expect(keymaps.list().map((keymap) => keymap.commandId)).not.toContain(id);
    }
    expect(keymaps.list().map((keymap) => `${keymap.key}:${keymap.commandId}`)).toContain(
      "Shift-Alt-L:lint.run",
    );
    expect(keymaps.list().map((keymap) => `${keymap.key}:${keymap.commandId}`)).toContain(
      "Shift-Alt-F:lint.fixAll",
    );
    expect(keymaps.list().map((keymap) => `${keymap.key}:${keymap.commandId}`)).not.toContain(
      "Mod-Shift-M:mdx.openComponentMenu",
    );
    expect(keymaps.list().map((keymap) => `${keymap.key}:${keymap.commandId}`)).not.toContain(
      "Mod-Alt-T:table.insert",
    );
    expect(calls).toEqual([]);
  });
});
