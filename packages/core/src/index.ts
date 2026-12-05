import type { MdxComponentRegistry } from "@md-editor/shared/mdx";
import type { Disposable } from "@md-editor/shared";

import type { DocumentSnapshot, DocumentState } from "./document-state.ts";
import type { KeymapDescriptor } from "./keymap.ts";
import { MARKDOWN_FORMATTING_KEYMAPS } from "./keymap.ts";

export * from "./content.ts";
export * from "./document-state.ts";
export * from "./document-save.ts";
export * from "./external-sync.ts";
export * from "./document-identity.ts";
export * from "./keymap.ts";
export * from "./markdown.ts";
export * from "./raw-fragments.ts";
export * from "./session/index.ts";
export { validateKeymapKey } from "./keymap-validation.ts";

export interface CommandContext {
  readonly document: DocumentState;
  readonly actions?: EditorActionHandlers;
}

export type CommandHandler = (context: CommandContext) => void | Promise<void>;

/**
 * G007 P3-9:命令的 UI 放置声明(从 registry 统一拉取的入口点)。
 * 命令面板是首个消费者;斜杠菜单/工具栏后续基于同一数据源扩展。
 */
export type CommandPlacement = "toolbar" | "command-palette" | "editor-menu";

export interface CommandDescriptor {
  readonly id: string;
  readonly title: string;
  readonly run: CommandHandler;
  /** UI 放置声明;缺省/空 = 不进入任何统一 UI */
  readonly placement?: readonly CommandPlacement[];
  /** 命令面板搜索关键词(大小写不敏感) */
  readonly keywords?: readonly string[];
  /** 命令面板分组 */
  readonly group?: string;
  /** 可用性条件;缺省 = 始终可用;抛异常按不可用处理 */
  readonly when?: (context: CommandContext) => boolean;
}

export interface CommandRegistry {
  register(command: CommandDescriptor): Disposable;
  unregister(id: string): boolean;
  dispatch(id: string, context: CommandContext): Promise<boolean>;
  list(): readonly CommandDescriptor[];
  /** G007:按 UI 放置声明查询(不过滤 when) */
  listByPlacement(placement: CommandPlacement): readonly CommandDescriptor[];
  /** G007:按 when 过滤 + 分组排序;placement 缺省 = 全部可用命令 */
  listAvailable(
    context: CommandContext,
    placement?: CommandPlacement,
  ): readonly CommandDescriptor[];
}

export interface KeymapRegistry {
  register(keymap: KeymapDescriptor): Disposable;
  unregister(id: string): boolean;
  list(): readonly KeymapDescriptor[];
  /**
   * 查询已占用某个键位的快捷键（`when` 相同才算冲突），供 UI 在保存前提示，
   * 避免靠 `register` 抛错才发现冲突。
   */
  findConflict(key: string, when?: string): KeymapDescriptor | undefined;
  /**
   * 注册内容的版本号，每次注册或注销成功后递增。调用方可以据此缓存由 `list()` 派生的
   * 数据（如按键匹配表），版本不变时直接复用，不必在每次按键时重建。
   */
  readonly version: number;
}

export interface FeatureContext {
  readonly commands: CommandRegistry;
  readonly keymaps: KeymapRegistry;
}

export interface FeatureDescriptor {
  readonly id: string;
  readonly title: string;
  readonly setup: (context: FeatureContext) => void;
}

export interface FeatureRegistry {
  register(feature: FeatureDescriptor): void;
  activateAll(context: FeatureContext): void;
  list(): readonly FeatureDescriptor[];
}

