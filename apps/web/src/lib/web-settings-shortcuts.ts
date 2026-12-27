/**
 * @fileoverview Web 设置弹窗的只读快捷键清单（与 Desktop / uTools 共用分组模型）。
 */
import type { KeymapDescriptor } from "@md-editor/core";
import { formatKeymapParts } from "@md-editor/app-ui";
import type { ShortcutItemData } from "@md-editor/app-ui/settings";

export type WebShortcutTranslate = (key: string, options?: { defaultValue?: string }) => string;

/**
 * 生成 Web 端只读快捷键列表。
 *
 * chord 一律来自「域内表 + 宿主表」合并后的完整表；显式分组保证 4 类唯一归类，
 * 文档与视图 + AI 与听写共 8 条（≤12，共享面板默认全部展开）。
 */
export function buildWebShortcutItems(
  t: WebShortcutTranslate,
  getMergedKeymaps: () => readonly KeymapDescriptor[],
): readonly ShortcutItemData[] {
  const builtIn = getMergedKeymaps();
  const chordOf = (id: string): string => {
    const chord = builtIn.find((keymap) => keymap.id === id)?.key;
    return chord ? formatKeymapParts(chord).join("+") : "";
  };
  return [
    {
      id: "editor.editGraphicalCodeBlock",
      label: t("commands.titles.editor.editGraphicalCodeBlock"),
      key: chordOf("editor.editGraphicalCodeBlock"),
      group: "documents",
    },
    {
      id: "view.toggleMode",
      label: t("web.shortcuts.toggleMode"),
      key: chordOf("view.toggleSource"),
      group: "documents",
    },
    {
      id: "view.toggleSidebar",
      label: t("web.shortcuts.toggleOutline"),
      key: chordOf("view.toggleSidebarPrimary"),
      group: "documents",
    },
    {
      id: "ai.continueWriting",
      label: t("web.shortcuts.aiTrigger"),
      key: chordOf("ai.continueWriting"),
      group: "ai",
    },
    { id: "ai.accept", label: t("web.shortcuts.aiAccept"), key: "Tab", group: "ai" },
    {
      id: "view.closeOverlay",
      label: t("web.shortcuts.closeOverlay"),
      key: "Escape",
      group: "documents",
    },
    {
      id: "file.save",
      label: t("web.shortcuts.saveDocument"),
      key: chordOf("file.save"),
      group: "documents",
    },
    {
      id: "settings.open",
      label: t("web.shortcuts.openSettings"),
      key: chordOf("settings.open"),
      group: "documents",
    },
  ];
}
