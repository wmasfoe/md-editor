/**
 * @fileoverview uTools 只读快捷键速查清单。
 *
 * 与 Desktop / Web 共用四类唯一归类（文档与视图 / 文本格式 / 段落与插入 / AI 与听写），
 * 由共享 ShortcutSettingsPanel 负责分组隐藏、默认展开与搜索。
 */
import { createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";
import type { ShortcutItemData } from "@md-editor/app-ui/settings";

const graphicalKey = resolveKeymaps(createBuiltInKeymaps()).get("editor.editGraphicalCodeBlock")!;

export const UTOOLS_SHORTCUTS: readonly ShortcutItemData[] = [
  // 文档与视图
  { id: "file.save", label: "立即保存", key: "⌘ / Ctrl + S", group: "documents" },
  { id: "file.new", label: "新建文档", key: "⌘ / Ctrl + N", group: "documents" },
  { id: "file.open", label: "打开 Markdown 文件", key: "⌘ / Ctrl + O", group: "documents" },
  { id: "file.openFolder", label: "打开文件夹", key: "⌘ / Ctrl + Alt + O", group: "documents" },
  {
    id: "view.toggleSidebar",
    label: "展开或收起文件树",
    key: "⌘ / Ctrl + Shift + B",
    group: "documents",
  },
  {
    id: "view.toggleMode",
    label: "切换所见即所得与源码模式",
    key: "⌘ / Ctrl + /",
    group: "documents",
  },
  { id: "settings.open", label: "打开设置", key: "⌘ / Ctrl + ,", group: "documents" },
  {
    id: "window.pasteBack",
    label: "贴回原应用",
    key: "⌘ / Ctrl + Enter",
    group: "documents",
  },
  {
    id: "editor.editGraphicalCodeBlock",
    commandId: "editor.editGraphicalCodeBlock",
    label: "图形化编辑代码块",
    key: graphicalKey.replace("Mod", "⌘ / Ctrl").split("-").join(" + "),
    group: "documents",
  },
  { id: "editor.find", label: "文档内查找", key: "⌘ / Ctrl + F", group: "documents" },
  { id: "editor.replace", label: "文档内替换", key: "⌘ / Ctrl + H", group: "documents" },
  {
    id: "editor.undo",
    label: "撤销，配合 Shift 重做",
    key: "⌘ / Ctrl + Z",
    group: "documents",
  },
  // 文本格式
  { id: "format.bold", label: "加粗", key: "⌘ / Ctrl + B", group: "format" },
  { id: "format.italic", label: "斜体", key: "⌘ / Ctrl + I", group: "format" },
  {
    id: "format.link",
    label: "插入或包裹链接",
    key: "⌘ / Ctrl + K",
    group: "format",
  },
  { id: "format.inlineCode", label: "行内代码", key: "⌘ / Ctrl + E", group: "format" },
  {
    id: "format.strikethrough",
    label: "删除线",
    key: "⌘ / Ctrl + Shift + S",
    group: "format",
  },
  {
    id: "format.highlight",
    label: "文本高亮",
    key: "⌘ / Ctrl + Shift + H",
    group: "format",
  },
  {
    id: "format.strikethroughAlt",
    label: "删除线（备用）",
    key: "⌘ / Ctrl + Shift + X",
    group: "format",
  },
  // 段落与插入
  {
    id: "format.codeBlock",
    label: "插入代码块",
    key: "⌘ / Ctrl + Shift + C",
    group: "blocks",
  },
  {
    id: "format.blockquote",
    label: "切换引用块",
    key: "⌘ / Ctrl + Shift + Q",
    group: "blocks",
  },
  {
    id: "format.bulletList",
    label: "无序列表",
    key: "⌘ / Ctrl + Shift + U",
    group: "blocks",
  },
  {
    id: "format.orderedList",
    label: "有序列表",
    key: "⌘ / Ctrl + Shift + O",
    group: "blocks",
  },
  {
    id: "format.taskList",
    label: "待办任务列表",
    key: "⌘ / Ctrl + Shift + T",
    group: "blocks",
  },
  {
    id: "format.heading",
    label: "一级至六级标题",
    key: "⌘ / Ctrl + ⌥ + 1 ~ 6",
    group: "blocks",
  },
  {
    id: "format.paragraph",
    label: "正文段落",
    key: "⌘ / Ctrl + ⌥ + 0",
    group: "blocks",
  },
  {
    id: "format.codeBlockAlt",
    label: "插入代码块（备用）",
    key: "⌘ / Ctrl + Shift + K",
    group: "blocks",
  },
  // AI 与听写
  {
    id: "ai.continueWriting",
    label: "AI 行内续写 (Ghost Text)",
    key: "⌘ / Ctrl + J 或 ⌘ / Ctrl + Shift + A",
    group: "ai",
  },
  {
    id: "ai.fixGrammar",
    label: "AI 局部语法错别字审校",
    key: "⌘ / Ctrl + Shift + G",
    group: "ai",
  },
];
