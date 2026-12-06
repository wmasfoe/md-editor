/**
 * @file sidebar-commands.test.ts
 * @description 桌面端关系模式命令的装配契约。
 *
 * 命令只属于桌面端：它必须在桌面 runtime 注册（命令面板可搜、快捷键可派发），
 * 且**不得**进入 `@md-editor/app-ui` 的共享 `HOST_COMMANDS`（Web / uTools 没有引用索引）。
 * `Mod-Alt-G` 还必须与既有默认键位表互不冲突。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { HOST_COMMANDS } from "@md-editor/app-ui";
import { S1_REGISTERED_COMMAND_IDS } from "../../../src/app/s1-capability-inventory";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import {
  DESKTOP_SIDEBAR_KEYMAPS,
  SHOW_GRAPH_SHORTCUT,
  showReferenceGraph,
} from "../../../src/app/runtime/sidebar-commands";
import { useSidebarStore } from "../../../src/app/stores/sidebar-store";
import { DEFAULT_SHORTCUT_TEMPLATES } from "../../../src/app/settings/shortcuts/defaults";
import { normalizeShortcutKey } from "../../../src/app/settings/shortcuts/keys";

beforeEach(() => {
  useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: true });
});

describe("view.showGraph 命令装配", () => {
  it("注册进桌面 runtime，并登记在 S1 台账里", () => {
    const commandIds = runtime.commands.list().map((command) => command.id);

    expect(commandIds).toContain("view.showGraph");
    expect(S1_REGISTERED_COMMAND_IDS).toContain("view.showGraph");
  });

  it("不进入共享宿主命令清单（Web / uTools 不应出现关系模式）", () => {
    expect(HOST_COMMANDS.map((command) => command.id)).not.toContain("view.showGraph");
  });

  it("默认键位是 Mod-Alt-G，且该 chord 只被这一条键位占用", () => {
    expect(DESKTOP_SIDEBAR_KEYMAPS).toEqual([
      { id: "view.showGraph", key: SHOW_GRAPH_SHORTCUT, commandId: "view.showGraph" },
    ]);

    const registered = runtime.keymaps
      .list()
      .filter((keymap) => keymap.key === SHOW_GRAPH_SHORTCUT)
      .map((keymap) => keymap.id);
    expect(registered).toEqual(["view.showGraph"]);

    // 设置页的默认可改键位表同样不能占用这个 chord，否则用户一改键就会覆盖关系模式。
    const conflictingDefault = DEFAULT_SHORTCUT_TEMPLATES.filter(
      (template) => normalizeShortcutKey(template.defaultKey) === SHOW_GRAPH_SHORTCUT,
    ).map((template) => template.id);
    expect(conflictingDefault).toEqual([]);
  });

  it("派发命令切到关系模式，并展开收起的侧栏（幂等）", async () => {
    useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: false });

    await runtime.commands.dispatch("view.showGraph", { document: runtime.document });
    expect(useSidebarStore.getState().sidebarMode).toBe("graph");
    expect(useSidebarStore.getState().isSidebarVisible).toBe(true);

    // 已在关系模式时再执行不改变状态：命令语义是「显示」而不是「开关」。
    const modeBefore = useSidebarStore.getState().sidebarMode;
    showReferenceGraph();
    expect(useSidebarStore.getState().sidebarMode).toBe(modeBefore);
  });
});