export type BuiltInCommandId =
  | "file.new"
  | "file.open"
  | "file.openRecent"
  | "file.openFolder"
  | "file.save"
  | "file.saveAs"
  | "file.history"
  | "file.exportHtml"
  | "file.exportPdf"
  | "edit.copyAsHtml"
  | "file.checkLinks"
  | "settings.open"
  | "app.about"
  | "mdx.openComponentMenu"
  | "table.insert"
  | "edit.cjkTypography"
  | "view.toggleSource"
  | "view.showWysiwyg"
  | "view.toggleSidebarPrimary"
  | "view.toggleFocusMode"
  | "view.toggleTypewriterMode"
  | "ai.continueWriting"
  | "ai.fixGrammar"
  | "block.moveUp"
  | "block.moveDown"
  | "block.duplicate"
  | "block.delete"
  | "lint.run"
  | "lint.fixAll"
  | "lint.clear"
  | "editor.find"
  | "editor.replace"
  | "format.bold"
  | "format.italic"
  | "format.strikethrough"
  | "format.inlineCode"
  | "format.highlight"
  | "format.codeBlock"
  | "insert.mermaid.flowchart"
  | "insert.mermaid.sequence"
  | "format.blockquote"
  | "format.bulletList"
  | "format.orderedList"
  | "format.taskList"
  | "format.heading1"
  | "format.heading2"
  | "format.heading3"
  | "format.heading4"
  | "format.heading5"
  | "format.heading6"
  | "format.paragraph";

export interface EditorActionHandlers {
  readonly newDocument?: () => void | Promise<void>;
  readonly openDocument?: () => void | Promise<void>;
  readonly openRecentDocument?: () => void | Promise<void>;
  readonly openFolder?: () => void | Promise<void>;
  readonly saveDocument?: () => void | Promise<void>;
  readonly saveDocumentAs?: () => void | Promise<void>;
  readonly openDocumentHistory?: () => void | Promise<void>;
  readonly exportHtml?: () => void | Promise<void>;
  readonly exportPdf?: () => void | Promise<void>;
  readonly copyAsHtml?: () => void | Promise<void>;
  readonly checkLinks?: () => void | Promise<void>;
  readonly openSettings?: () => void | Promise<void>;
  /** 打开关于窗口/弹窗；未实现的宿主会被命令注册表降级为 no-op */
  readonly openAbout?: () => void | Promise<void>;
  readonly openMdxComponentMenu?: () => void | Promise<void>;
  readonly openInsertTableDialog?: () => void | Promise<void>;
  /**
   * 打开「中文排版规范化」预览：宿主向编辑器索取计划（含受保护源码范围），
   * 先展示 diff，确认后才单事务落地。
   */
  readonly openCjkTypography?: () => void | Promise<void>;
  readonly toggleSourceMode?: () => void | Promise<void>;
  readonly showWysiwygMode?: () => void | Promise<void>;
  /** D-2 专注模式开关（同步切换，菜单勾选态在 host action 里镜像） */
  readonly toggleFocusMode?: () => void | Promise<void>;
  /** D-2 打字机模式开关 */
  readonly toggleTypewriterMode?: () => void | Promise<void>;
  /** D-3 块操作：上移块（复用 `moveBlock`） */
  readonly moveBlockUp?: () => void | Promise<void>;
  /** D-3 块操作：下移块（复用 `moveBlock`） */
  readonly moveBlockDown?: () => void | Promise<void>;
  /** D-3 块操作：复制块（块 range 复制 + 空行归一） */
  readonly duplicateBlock?: () => void | Promise<void>;
  /** D-3 块操作：删除块（走受保护事务，undo 可恢复） */
  readonly deleteBlock?: () => void | Promise<void>;
  readonly toggleSidebarPrimary?: () => void | Promise<void>;
  readonly continueAiWriting?: () => void | Promise<void>;
  readonly fixAiGrammar?: () => void | Promise<void>;
  readonly runMarkdownLint?: () => void | Promise<void>;
  readonly fixAllMarkdownLint?: () => void | Promise<void>;
  readonly clearMarkdownLint?: () => void | Promise<void>;
  readonly executeFormatting?: (commandId: string) => void | Promise<void>;
  readonly openFind?: () => void | Promise<void>;
  readonly openReplace?: () => void | Promise<void>;
}

export interface EditorRuntime {
  readonly document: DocumentState;
  readonly commands: CommandRegistry;
  readonly keymaps: KeymapRegistry;
  readonly features: FeatureRegistry;
  readonly mdxComponents: MdxComponentRegistry;
  getSnapshot(): DocumentSnapshot;
}

