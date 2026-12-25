import type { Disposable } from "@md-editor/shared";

import type { DocumentSnapshot, DocumentState } from "./document-state.ts";
import type { Unsubscribe } from "./types/snapshot.ts";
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

/** 命令处理结果：`false` 表示未处理；`void`/`true` 表示已受理。 */
type CommandResult = boolean | void | Promise<boolean | void>;

export interface CommandContext {
  readonly document: DocumentState;
  readonly actions?: EditorActionHandlers;
}

/**
 * 命令处理器。
 *
 * 返回 `false` 表示本次没有处理（例如所需 handler 缺失、当前受限或操作被拒绝）；
 * 返回 `undefined`/`void` 或 `true` 表示命令已被受理并由处理器处理。
 * 注意：`handled` 不代表文档事务已经提交或副作用成功。
 */
export type CommandHandler = (context: CommandContext) => CommandResult;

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
  /**
   * 执行精确匹配的命令 id。
   *
   * 未注册、`when` 不满足/抛异常、handler 缺失或非法、handler 明确返回 `false` 时返回 `false`；
   * handler 正常返回（含 `void`/异步 `void`）返回 `true`。返回值只表示命令被受理处理，
   * 不代表文档事务已经提交。
   */
  dispatch(id: string, context: CommandContext): Promise<boolean>;
  list(): readonly CommandDescriptor[];
  /** G007:按 UI 放置声明查询(不过滤 when) */
  listByPlacement(placement: CommandPlacement): readonly CommandDescriptor[];
  /** G007:按 when + handler 可用性过滤 + 分组排序;placement 缺省 = 全部可用命令 */
  listAvailable(
    context: CommandContext,
    placement?: CommandPlacement,
  ): readonly CommandDescriptor[];
  /** 注册/注销后的变更通知（版本号见 `version`）。 */
  subscribe(listener: () => void): Unsubscribe;
  /** 注册内容版本号；仅在实际注册或注销成功时递增。 */
  readonly version: number;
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

/**
 * 域内内置命令的 id 联合。
 *
 * 只登记 Markdown 编辑领域内的通用命令：格式化、块操作、查找替换、lint、视图轴、
 * 导出与链接检查。宿主自有命令（新建/打开/保存、设置、关于、侧栏、AI 写作、文档历史）
 * 以及产品特定的插入 UI/模板命令（表格、MDX 组件菜单、Mermaid 模板）由应用层注册
 * （见 `@md-editor/app-ui` 的 `host-commands`），core 不认识这些 id ——
 * 否则任何外部宿主都会被 Inkpoint 的功能清单牵着走。
 */
export type BuiltInCommandId =
  | "file.exportHtml"
  | "file.exportPdf"
  | "edit.copyAsHtml"
  | "file.checkLinks"
  | "edit.cjkTypography"
  | "view.toggleSource"
  | "view.showWysiwyg"
  | "view.toggleFocusMode"
  | "view.toggleTypewriterMode"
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

/**
 * 域内命令的动作契约：宿主实现哪些都可以；缺失或非法的事件处理器对应命令视为未处理。
 *
 * 只登记 core 认识的动作。宿主自有命令（含表格/MDX/Mermaid 等产品特定插入 UI）的动作契约
 * 由应用层自己定义（`@md-editor/app-ui` 的 `HostCommandActionHandlers`），core 不做各家
 * 功能清单的交集。动作返回 `false` 表示未处理；返回 `void`/`true` 表示已受理（不等于已提交）。
 */
