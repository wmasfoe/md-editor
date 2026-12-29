import { describe, expect, it, vi } from "vitest";
import { HOST_COMMANDS, type HostCommandActionHandlers } from "@md-editor/app-ui";
import type { EditorActionHandlers } from "@md-editor/core";
import { runtime } from "../../../src/app/runtime/editor-runtime";

type DesktopActions = EditorActionHandlers & HostCommandActionHandlers;

/**
 * 桌面运行期的**真实装配**：域内特性 + 宿主特性 + 块操作特性。
 *
 * 这层测试守住三件只有桌面才成立的事：
 * 1. 全部宿主命令（含表格/MDX/Mermaid 插入 UI）真的注册进了 `runtime.commands`；
 * 2. 键位记录顺序保持搬家前的「先匹配先赢」赢家（域内先于宿主）；
 * 3. 命令在**本次** dispatch 的 context 上解析处理器 —— 文档/设置变化后重建的那一份，
 *    而不是模块里最后发布的那一份。
 */
describe("desktop host command wiring", () => {
  it("命令面板中每个宿主命令只注册一次", () => {
    const ids = runtime.commands.listByPlacement("command-palette").map(({ id }) => id);
    for (const command of HOST_COMMANDS) {
      expect(ids.filter((id) => id === command.id)).toEqual([command.id]);
    }
  });

  it("runtime 覆盖 56 个唯一命令并包含格式化、搜索、锁定与宿主插入 UI", () => {
    const ids = runtime.commands.list().map((command) => command.id);
    expect(ids).toHaveLength(56);
    expect(new Set(ids).size).toBe(56);
    for (const id of [
      "format.bold",
      "format.paragraph",
      "editor.find",
      "editor.replace",
      "file.lockEditing",
      "file.unlockEditing",
      "workspace.search",
      "workspace.returnFromSearch",
      "mdx.openComponentMenu",
      "table.insert",
      "insert.mermaid.flowchart",
      "insert.mermaid.sequence",
      "view.showGraph",
    ]) {
      expect(ids, `${id} 应已注册`).toContain(id);
    }
    const keymapIds = runtime.keymaps.list().map((keymap) => keymap.id);
    expect(keymapIds).toEqual(
      expect.arrayContaining([
        "format.bold",
        "editor.find",
        "workspace.search",
        "mdx.openComponentMenu",
        "table.insert",
        "view.toggleSource",
        "view.showGraph",
      ]),
    );
  });

  it("键位顺序：域内键位先于宿主键位（撞键时赢家与搬家前一致）", () => {
    const ids = runtime.keymaps.list().map((keymap) => keymap.id);
    // `lint.run`（域内，Shift-Alt-L）与 `ai.continueWriting`（宿主，Mod-Shift-A）本身不撞键，
    // 但用户可能把 lint.run 覆盖成 Mod-Shift-A —— 那时赢家取决于记录顺序，必须仍是域内。
    expect(ids.indexOf("lint.run")).toBeLessThan(ids.indexOf("ai.continueWriting"));
    expect(ids.indexOf("format.bold")).toBeLessThan(ids.indexOf("file.save"));
    const hostOwned = runtime.keymaps
      .list()
      .filter((keymap) => keymap.id.startsWith("ai.") || keymap.id.startsWith("file."))
      .filter((keymap) => keymap.owner !== undefined)
      .map((keymap) => keymap.id);
    expect(hostOwned, "宿主命令的键位不得声明 owner: editor").toEqual([]);
  });

  it("处理器随本次 dispatch 的 context 解析：状态变化后不会执行旧闭包", async () => {
    const beforeDoc = "before";
    const afterDoc = "after";
    let currentDoc = beforeDoc;
    const seen: string[] = [];
    const makeActions = (): DesktopActions => ({
      // 真实处理器读的是「当下」的文档与设置，而不是渲染期捕获的那一份
      saveDocument: () => {
        seen.push(currentDoc);
      },
    });

    await runtime.commands.dispatch("file.save", {
      document: runtime.document,
      actions: makeActions(),
    });
    expect(seen).toEqual([beforeDoc]);

    // 文档/设置变化后控制器会重建 commandActions 并随下一次 dispatch 传下来
    currentDoc = afterDoc;
    await runtime.commands.dispatch("file.save", {
      document: runtime.document,
      actions: makeActions(),
    });
    expect(seen).toEqual([beforeDoc, afterDoc]);
  });

  it("菜单命令 id 全部已注册：漏装一个 feature 会让菜单项静默失效", () => {
    // `apps/desktop/src/app/events/command-bindings.ts` 的 MENU_COMMANDS 覆盖域内 + 宿主两侧；
    // dispatch 对未注册 id 返回 false 且不抛错，所以这里逐个确认「菜单能按下的 id 都注册了」。
    const menuCommandIds = [
      "file.new",
      "file.open",
      "file.openRecent",
      "file.openFolder",
      "file.save",
      "file.saveAs",
      "settings.open",
      "view.toggleSource",
      "view.toggleSidebarPrimary",
      "view.toggleFocusMode",
      "view.toggleTypewriterMode",
      "table.insert",
      "edit.cjkTypography",
    ];
    const registered = new Set(runtime.commands.list().map((command) => command.id));
    const missing = menuCommandIds.filter((id) => !registered.has(id));
    expect(missing, "菜单项指向了未注册的命令").toEqual([]);
  });

  it("空 context 不会回落到上一次的处理器", async () => {
    const handler = vi.fn();
    await runtime.commands.dispatch("app.about", {
      document: runtime.document,
      actions: { openAbout: handler } as DesktopActions,
    });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      runtime.commands.dispatch("app.about", { document: runtime.document }),
    ).resolves.toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