export interface EditorRuntimeInput {
  readonly document: DocumentState;
  readonly mdxComponents: MdxComponentRegistry;
  readonly commands?: CommandRegistry;
  readonly keymaps?: KeymapRegistry;
  readonly features?: FeatureRegistry;
}

export function createCommandRegistry(): CommandRegistry {
  const commands = new Map<string, CommandDescriptor>();

  return {
    register(command) {
      if (commands.has(command.id)) {
        throw new Error(`Command already registered: ${command.id}`);
      }
      const registration = { ...command };
      commands.set(command.id, registration);
      // A stale cleanup handle must not remove a later registration with the same ID.
      return {
        dispose() {
          if (commands.get(command.id) === registration) commands.delete(command.id);
        },
      };
    },
    unregister(id) {
      return commands.delete(id);
    },
    async dispatch(id, context) {
      const command = commands.get(id);
      if (!command) {
        // 这是"命令 id 不存在"的唯一可观察信号（生产调用点丢弃 boolean 返回值），
        // 在错误契约统一之前必须保留。
        console.warn("[Command Dispatch] Command not found:", id);
        return false;
      }
      // 成功路径不产生任何控制台输出：发布给宿主的库不应污染宿主控制台。
      await command.run(context);
      return true;
    },
    list() {
      return [...commands.values()];
    },
    listByPlacement(placement) {
      return [...commands.values()].filter(
        (command) => command.placement?.includes(placement) ?? false,
      );
    },
    listAvailable(context, placement) {
      const available = [...commands.values()].filter((command) => {
        // 统一 UI 只服务声明了 placement 的命令;显式 placement 时精确匹配
        if (placement !== undefined) {
          if (!(command.placement?.includes(placement) ?? false)) {
            return false;
          }
        } else if ((command.placement?.length ?? 0) === 0) {
          return false;
        }
        if (command.when === undefined) {
          return true;
        }
        try {
          return command.when(context);
        } catch {
          // when 抛异常 = 状态异常,按不可用处理(fail-closed)
          return false;
        }
      });
      return Object.freeze(
        [...available].toSorted(
          (left, right) =>
            (left.group ?? "").localeCompare(right.group ?? "") ||
            left.title.localeCompare(right.title),
        ),
      );
    },
  };
}

export function createKeymapRegistry(): KeymapRegistry {
  const keymaps = new Map<string, KeymapDescriptor>();
  const bindings = new Set<string>();
  let version = 0;

  return {
    get version() {
      return version;
    },
    register(keymap) {
      const bindingKey = `${keymap.key}::${keymap.when ?? ""}`;
      if (keymaps.has(keymap.id)) {
        throw new Error(`Keymap already registered: ${keymap.id}`);
      }
      // 提前拒绝重复快捷键，避免内置功能之间悄悄抢占日常写作快捷键。
      if (bindings.has(bindingKey)) {
        throw new Error(`Ambiguous key binding: ${keymap.key}`);
      }
      const registration = { ...keymap };
      keymaps.set(keymap.id, registration);
      bindings.add(bindingKey);
      version++;
      return {
        dispose() {
          if (keymaps.get(keymap.id) === registration) {
            keymaps.delete(keymap.id);
            bindings.delete(bindingKey);
            version++;
          }
        },
      };
    },
    unregister(id) {
      const keymap = keymaps.get(id);
      if (!keymap) return false;
      keymaps.delete(id);
      bindings.delete(`${keymap.key}::${keymap.when ?? ""}`);
      version++;
      return true;
    },
    list() {
      return [...keymaps.values()];
    },
    findConflict(key, when) {
      const bindingKey = `${key}::${when ?? ""}`;
      return [...keymaps.values()].find(
        (keymap) => `${keymap.key}::${keymap.when ?? ""}` === bindingKey,
      );
    },
  };
}

