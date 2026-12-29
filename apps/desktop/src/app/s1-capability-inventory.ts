import { LOCK_DOCUMENT, UNLOCK_DOCUMENT } from "./runtime/document-lock-commands";

export type S1CapabilityDisposition =
  | "retained"
  | "removed-disabled"
  | "typed-unsupported"
  /** S1 基线之后新增的能力（D-3 块操作 / D-2 视图模式等）—— “retained” 暗示基线已存在，对新能力是失实来源（code-review LOW） */
  | "new-capability";

export type S1CapabilityBaseline = "implemented" | "legacy-engine" | "silent-noop-blocker";

export interface S1CapabilityInventoryEntry {
  readonly id: string;
  readonly kind: "command" | "surface" | "setting";
  readonly baseline: S1CapabilityBaseline;
  readonly s1Disposition: S1CapabilityDisposition;
  readonly note: string;
}

const implementedCommands = [
  "file.new",
  "file.open",
  "file.openRecent",
  "file.openFolder",
  "file.save",
  "file.saveAs",
  "settings.open",
  "app.about",
  "table.insert",
  "view.toggleSidebarPrimary",
] as const;

const legacyModeCommands = ["view.toggleSource", "view.showWysiwyg"] as const;

/**
 * 曾在 S1 基线期被登记为 `typed-unsupported` 的延迟命令。
 *
 * 这三个命令**已全部完整接线**（命令注册、快捷键、命令面板与标题栏按钮均可用）：
 * - `mdx.openComponentMenu` → `useDesktopEditorController` 的 `openMdxComponentMenu` → 插入菜单
 * - `ai.continueWriting` → `aiScheduler.schedule` + `showSuggestion`
 * - `ai.fixGrammar` → `desktopAiService.fixGrammar`
 *
 * 它们仍保留在本数组里是为了让 S1 审计账本可追溯“曾经延迟过什么”；
 * 但 `s1Disposition` 必须如实反映当前实现，否则账本会误导后续判断。
 * 该不变量由 `s1-capability-inventory.test.ts` 的语义断言锁定。
 */
const previouslyDeferredCommands = [
  "mdx.openComponentMenu",
  "ai.continueWriting",
  "ai.fixGrammar",
] as const;
/** 由 core `createMarkdownFormattingFeature` 注册并转发到编辑器端口的格式化命令。 */
const formattingCommands = [
  "format.bold",
  "format.italic",
  "format.strikethrough",
  "format.inlineCode",
  "format.highlight",
  "format.codeBlock",
  "format.blockquote",
  "format.bulletList",
  "format.orderedList",
  "format.taskList",
  "format.heading1",
  "format.heading2",
  "format.heading3",
  "format.heading4",
  "format.heading5",
  "format.heading6",
  "format.paragraph",
] as const;

/** 由 core `createEditorSearchFeature` 注册并转发到编辑器查找端口的搜索命令。 */
const searchCommands = ["editor.find", "editor.replace"] as const;
const workspaceSearchCommands = ["workspace.search", "workspace.returnFromSearch"] as const;

/** 历史基线中只有日志、现已被移除的旧命令 id（仍保留审计记录）。 */
const silentNoopCommands = ["format.code", "format.link"] as const;

/** D-3 块操作命令（CM6 新能力，非 S1 迁移遗留项） */
const d3BlockCommands = [
  "block.moveUp",
  "block.moveDown",
  "block.duplicate",
  "block.delete",
] as const;

/** D-2 视图模式命令（专注/打字机：renderer StateField 开关 + macOS View 菜单勾选项） */
const d2ViewModeCommands = ["view.toggleFocusMode", "view.toggleTypewriterMode"] as const;

/** 文档历史版本与快照回滚命令 */
const historyCommands = ["file.history"] as const;

/** Mermaid creation opens a default-layout draft and writes only on Apply. */
const diagramCreationCommands = ["insert.mermaid.flowchart", "insert.mermaid.sequence"] as const;

/** 中文排版规范化命令（选区内的 Han/Latin 间距与标点宽度，受保护范围由编辑器语法判定） */
const typographyCommands = ["edit.cjkTypography"] as const;

/** 专业输出与质量检查命令（HTML/PDF 导出、剪贴板富文本与链接检查） */
const exportAndQualityCommands = [
  "file.exportHtml",
  "file.exportPdf",
  "edit.copyAsHtml",
  "file.checkLinks",
  "lint.run",
  "lint.fixAll",
  "lint.clear",
] as const;

/** 桌面端图谱命令（`:src/app/runtime/graph-commands.ts`，不在共享 HOST_COMMANDS 内） */
const desktopGraphCommands = ["view.showGraph"] as const;
const desktopEditLockCommands = [LOCK_DOCUMENT, UNLOCK_DOCUMENT] as const;

export const S1_REGISTERED_COMMAND_IDS = [
  ...implementedCommands,
  ...historyCommands,
  ...exportAndQualityCommands,
  ...legacyModeCommands,
  ...previouslyDeferredCommands,
  ...formattingCommands,
  ...searchCommands,
  ...workspaceSearchCommands,
  ...d3BlockCommands,
  ...d2ViewModeCommands,
  ...diagramCreationCommands,
  ...typographyCommands,
  ...desktopGraphCommands,
  ...desktopEditLockCommands,
] as const;

export const S1_REMOVED_COMMAND_IDS = silentNoopCommands;

