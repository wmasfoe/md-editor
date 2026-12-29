import { describe, expect, it, vi } from "vitest";
import {
  createBuiltInKeymaps,
  createCommandRegistry,
  createDocumentState,
  createKeymapRegistry,
  type EditorActionHandlers,
} from "@md-editor/core";
import {
  HOST_COMMAND_KEYMAPS,
  HOST_COMMANDS,
  createHostCommandsFeature,
  mergedBuiltInKeymaps,
  resolveHostCommandAction,
  type HostCommandActionHandlers,
} from "../../src/commands/host-commands.ts";

/** macOS 的 muda 会把键名大写后再匹配，冲突判定必须大小写不敏感。 */
const normalizeChord = (key: string) => key.toLowerCase();

/** 类型守卫用例共用的处理器桩。 */
const stubHandler = () => undefined;

// 这些命令由宿主自行决定是否提供，不应占用默认键位。
const DOCUMENT_COMMANDS = [
  ["file.exportHtml", "exportHtml", "Export as HTML", "文件", "web"],
  ["file.exportPdf", "exportPdf", "Export as PDF", "文件", "打印"],
  ["edit.copyAsHtml", "copyAsHtml", "Copy as HTML", "编辑", "富文本"],
  ["file.checkLinks", "checkLinks", "Check Document Links & Lint", "工具", "链接"],
  ["edit.cjkTypography", "openCjkTypography", "Normalize CJK Typography", "编辑", "排版"],
] as const;

/**
 * 期望的 id ↔ 动作对照表。
 *
 * 刻意**手写**而不是从 `HOST_COMMANDS` 派生：如果实现里把 Save 与 Save As 的动作对调，
 * 从同一张表生成期望值的测试仍会通过，这条守卫就失效了。
 */
const EXPECTED_ID_ACTION_PAIRS: readonly (readonly [string, keyof HostCommandActionHandlers])[] = [
  ["file.new", "newDocument"],
  ["file.open", "openDocument"],
  ["file.openRecent", "openRecentDocument"],
  ["file.openFolder", "openFolder"],
  ["file.save", "saveDocument"],
  ["file.saveAs", "saveDocumentAs"],
  ["file.history", "openDocumentHistory"],
  ...DOCUMENT_COMMANDS.map(([id, action]) => [id, action] as const),
  ["settings.open", "openSettings"],
  ["app.about", "openAbout"],
  ["view.toggleSidebarPrimary", "toggleSidebarPrimary"],
  ["workspace.search", "searchWorkspace"],
  ["workspace.returnFromSearch", "returnFromWorkspaceSearch"],
  ["ai.continueWriting", "continueAiWriting"],
  ["ai.fixGrammar", "fixAiGrammar"],
  ["mdx.openComponentMenu", "openMdxComponentMenu"],
  ["table.insert", "openInsertTableDialog"],
  ["insert.mermaid.flowchart", "insertMermaidFlowchart"],
  ["insert.mermaid.sequence", "insertMermaidSequence"],
];

/** 为宿主清单用例提供全部已声明动作（与 EXPECTED 表同源仅用于测试装置）。 */
function allHostHandlers(
  overrides: Partial<
    Record<keyof HostCommandActionHandlers, () => boolean | void | Promise<boolean | void>>
  > = {},
): EditorActionHandlers & HostCommandActionHandlers {
  const handlers: Record<string, () => boolean | void | Promise<boolean | void>> = {};
  for (const [, action] of EXPECTED_ID_ACTION_PAIRS) {
    handlers[action] = overrides[action] ?? (() => undefined);
  }
  return handlers;
}

/** 建一份「已注册」的宿主命令注册表，供多条用例复用。 */
function setupHostCommands() {
  const commands = createCommandRegistry();
  const keymaps = createKeymapRegistry();
  createHostCommandsFeature().setup({ commands, keymaps });
  return { commands, keymaps };
}