export function createFeatureRegistry(): FeatureRegistry {
  const features = new Map<string, FeatureDescriptor>();

  return {
    register(feature) {
      if (features.has(feature.id)) {
        throw new Error(`Feature already registered: ${feature.id}`);
      }
      features.set(feature.id, feature);
    },
    activateAll(context) {
      for (const feature of features.values()) {
        feature.setup(context);
      }
    },
    list() {
      return [...features.values()];
    },
  };
}

/**
 * 打开文件夹的默认快捷键。
 *
 * 不能占用 `Mod-Shift-O`：那是有序列表 `format.orderedList` 的默认键。
 * 原生菜单加速键（尤其 macOS）会先于 webview 的 keydown 生效，两者撞车时有序列表失效。
 * `Mod-Alt-O` 与「打开文件」`Mod-o` 同族，且不与现有 Mod-Alt-* 条目冲突。
 */
export const OPEN_FOLDER_SHORTCUT = "Mod-Alt-O";

/**
 * 切换源码 / 所见即所得（`view.toggleSource`）的默认键位。
 *
 * 与 `OPEN_FOLDER_SHORTCUT` 同一范式：把 chord 暴露给需要"自己实现这个命令"的接入层，
 * 避免各处再抄一遍字面量。编辑器包用它安装内置绑定（桥接层同时持有 DocumentState 与
 * 渲染器，能独立完成两阶段切换），宿主不再需要自己绑这个键。
 */
export const TOGGLE_SOURCE_SHORTCUT = "Mod-/";