export interface EditorActionHandlers {
  readonly exportHtml?: () => CommandResult;
  readonly exportPdf?: () => CommandResult;
  readonly copyAsHtml?: () => CommandResult;
  readonly checkLinks?: () => CommandResult;
  /**
   * 打开「中文排版规范化」预览：宿主向编辑器索取计划（含受保护源码范围），
   * 先展示 diff，确认后才单事务落地。
   */
  readonly openCjkTypography?: () => CommandResult;
  readonly toggleSourceMode?: () => CommandResult;
  readonly showWysiwygMode?: () => CommandResult;
  /** D-2 专注模式开关（同步切换，菜单勾选态在 host action 里镜像） */
  readonly toggleFocusMode?: () => CommandResult;
  /** D-2 打字机模式开关 */
  readonly toggleTypewriterMode?: () => CommandResult;
  /** D-3 块操作：上移块（复用 `moveBlock`） */
  readonly moveBlockUp?: () => CommandResult;
  /** D-3 块操作：下移块（复用 `moveBlock`） */
  readonly moveBlockDown?: () => CommandResult;
  /** D-3 块操作：复制块（块 range 复制 + 空行归一） */
  readonly duplicateBlock?: () => CommandResult;
  /** D-3 块操作：删除块（走受保护事务，undo 可恢复） */
  readonly deleteBlock?: () => CommandResult;
  readonly runMarkdownLint?: () => CommandResult;
  readonly fixAllMarkdownLint?: () => CommandResult;
  readonly clearMarkdownLint?: () => CommandResult;
  readonly executeFormatting?: (commandId: string) => CommandResult;
  readonly openFind?: () => CommandResult;
  readonly openReplace?: () => CommandResult;
}

export interface EditorRuntime {
  readonly document: DocumentState;
  readonly commands: CommandRegistry;
  readonly keymaps: KeymapRegistry;
  readonly features: FeatureRegistry;
  getSnapshot(): DocumentSnapshot;
}

export interface EditorRuntimeInput {
  readonly document: DocumentState;
  readonly commands?: CommandRegistry;
  readonly keymaps?: KeymapRegistry;
  readonly features?: FeatureRegistry;
}

/**
 * 命令面板顺序必须与进程 locale 无关：默认 collation 在 zh_CN 下会把汉字排在拉丁字母之前，
 * 于是同一版本在不同机器上给出不同的分组顺序（宿主的契约是拉丁分组在最前）。
 * 固定 en-US collation 后 cross-locale 得到同一顺序，分组顺序不再随 LANG 漂移。
 */
const COMMAND_ORDER_COLLATOR = new Intl.Collator("en-US");

function isCommandAvailable(command: CommandDescriptor, context: CommandContext): boolean {
  // 非法/缺失 handler 与受限的 when 一样按不可用处理，避免列表展示或 dispatch 报成功。
  if (typeof command.run !== "function") {
    return false;
  }
  if (command.when === undefined) {
    return true;
  }
  if (typeof command.when !== "function") {
    return false;
  }
  try {
    return command.when(context) === true;
  } catch {
    // when 抛异常 = 状态异常,按不可用处理(fail-closed)
    return false;
  }
}