describe("宿主命令清单", () => {
  it("id 与动作一一对应，且与手写的对照表完全一致", () => {
    const actual = HOST_COMMANDS.map((command) => [command.id, command.action] as const);
    expect(actual).toEqual(EXPECTED_ID_ACTION_PAIRS.map(([id, action]) => [id, action]));
    const ids = HOST_COMMANDS.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("每条默认键位都指向清单里的命令，且只有 12 条命令有默认 chord", () => {
    const ids = new Set(HOST_COMMANDS.map((command) => command.id));
    for (const keymap of HOST_COMMAND_KEYMAPS) {
      expect(ids.has(keymap.commandId), `${keymap.commandId} 不在宿主命令清单里`).toBe(true);
      expect(keymap.id).toBe(keymap.commandId);
      // owner 缺省即 host：宿主安装监听并派发，编辑器一条都不绑
      expect(keymap.owner).toBeUndefined();
    }
    const unbound = HOST_COMMANDS.map((command) => command.id).filter(
      (id) => !HOST_COMMAND_KEYMAPS.some((keymap) => keymap.commandId === id),
    );
    expect(unbound.toSorted()).toEqual([
      "app.about",
      "edit.cjkTypography",
      "edit.copyAsHtml",
      "file.checkLinks",
      "file.exportHtml",
      "file.exportPdf",
      "file.history",
      "file.openRecent",
      "insert.mermaid.flowchart",
      "insert.mermaid.sequence",
      "workspace.returnFromSearch",
    ]);
  });

  it("默认 chord 的字面值逐个钉住（含 file.saveAs：Rust 菜单加速键按 id 查它）", () => {
    const chords = Object.fromEntries(
      HOST_COMMAND_KEYMAPS.map((keymap) => [keymap.id, keymap.key] as const),
    );
    expect(chords).toEqual({
      "mdx.openComponentMenu": "Mod-Shift-M",
      "table.insert": "Mod-Alt-T",
      "view.toggleSidebarPrimary": "Mod-Shift-B",
      "workspace.search": "Mod-Shift-F",
      "settings.open": "Mod-,",
      "file.save": "Mod-s",
      "file.saveAs": "Mod-Alt-S",
      "file.new": "Mod-n",
      "file.open": "Mod-o",
      "file.openFolder": "Mod-Alt-O",
      "ai.continueWriting": "Mod-Shift-A",
      "ai.fixGrammar": "Mod-Shift-G",
    });
  });

  it("宿主键位顺序与搬家前一致：撞键时赢家不变", () => {
    // 派发按 `keymaps.list()` 取第一条命中。旧 core 里的记录顺序是
    // sidebar → settings → file.save → file.saveAs → new → open → openFolder → ai.*，
    // 这里逐条对齐，所以「把 settings.open 改成 Mod-s」的用户 ⌘S 仍打开设置。
    expect(HOST_COMMAND_KEYMAPS.map((keymap) => keymap.id)).toEqual([
      "mdx.openComponentMenu",
      "table.insert",
      "view.toggleSidebarPrimary",
      "workspace.search",
      "settings.open",
      "file.save",
      "file.saveAs",
      "file.new",
      "file.open",
      "file.openFolder",
      "ai.continueWriting",
      "ai.fixGrammar",
    ]);
    const ids = HOST_COMMAND_KEYMAPS.map((keymap) => keymap.id);
    expect(ids.indexOf("settings.open")).toBeLessThan(ids.indexOf("file.save"));
  });

  it("宿主键位与 core 域内键位没有大小写不敏感的重键", () => {
    // macOS 的 muda 会把键名 to_uppercase 再匹配，`Mod-Alt-T` 与 `Mod-Alt-t` 是同一个
    // OS 级加速键，因此冲突判定必须大小写不敏感 —— Rust 侧的碰撞测试无法证明与 TS 的
    // 默认表一致，这里补一条跨表的同源校验。
    const domain = createBuiltInKeymaps().map((keymap) => ({
      id: keymap.id,
      key: normalizeChord(keymap.key),
    }));
    for (const keymap of HOST_COMMAND_KEYMAPS) {
      const collision = domain.find((entry) => entry.key === normalizeChord(keymap.key));
      expect(
        collision,
        `${keymap.id} (${keymap.key}) 与域内 ${collision?.id} 撞键`,
      ).toBeUndefined();
    }
    const hostKeys = HOST_COMMAND_KEYMAPS.map((keymap) => normalizeChord(keymap.key));
    expect(new Set(hostKeys).size).toBe(hostKeys.length);
  });
});

describe("createHostCommandsFeature", () => {
  it("注册完整宿主命令与键位清单，所有命令都声明了命令面板放置", () => {
    const { commands, keymaps } = setupHostCommands();

    expect(
      commands
        .list()
        .map((command) => command.id)
        .toSorted(),
    ).toEqual(EXPECTED_ID_ACTION_PAIRS.map(([id]) => id).toSorted());
    for (const descriptor of commands.list()) {
      expect(descriptor.placement).toContain("command-palette");
    }
    expect(
      keymaps
        .list()
        .map((keymap) => keymap.commandId)
        .toSorted(),
    ).toEqual(HOST_COMMAND_KEYMAPS.map((keymap) => keymap.commandId).toSorted());
  });

  it("命令面板的顺序由 registry 按 group + title 排序，与注册顺序无关", () => {
    const { commands } = setupHostCommands();
    const listed = commands.list();
    const palette = commands.listAvailable(
      { document: undefined as never, actions: allHostHandlers() },
      "command-palette",
    );
    // registry 固定用 en-US collation 排序（不跟随进程 locale），断言必须同一口径，
    // 否则在 zh_CN 等 locale 下会误报失败。
    const collator = new Intl.Collator("en-US");

    expect(palette.map((command) => command.id).toSorted()).toEqual(
      listed.map((command) => command.id).toSorted(),
    );
    // 已按 (group, title) 排序：相邻两项必须有序
    for (let index = 1; index < palette.length; index += 1) {
      const previous = palette[index - 1];
      const current = palette[index];
      const ordered =
        collator.compare(previous.group ?? "", current.group ?? "") < 0 ||
        (collator.compare(previous.group ?? "", current.group ?? "") === 0 &&
          collator.compare(previous.title, current.title) <= 0);
      expect(ordered, `${previous.id} 应排在 ${current.id} 之前`).toBe(true);
    }
    // 注册顺序（file.* 打头）不得泄漏到面板顺序里（"AI" 组排最前）
    expect(listed[0].group).toBe("文件");
    expect(palette[0].group).toBe("AI");
  });

  it("表驱动：每个 id 各自只调用自己的处理器一次（id ↔ action 不串线）", async () => {
    const { commands } = setupHostCommands();
    const calls: string[] = [];
    const handlers: Record<string, () => void> = {};
    for (const [id, action] of EXPECTED_ID_ACTION_PAIRS) {
      handlers[action] = () => calls.push(id);
    }

    for (const [id] of EXPECTED_ID_ACTION_PAIRS) {
      calls.length = 0;
      await commands.dispatch(id, {
        document: undefined as never,
        actions: handlers,
      });
      expect(calls, `${id} 应恰好触发它自己的处理器`).toEqual([id]);
    }
  });

  it.each(DOCUMENT_COMMANDS)(
    "%s 只在处理器可用时展示一次，按本次上下文分发并保留未处理结果",
    async (id, action, title, group, keyword) => {
      const { commands } = setupHostCommands();
      const first = createDocumentState({ markdown: "first" });
      const second = createDocumentState({ markdown: "second" });
      const seen: string[] = [];
      const context = (document: typeof first, result: boolean | Promise<boolean>) => ({
        document,
        actions: allHostHandlers({
          [action]: () => {
            seen.push(document.getSnapshot().markdown);
            return result;
          },
        }),
      });
      const initial = context(first, false);
      const entries = commands.listAvailable(initial, "command-palette").filter((c) => c.id === id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        title,
        group,
        keywords: expect.arrayContaining([keyword]),
      });
      expect(await commands.dispatch(id, initial)).toBe(false);
      expect(await commands.dispatch(id, context(second, Promise.resolve(true)))).toBe(true);
      expect(await commands.dispatch(id, context(second, Promise.resolve(false)))).toBe(false);

      // 卸载或失效的处理器不能回退到上一次分发的文档。
      for (const actions of [undefined, { [action]: "invalid" }]) {
        const inactive = { document: second, actions };
        expect(commands.listAvailable(inactive, "command-palette")).toEqual([]);
        expect(await commands.dispatch(id, inactive)).toBe(false);
      }
      expect(seen).toEqual(["first", "second", "second"]);
    },
  );

  it("处理器绑定在**本次** dispatch 的 context 上：两次分发各用各的处理器", async () => {
    const { commands } = setupHostCommands();
    const first = vi.fn();
    const second = vi.fn();

    await commands.dispatch("file.save", {
      document: undefined as never,
      actions: allHostHandlers({ saveDocument: first }),
    });
    expect(first).toHaveBeenCalledTimes(1);

    await commands.dispatch("file.save", {
      document: undefined as never,
      actions: allHostHandlers({ saveDocument: second }),
    });
    expect(second).toHaveBeenCalledTimes(1);
    // 旧上下文不得被复用（这正是「模块级最后发布的那一份」会犯的错）
    expect(first).toHaveBeenCalledTimes(1);

    // 空上下文（已卸载的控制器）不会回落到上一次的处理器
    await commands.dispatch("file.save", { document: undefined as never, actions: {} });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("处理器缺失或非法时不报 handled，也不抛错", async () => {
    const { commands } = setupHostCommands();
    const context = { document: undefined as never };
    expect(await commands.dispatch("app.about", context)).toBe(false);
    expect(
      await commands.dispatch("app.about", {
        ...context,
        actions: allHostHandlers({ openAbout: "not a function" as never }),
      }),
    ).toBe(false);
    expect(commands.listAvailable(context, "command-palette").map((command) => command.id)).toEqual(
      [],
    );
  });

  it("handled 语义：void/异步 void 为 true，明确返回 false 为 false", async () => {
    const { commands } = setupHostCommands();
    const context = { document: undefined as never };
    expect(
      await commands.dispatch("app.about", {
        ...context,
        actions: allHostHandlers({ openAbout: () => undefined }),
      }),
    ).toBe(true);
    expect(
      await commands.dispatch("app.about", {
        ...context,
        actions: allHostHandlers({
          openAbout: async () => {
            await Promise.resolve();
          },
        }),
      }),
    ).toBe(true);
    expect(
      await commands.dispatch("app.about", {
        ...context,
        actions: allHostHandlers({ openAbout: () => false }),
      }),
    ).toBe(false);
    expect(
      await commands.dispatch("app.about", {
        ...context,
        actions: allHostHandlers({ openAbout: async () => false }),
      }),
    ).toBe(false);
  });
});

describe("resolveHostCommandAction（应用层类型守卫）", () => {
  it("只接受对象上那些确实是函数的槽位", () => {
    expect(resolveHostCommandAction({ saveDocument: stubHandler }, "saveDocument")).toBe(
      stubHandler,
    );
    expect(resolveHostCommandAction(null, "saveDocument")).toBeNull();
    expect(resolveHostCommandAction(undefined, "saveDocument")).toBeNull();
    expect(resolveHostCommandAction({}, "saveDocument")).toBeNull();
    expect(resolveHostCommandAction({ saveDocument: "x" }, "saveDocument")).toBeNull();
    // 与具体槽位同名才算命中：不串到别的动作
    expect(resolveHostCommandAction({ saveDocumentAs: stubHandler }, "saveDocument")).toBeNull();
  });
});

describe("mergedBuiltInKeymaps", () => {
  it("合并后域内表与宿主表都在，且 id 唯一", () => {
    const merged = mergedBuiltInKeymaps(createBuiltInKeymaps());
    const ids = merged.map((keymap) => keymap.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("format.bold");
    expect(ids).toContain("file.save");
    expect(ids).toContain("settings.open");
  });

  it("域内键位排在宿主键位之前：与搬家前的「先匹配先赢」赢家一致", () => {
    // 桌面键盘派发按 keymaps.list() 顺序取第一条命中。搬家前 core 的内置特性先于 AI 特性
    // 注册，所以 `lint.run` 与 `ai.continueWriting` 撞键时赢家是 lint.run；合并表必须保持。
    const merged = mergedBuiltInKeymaps(createBuiltInKeymaps());
    const ids = merged.map((keymap) => keymap.id);
    expect(ids.indexOf("lint.run")).toBeLessThan(ids.indexOf("ai.continueWriting"));
    expect(ids.indexOf("format.bold")).toBeLessThan(ids.indexOf("file.save"));
    // 宿主内部也保持旧顺序：settings.open 先于 file.save
    expect(ids.indexOf("settings.open")).toBeLessThan(ids.indexOf("file.save"));
    expect(ids.indexOf("view.toggleSidebarPrimary")).toBeLessThan(ids.indexOf("settings.open"));
  });
});