export function createBuiltInEditorFeature(): FeatureDescriptor {
  return {
    id: "editor.built-in",
    title: "Built-in editor commands",
    setup(context) {
      registerActionCommand(context.commands, "file.new", "New Document", "newDocument", {
        group: "文件",
        keywords: ["新建", "new"],
      });
      registerActionCommand(context.commands, "file.open", "Open File", "openDocument", {
        group: "文件",
        keywords: ["打开", "open"],
      });
      registerActionCommand(
        context.commands,
        "file.openRecent",
        "Open Recent File",
        "openRecentDocument",
        { group: "文件", keywords: ["最近", "recent"] },
      );
      registerActionCommand(context.commands, "file.openFolder", "Open Folder", "openFolder", {
        group: "文件",
        keywords: ["文件夹", "folder"],
      });
      registerActionCommand(context.commands, "file.save", "Save", "saveDocument", {
        group: "文件",
        keywords: ["保存", "save"],
      });
      registerActionCommand(context.commands, "file.saveAs", "Save As", "saveDocumentAs", {
        group: "文件",
        keywords: ["另存为", "save as"],
      });
      registerActionCommand(
        context.commands,
        "file.history",
        "Document History",
        "openDocumentHistory",
        {
          group: "文件",
          keywords: ["历史", "版本", "快照", "history", "snapshot", "revert"],
        },
      );
      registerActionCommand(context.commands, "file.exportHtml", "Export as HTML", "exportHtml", {
        group: "文件",
        keywords: ["导出", "html", "export", "web"],
      });
      registerActionCommand(context.commands, "file.exportPdf", "Export as PDF", "exportPdf", {
        group: "文件",
        keywords: ["导出", "pdf", "打印", "print"],
      });
      registerActionCommand(context.commands, "edit.copyAsHtml", "Copy as HTML", "copyAsHtml", {
        group: "编辑",
        keywords: ["复制", "富文本", "copy", "html"],
      });
      registerActionCommand(
        context.commands,
        "file.checkLinks",
        "Check Document Links & Lint",
        "checkLinks",
        {
          group: "工具",
          keywords: ["链接", "检查", "lint", "link", "check"],
        },
      );
      registerActionCommand(context.commands, "settings.open", "Settings", "openSettings", {
        group: "设置",
        keywords: ["设置", "偏好", "settings"],
      });
      registerActionCommand(context.commands, "app.about", "About Inkpoint", "openAbout", {
        group: "设置",
        keywords: ["关于", "版本", "about", "version"],
      });
      registerActionCommand(
        context.commands,
        "mdx.openComponentMenu",
        "Insert MDX Component",
        "openMdxComponentMenu",
        { group: "插入", keywords: ["mdx", "组件", "component"] },
      );
      registerActionCommand(
        context.commands,
        "table.insert",
        "Insert Table",
        "openInsertTableDialog",
        { group: "插入", keywords: ["表格", "table", "insert"] },
      );
      // 中文排版规范化：只处理选区内的 Han/Latin 间距与常见标点宽度，语法保护归编辑器。
      // 与块操作同一范式：本批**不绑默认快捷键**，只注册命令（命令面板可搜、可自行配置）。
      registerActionCommand(
        context.commands,
        "edit.cjkTypography",
        "Normalize CJK Typography",
        "openCjkTypography",
        {
          group: "编辑",
          keywords: [
            "排版",
            "中文",
            "中英文",
            "空格",
            "间距",
            "标点",
            "cjk",
            "typography",
            "spacing",
            "punctuation",
          ],
        },
      );
      registerActionCommand(
        context.commands,
        "view.toggleSource",
        "Toggle Source Mode",
        "toggleSourceMode",
        { group: "视图", keywords: ["源码", "source", "toggle"] },
      );
      registerActionCommand(
        context.commands,
        "view.toggleFocusMode",
        "Focus Mode",
        "toggleFocusMode",
        { group: "视图", keywords: ["专注", "focus", "沉浸", "模式"] },
      );
      registerActionCommand(
        context.commands,
        "view.toggleTypewriterMode",
        "Typewriter Mode",
        "toggleTypewriterMode",
        { group: "视图", keywords: ["打字机", "typewriter", "滚动", "模式"] },
      );
      registerActionCommand(context.commands, "view.showWysiwyg", "Edit Mode", "showWysiwygMode", {
        group: "视图",
        keywords: ["编辑", "wysiwyg"],
      });
      registerActionCommand(
        context.commands,
        "view.toggleSidebarPrimary",
        "Toggle File Tree and Outline",
        "toggleSidebarPrimary",
        { group: "视图", keywords: ["侧栏", "sidebar", "outline"] },
      );
      registerActionCommand(context.commands, "lint.run", "Run Markdown Lint", "runMarkdownLint", {
        group: "编辑",
        keywords: ["lint", "markdownlint", "规范", "检查", "切换"],
      });
      registerActionCommand(
        context.commands,
        "lint.fixAll",
        "Fix All Markdown Lint Issues",
        "fixAllMarkdownLint",
        { group: "编辑", keywords: ["lint", "fix", "修复", "一键修复", "规范"] },
      );
      registerActionCommand(
        context.commands,
        "lint.clear",
        "Clear Markdown Lint Diagnostics",
        "clearMarkdownLint",
        { group: "编辑", keywords: ["lint", "clear", "清除", "关闭", "规范"] },
      );

      context.keymaps.register({
        id: "lint.run",
        key: "Shift-Alt-L",
        commandId: "lint.run",
      });

      // The host forwards creation to the editor, which owns the draft and insertion transaction.
      for (const [id, title] of [
        ["insert.mermaid.flowchart", "New Mermaid Flowchart"],
        ["insert.mermaid.sequence", "New Mermaid Sequence Diagram"],
      ] as const) {
        context.commands.register({
          id,
          title,
          placement: ["command-palette"],
          group: "插入",
          keywords: ["mermaid", "diagram", "图表", "流程图", "时序图"],
          run(ctx) {
            return ctx.actions?.executeFormatting?.(id);
          },
        });
      }
      context.keymaps.register({
        id: "lint.fixAll",
        key: "Shift-Alt-F",
        commandId: "lint.fixAll",
      });

      context.keymaps.register({
        id: "view.toggleSource",
        key: TOGGLE_SOURCE_SHORTCUT,
        commandId: "view.toggleSource",
        // 编辑器内核自己装这个绑定：桥接层同时持有文档状态与渲染器，两阶段切换能自洽完成。
        owner: "editor",
      });
      context.keymaps.register({
        id: "view.toggleSidebarPrimary",
        key: "Mod-Shift-B",
        commandId: "view.toggleSidebarPrimary",
      });
      context.keymaps.register({
        id: "settings.open",
        key: "Mod-,",
        commandId: "settings.open",
      });
      context.keymaps.register({
        id: "mdx.openComponentMenu",
        key: "Mod-Shift-M",
        commandId: "mdx.openComponentMenu",
      });
      context.keymaps.register({
        id: "table.insert",
        key: "Mod-Alt-T",
        commandId: "table.insert",
      });

      context.keymaps.register({
        id: "file.save",
        key: "Mod-s",
        commandId: "file.save",
      });
      context.keymaps.register({
        id: "file.saveAs",
        key: "Mod-Alt-S",
        commandId: "file.saveAs",
      });
      context.keymaps.register({
        id: "file.new",
        key: "Mod-n",
        commandId: "file.new",
      });
      context.keymaps.register({
        id: "file.open",
        key: "Mod-o",
        commandId: "file.open",
      });
      context.keymaps.register({
        id: "file.openFolder",
        key: OPEN_FOLDER_SHORTCUT,
        commandId: "file.openFolder",
      });
    },
  };
}

