import type { FeatureDescriptor, KeymapDescriptor } from "@md-editor/core";
import { useSidebarStore } from "../stores/sidebar-store";

/**
 * @file sidebar-commands.ts
 * @description 桌面端侧栏命令（目前只有「显示文档关系」）。
 *
 * 为什么**不**放进 `@md-editor/app-ui` 的 `HOST_COMMANDS`：关系模式依赖桌面端自己的
 * 引用索引与侧栏状态（`app/stores/sidebar-store`），Web / uTools 宿主没有这套状态，
 * 把它们拉进共享清单只会让共享包继承 Inkpoint 的功能表。
 *
 * 处理器直接改侧栏 store，而不是经 `dispatch` 的 `actions` 槽位：
 * 命令的效果就是「切到关系模式并确保侧栏可见」，没有文档/设置依赖，
 * 不存在「旧闭包」问题（对比 `host-commands.ts` 里需要读当前文档的那批）。
 */

/**
 * `view.showGraph` 的默认快捷键。
 *
 * 不能与任何既有 chord 撞车：`Mod-Alt-*` 家族里已占用 `Mod-Alt-O`（打开文件夹）、
 * `Mod-Alt-S`（另存为）、`Mod-Alt-D` / `Mod-Alt-Backspace` / `Mod-Alt-ArrowUp|Down`（块操作）。
 * `Mod-Alt-G` 未被占用，且 G 与「关系/Graph」同类记忆；冲突由 keymap registry 与
 * `tests/app/runtime/sidebar-commands.test.ts` 双向守住。
 */
export const SHOW_GRAPH_SHORTCUT = "Mod-Alt-G";

/** 侧栏命令的默认键位表（与命令一起注册，键位记录顺序 = 分发时的「先匹配先赢」）。 */
export const DESKTOP_SIDEBAR_KEYMAPS: readonly KeymapDescriptor[] = [
  { id: "view.showGraph", key: SHOW_GRAPH_SHORTCUT, commandId: "view.showGraph" },
];

/**
 * 切到关系模式，并确保侧栏处于展开状态。
 *
 * 幂等：已经处于关系模式时再执行不改变任何状态（命令语义是「显示」而非「开关」）。
 */
export function showReferenceGraph(): void {
  const { isSidebarVisible, sidebarMode, setIsSidebarVisible, setSidebarMode } =
    useSidebarStore.getState();
  if (!isSidebarVisible) {
    setIsSidebarVisible(true);
  }
  if (sidebarMode !== "graph") {
    setSidebarMode("graph");
  }
}

/** 创建桌面端侧栏特性：注册 `view.showGraph` 命令与它的默认键位。 */
export function createDesktopSidebarFeature(): FeatureDescriptor {
  return {
    id: "desktop.sidebar",
    title: "Desktop sidebar commands",
    setup(context) {
      context.commands.register({
        id: "view.showGraph",
        title: "Show Document Relations",
        placement: ["command-palette"],
        // 与宿主命令同一分组字面量，命令面板据此归到「视图」。
        group: "视图",
        keywords: ["关系", "引用", "被引用", "局部图", "relations", "references", "sidebar"],
        run() {
          showReferenceGraph();
        },
      });
      for (const keymap of DESKTOP_SIDEBAR_KEYMAPS) {
        context.keymaps.register(keymap);
      }
    },
  };
}
