/**
 * @file graph-commands.test.ts
 * @description 桌面端关系图谱命令的装配契约。
 *
 * 命令只属于桌面端：它必须在桌面 runtime 注册（命令面板可搜、快捷键可派发），
 * 且**不得**进入 `@md-editor/app-ui` 的共享 `HOST_COMMANDS`（Web / uTools 没有引用索引）。
 * `Mod-Alt-G` 还必须与既有默认键位表互不冲突。
 *
 * 命令切换主编辑区的图谱（`reference-graph-store.isOpen`），不再借用侧栏模式：
 * 图谱占用正文画布，侧栏只剩文件与大纲。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { HOST_COMMANDS } from "@md-editor/app-ui";
import { S1_REGISTERED_COMMAND_IDS } from "../../../src/app/s1-capability-inventory";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import {
  DESKTOP_GRAPH_KEYMAPS,
  SHOW_GRAPH_SHORTCUT,
  showReferenceGraph,
  toggleReferenceGraph,
} from "../../../src/app/runtime/graph-commands";
import { useReferenceGraphStore } from "../../../src/app/stores/reference-graph-store";
import { useSidebarStore } from "../../../src/app/stores/sidebar-store";
import { DEFAULT_SHORTCUT_TEMPLATES } from "../../../src/app/settings/shortcuts/defaults";
import { normalizeShortcutKey } from "../../../src/app/settings/shortcuts/keys";

beforeEach(() => {
  useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: true });
  useReferenceGraphStore.setState({
    isOpen: false,
    mode: "overview",
    centerPath: null,
    expandedPaths: [],
  });
});

describe("view.showGraph 命令装配", () => {
  it("注册进桌面 runtime，并登记在 S1 台账里", () => {
    const commandIds = runtime.commands.list().map((command) => command.id);

    expect(commandIds).toContain("view.showGraph");
    expect(S1_REGISTERED_COMMAND_IDS).toContain("view.showGraph");
  });

  it("不进入共享宿主命令清单（Web / uTools 不应出现关系图谱）", () => {
    expect(HOST_COMMANDS.map((command) => command.id)).not.toContain("view.showGraph");
  });

  it("默认键位是 Mod-Alt-G，且该 chord 只被这一条键位占用", () => {
    expect(DESKTOP_GRAPH_KEYMAPS).toEqual([
      { id: "view.showGraph", key: SHOW_GRAPH_SHORTCUT, commandId: "view.showGraph" },
    ]);

    const registered = runtime.keymaps
      .list()
      .filter((keymap) => keymap.key === SHOW_GRAPH_SHORTCUT)
      .map((keymap) => keymap.id);
    expect(registered).toEqual(["view.showGraph"]);

    // 设置页的默认可改键位表同样不能占用这个 chord，否则用户一改键就会覆盖图谱。
    const conflictingDefault = DEFAULT_SHORTCUT_TEMPLATES.filter(
      (template) => normalizeShortcutKey(template.defaultKey) === SHOW_GRAPH_SHORTCUT,
    ).map((template) => template.id);
    expect(conflictingDefault).toEqual([]);
  });

  it("派发命令在主编辑区打开图谱，再派发一次回到正文", async () => {
    await runtime.commands.dispatch("view.showGraph", { document: runtime.document });
    expect(useReferenceGraphStore.getState().isOpen).toBe(true);
    // 图谱不再借道侧栏：命令不得改动侧栏模式或可见性。
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(useSidebarStore.getState().isSidebarVisible).toBe(true);

    await runtime.commands.dispatch("view.showGraph", { document: runtime.document });
    expect(useReferenceGraphStore.getState().isOpen).toBe(false);
  });

  it("重复显示是幂等的，关闭后保留视图状态", () => {
    useReferenceGraphStore.setState({
      mode: "local",
      centerPath: "/ws/a.md",
      expandedPaths: ["/ws/b.md"],
    });

    showReferenceGraph();
    showReferenceGraph();
    expect(useReferenceGraphStore.getState().isOpen).toBe(true);

    toggleReferenceGraph();
    const state = useReferenceGraphStore.getState();
    expect(state.isOpen).toBe(false);
    expect(state.mode).toBe("local");
    expect(state.centerPath).toBe("/ws/a.md");
    expect(state.expandedPaths).toEqual(["/ws/b.md"]);
  });
});