export function createAiWritingFeature(): FeatureDescriptor {
  return {
    id: "editor.ai-writing",
    title: "AI writing commands",
    setup(context) {
      registerActionCommand(
        context.commands,
        "ai.continueWriting",
        "Continue Writing with AI",
        "continueAiWriting",
        { group: "AI", keywords: ["ai", "续写", "写作", "continue"] },
      );
      registerActionCommand(
        context.commands,
        "ai.fixGrammar",
        "Fix Grammar and Polish with AI",
        "fixAiGrammar",
        { group: "AI", keywords: ["ai", "修复", "纠错", "语法", "润色", "fix", "grammar"] },
      );
      context.keymaps.register({
        id: "ai.continueWriting",
        key: "Mod-Shift-A",
        commandId: "ai.continueWriting",
      });
      context.keymaps.register({
        id: "ai.fixGrammar",
        key: "Mod-Shift-G",
        commandId: "ai.fixGrammar",
      });
    },
  };
}

export function createMarkdownFormattingFeature(): FeatureDescriptor {
  return {
    id: "editor.markdown-formatting",
    title: "Markdown formatting commands",
    setup(context) {
      for (const { title, ...descriptor } of MARKDOWN_FORMATTING_KEYMAPS) {
        context.commands.register({
          id: descriptor.id,
          title,
          group: "格式",
          run(ctx) {
            return ctx.actions?.executeFormatting?.(descriptor.id);
          },
        });
        // 描述符已带 owner: "editor"：格式化键位由编辑器内核自己装，宿主不要重复绑。
        context.keymaps.register(descriptor);
      }
    },
  };
}

export function createEditorSearchFeature(): FeatureDescriptor {
  return {
    id: "editor.search",
    title: "Editor search commands",
    setup(context) {
      context.commands.register({
        id: "editor.find",
        title: "Find in Document",
        group: "编辑",
        run(ctx) {
          return ctx.actions?.openFind?.();
        },
      });
      context.keymaps.register({
        id: "editor.find",
        key: "Mod-f",
        commandId: "editor.find",
      });

      context.commands.register({
        id: "editor.replace",
        title: "Replace in Document",
        group: "编辑",
        run(ctx) {
          return ctx.actions?.openReplace?.();
        },
      });
      context.keymaps.register({
        id: "editor.replace",
        key: "Mod-h",
        commandId: "editor.replace",
      });
    },
  };
}

/**
 * D-3 块操作命令（上移块 / 下移块 / 复制块 / 删除块）。
 *
 * 复用 `editor` 的 `wysiwyg/blocks/block-move.ts` 纯逻辑（其模块注释
 * 明确预留「命令」为调用方）。按计划 R6：**本批不绑默认快捷键**，
 * 只注册命令——命令面板可搜、`when` 可过滤、用户可在快捷键设置里自定义。
 */