export function createCommandRegistry(): CommandRegistry {
  const commands = new Map<string, CommandDescriptor>();
  const listeners = new Set<() => void>();
  let version = 0;

  function notifyChange(): void {
    version += 1;
    for (const listener of Array.from(listeners)) {
      if (!listeners.has(listener)) {
        continue;
      }
      try {
        listener();
      } catch {
        // 通知隔离：订阅者异常不能破坏注册表状态或阻断其他订阅者。
      }
    }
  }

  return {
    get version() {
      return version;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    register(command) {
      if (commands.has(command.id)) {
        throw new Error(`Command already registered: ${command.id}`);
      }
      const registration = { ...command };
      commands.set(command.id, registration);
      notifyChange();
      // A stale cleanup handle must not remove a later registration with the same ID.
      return {
        dispose() {
          if (commands.get(command.id) === registration) {
            commands.delete(command.id);
            notifyChange();
          }
        },
      };
    },
    unregister(id) {
      const deleted = commands.delete(id);
      if (deleted) {
        notifyChange();
      }
      return deleted;
    },
    async dispatch(id, context) {
      const command = commands.get(id);
      if (!command) {
        // 这是"命令 id 不存在"的唯一可观察信号（生产调用点丢弃 boolean 返回值），
        // 在错误契约统一之前必须保留。
        console.warn("[Command Dispatch] Command not found:", id);
        return false;
      }
      if (!isCommandAvailable(command, context)) {
        return false;
      }
      // 成功路径不产生任何控制台输出：发布给宿主的库不应污染宿主控制台。
      // `false` 是处理器明确声明本次未处理；`void`/`undefined`/`true` 都表示已受理。
      // 返回值不代表文档事务已经提交。
      const result = await command.run(context);
      return result !== false;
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
        return isCommandAvailable(command, context);
      });
      return Object.freeze(
        [...available].toSorted(
          (left, right) =>
            COMMAND_ORDER_COLLATOR.compare(left.group ?? "", right.group ?? "") ||
            COMMAND_ORDER_COLLATOR.compare(left.title, right.title),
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
 * 切换源码 / 所见即所得（`view.toggleSource`）的默认键位。
 *
 * 把 chord 暴露给需要"自己实现这个命令"的接入层，避免各处再抄一遍字面量。编辑器包用它
 * 安装内置绑定（桥接层同时持有 DocumentState 与渲染器，能独立完成两阶段切换），
 * 宿主不再需要自己绑这个键。
 */
export const TOGGLE_SOURCE_SHORTCUT = "Mod-/";

export function createBuiltInEditorFeature(): FeatureDescriptor {
  return {
    id: "editor.built-in",
    title: "Built-in editor commands",
    setup(context) {
      // 宿主自有命令（新建/打开/保存、文档历史、设置、关于、侧栏、AI 写作）以及产品特定的
      // 表格/MDX/Mermaid 插入 UI 不在这里注册：它们属于应用层，见 `@md-editor/app-ui`
      // 的 `host-commands`。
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
          placement: ["command-palette"],
          group: "格式",
          when: (commandContext) => typeof commandContext.actions?.executeFormatting === "function",
          run(commandContext) {
            const handler = commandContext.actions?.executeFormatting;
            if (typeof handler !== "function") {
              return false;
            }
            return handler(descriptor.id);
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
        placement: ["command-palette"],
        group: "编辑",
        when: (commandContext) => typeof commandContext.actions?.openFind === "function",
        run(commandContext) {
          const handler = commandContext.actions?.openFind;
          if (typeof handler !== "function") {
            return false;
          }
          return handler();
        },
      });
      context.keymaps.register({
        id: "editor.find",
        key: "Mod-f",
        commandId: "editor.find",
        owner: "editor",
      });

      context.commands.register({
        id: "editor.replace",
        title: "Replace in Document",
        placement: ["command-palette"],
        group: "编辑",
        when: (commandContext) => typeof commandContext.actions?.openReplace === "function",
        run(commandContext) {
          const handler = commandContext.actions?.openReplace;
          if (typeof handler !== "function") {
            return false;
          }
          return handler();
        },
      });
      context.keymaps.register({
        id: "editor.replace",
        key: "Mod-h",
        commandId: "editor.replace",
        owner: "editor",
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
    when: (commandContext) => typeof commandContext.actions?.[actionName] === "function",
    async run(context) {
      const handler = context.actions?.[actionName];
      if (typeof handler !== "function") {
        return false;
      }
      return await (handler as () => CommandResult)();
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
    getSnapshot() {
      return input.document.getSnapshot();
    },
  };
}

/**
 * **域内**默认键位表（默认 chord + 归属）。
 *
 * 只含 Markdown 编辑领域内的通用命令（格式化、块操作、查找替换、lint、视图轴、导出与链接检查）。
 * 宿主自有命令（新建/打开/保存、设置、关于、侧栏、AI 写作、表格/MDX/Mermaid 插入 UI）
 * 的 chord 由应用层拥有，
 * **不在这张表里** —— 拿它当"完整默认表"去做快捷键速查表会漏掉 ⌘S / ⌘N / ⌘O 等整行。
 * 本仓库三端用的是 `@md-editor/app-ui` 的 `mergedBuiltInKeymaps()`（域内表 + 宿主表）。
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
    createBlockCommandsFeature(),
  ];
  for (const feature of features) {
    feature.setup({ commands, keymaps });
  }
  return keymaps.list();
}