export const S1_CAPABILITY_INVENTORY: readonly S1CapabilityInventoryEntry[] = Object.freeze([
  ...desktopEditLockCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Change the current draft's edit lock for this desktop window session.",
  })),
  ...diagramCreationCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Create a default-layout Mermaid diagram in an editor-owned draft with one undoable Apply.",
  })),
  ...typographyCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Normalize Han–Latin spacing and common full-/half-width punctuation inside the selection, previewing the diff first and applying one undoable transaction.",
  })),
  ...desktopGraphCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Desktop-only command: show the document relations graph in the main editing area.",
  })),
  ...implementedCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "retained" as const,
    note: "Desktop shell/file command remains available through the core command registry.",
  })),
  ...legacyModeCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "legacy-engine" as const,
    s1Disposition: "retained" as const,
    note: "Replace the current dual-editor switch with one CM6 view reconfiguration.",
  })),
  ...previouslyDeferredCommands.map((id) => ({
    id,
    kind: "command" as const,
    // 基线期这三项是旧引擎的延迟项；如今已由 CM6 宿主完整接线。
    baseline: "legacy-engine" as const,
    s1Disposition: "retained" as const,
    note: "Previously deferred during the S1 baseline; now fully wired in the CM6 host (command registry, keymap, command palette and title-bar entry).",
  })),
  ...formattingCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Core Markdown formatting feature command; forwards to editor executeFormatting port via command registry.",
  })),
  ...workspaceSearchCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Open the desktop workspace search panel.",
  })),
  ...searchCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "implemented" as const,
    s1Disposition: "new-capability" as const,
    note: "Core editor search feature command; forwards to editor openFind/openReplace port via command registry.",
  })),
  ...silentNoopCommands.map((id) => ({
    id,
    kind: "command" as const,
    baseline: "silent-noop-blocker" as const,
    s1Disposition: "removed-disabled" as const,
    note: "Historical baseline logging-only command id; removed from the active runtime registry.",
  })),
  {
    id: "block.moveUp",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-3 block operation: move block up, reusing renderer block-move.ts.",
  },
  {
    id: "block.moveDown",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-3 block operation: move block down, reusing renderer block-move.ts.",
  },
  {
    id: "block.duplicate",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-3 block operation: duplicate block with blank-line normalization.",
  },
  {
    id: "block.delete",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-3 block operation: delete block through protected transactions.",
  },
  {
    id: "view.toggleFocusMode",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-2 focus mode: renderer focusModeField toggle mirrored to macOS View menu check state.",
  },
  {
    id: "view.toggleTypewriterMode",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "New-in-D-2 typewriter mode: renderer typewriterModeField toggle mirrored to macOS View menu check state.",
  },
  {
    id: "file.history",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Document snapshot history drawer and version restoration.",
  },
  {
    id: "file.exportHtml",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Dual-mode HTML export (standalone and linked assets).",
  },
  {
    id: "file.exportPdf",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Print to PDF export with pagination and break-inside protection.",
  },
  {
    id: "edit.copyAsHtml",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Copy semantic rich-text HTML into system clipboard.",
  },
  {
    id: "file.checkLinks",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Local relative link validation and markdownlint formatting inspection.",
  },
  {
    id: "lint.run",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Run on-demand MarkdownLint inspection, display diagnostics, and open dock panel.",
  },
  {
    id: "lint.fixAll",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Batch fix all auto-fixable MarkdownLint issues with single-step atomic undo.",
  },
  {
    id: "lint.clear",
    kind: "command",
    baseline: "implemented",
    s1Disposition: "new-capability",
    note: "Clear on-demand MarkdownLint diagnostics and close dock panel.",
  },
  {
    id: "editor.markdown-input-history",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Move Markdown input and undo/redo to the raw CM6 renderer.",
  },
  {
    id: "editor.mode-state-preservation",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "History, selection, focus, and scroll preservation are S1 release gates.",
  },
  {
    id: "editor.asset-preview",
    kind: "surface",
    baseline: "implemented",
    s1Disposition: "retained",
    note: "Keep the editor mounted behind a sibling preview overlay.",
  },
  {
    id: "editor.image-paste-drop",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Migrated: paste/drop handled by `lib/paste-image.ts` and `app/events/drop-image-listener.ts` through the local ImageStorageProvider.",
  },
  {
    id: "editor.link-open",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Migrated: link dispatch is unified in `openWysiwygLink` (external URLs plus in-document anchor resolution).",
  },
  {
    id: "editor.search-outline",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Migrated: search via `@codemirror/search` + `searchKeymap`; outline via `OutlinePanel` + `useOutlineController` with scroll sync.",
  },
  {
    id: "editor.full-theme-parity",
    kind: "surface",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Migrated: system/light/dark modes plus per-mode custom CSS and built-in theme options.",
  },
  {
    id: "editor.line-numbers",
    kind: "setting",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Port to a CM6 configuration compartment without replacing the view/state.",
  },
  {
    id: "editor.font-size",
    kind: "setting",
    baseline: "legacy-engine",
    s1Disposition: "retained",
    note: "Retain through editor-host CSS variables.",
  },
]);

export function getS1CapabilityInventory(): readonly S1CapabilityInventoryEntry[] {
  return Object.freeze(S1_CAPABILITY_INVENTORY.map((entry) => Object.freeze({ ...entry })));
}