export function createBlockCommandsFeature(): FeatureDescriptor {
  return {
    id: "block-commands",
    title: "Block operation commands",
    setup(context) {
      registerActionCommand(context.commands, "block.moveUp", "Move Block Up", "moveBlockUp", {
        group: "Blocks",
        keywords: ["block", "move", "up", "块", "上移"],
      });
      registerActionCommand(
        context.commands,
        "block.moveDown",
        "Move Block Down",
        "moveBlockDown",
        { group: "Blocks", keywords: ["block", "move", "down", "块", "下移"] },
      );
      registerActionCommand(
        context.commands,
        "block.duplicate",
        "Duplicate Block",
        "duplicateBlock",
        { group: "Blocks", keywords: ["block", "duplicate", "copy", "块", "复制"] },
      );
      registerActionCommand(context.commands, "block.delete", "Delete Block", "deleteBlock", {
        group: "Blocks",
        keywords: ["block", "delete", "remove", "块", "删除"],
      });

      // S8（编辑器交互 bug 批，属主 #7）：块操作快捷键。
      // 默认键可在设置里改（defaults.ts 同名 id 行）；占用盘点与守卫测试见该文件注释。
      context.keymaps.register({
        id: "block.moveUp",
        key: "Mod-Alt-ArrowUp",
        commandId: "block.moveUp",
      });
      context.keymaps.register({
        id: "block.moveDown",
        key: "Mod-Alt-ArrowDown",
        commandId: "block.moveDown",
      });
      context.keymaps.register({
        id: "block.duplicate",
        key: "Mod-Alt-D",
        commandId: "block.duplicate",
      });
      context.keymaps.register({
        id: "block.delete",
        key: "Mod-Alt-Backspace",
        commandId: "block.delete",
      });
    },
  };
}

function registerActionCommand(
  commands: CommandRegistry,
  id: BuiltInCommandId,
  title: string,
  actionName: keyof EditorActionHandlers,
  options: {
    readonly group?: string;
    readonly placement?: readonly CommandPlacement[];
    readonly keywords?: readonly string[];
  } = {},
): void {
  commands.register({
    id,
    title,
    // G007:内置命令默认进入命令面板(统一 UI 入口);显式 placement 覆盖
    placement: options.placement ?? ["command-palette"],
    group: options.group,
    keywords: options.keywords,
    async run(context) {
      await (context.actions?.[actionName] as (() => unknown) | undefined)?.();
    },
  });
}

export function createEditorRuntime(input: EditorRuntimeInput): EditorRuntime {
  const commands = input.commands ?? createCommandRegistry();
  const keymaps = input.keymaps ?? createKeymapRegistry();
  const features = input.features ?? createFeatureRegistry();
  // v0.1 的功能激活是编译期、确定性的；未来运行时插件可以沿用这层接口，
  // 不需要改 App 层接线。
  features.activateAll({ commands, keymaps });

  return {
    document: input.document,
    commands,
    keymaps,
    features,
    mdxComponents: input.mdxComponents,
    getSnapshot() {
      return input.document.getSnapshot();
    },
  };
}

/**
 * 内建能力的完整键位表（默认 chord + 归属）。
 *
 * 供"只想知道默认 chord 是什么、不想自己装配 Feature Registry"的调用方使用：
 * web 的快捷键派发与速查表就是这种场景（此前它们在 if-chain 里硬编码了 10 个 chord，
 * 其中 `Mod-b` 与格式化表的加粗直接冲突）。
 *
 * 返回只读描述符；与 `createEditorRuntime()` 不共享实例，因此调用方无法通过它改注册表。
 * 需要"用户改键后生效"的场景请用 `resolveKeymaps()` 合并覆盖表。
 */
export function createBuiltInKeymaps(): readonly KeymapDescriptor[] {
  const commands = createCommandRegistry();
  const keymaps = createKeymapRegistry();
  const features = [
    createBuiltInEditorFeature(),
    createMarkdownFormattingFeature(),
    createEditorSearchFeature(),
    createAiWritingFeature(),
    createBlockCommandsFeature(),
  ];
  for (const feature of features) {
    feature.setup({ commands, keymaps });
  }
  return keymaps.list();
}
