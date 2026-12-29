/**
 * @file host-commands.ts
 * @description 本应用（Inkpoint）自有的命令清单与默认快捷键。
 *
 * 这些命令的实现依赖操作系统或应用外壳：文件对话框、原生菜单、设置窗口、文档历史抽屉、
 * AI 服务，以及产品特定的表格/MDX/Mermaid 插入 UI。它们不可能由 `@md-editor/core` 提供，
 * 因此**命令 id、默认 chord 与文案一律由应用层拥有**。
 *
 * core 只保留 Markdown 编辑领域内的通用命令（格式化、块操作、查找替换、lint、视图轴）。
 * 导出、剪贴板、链接检查与中文排版预览由宿主组织，编辑器仍负责诊断和排版计划。
 *
 * ## 处理器怎么到达命令
 *
 * 运行期在模块加载时就创建，而处理器要读**当前**文档、设置、渲染器端口与 AI 取消态。
 * 所以描述符只注册一次、不闭包任何实现；`run` 从**本次 `dispatch` 传入的 context** 里解析
 * 处理器（{@link resolveHostCommandAction}）。这样同一进程里两份上下文（第二个窗口、
 * 已卸载的控制器）不会互相覆盖 —— 处理器永远属于发起这次分发的那一份。
 */

import type { FeatureDescriptor, KeymapDescriptor } from "@md-editor/core";

/**
 * 打开文件夹的默认快捷键。
 *
 * 不能占用 `Mod-Shift-O`：那是有序列表 `format.orderedList` 的默认键。
 * 原生菜单加速键（尤其 macOS）会先于 webview 的 keydown 生效，两者撞车时有序列表失效。
 * `Mod-Alt-O` 与「打开文件」`Mod-o` 同族，且不与现有 Mod-Alt-* 条目冲突。
 */
export const OPEN_FOLDER_SHORTCUT = "Mod-Alt-O";

/** 宿主命令处理结果：`false` 表示未处理；`void`/`true` 表示已受理（不等于已提交）。 */
type HostCommandResult = boolean | void | Promise<boolean | void>;

/**
 * 宿主命令的动作契约。
 *
 * 与 core 的 `EditorActionHandlers` 平行但不是同一份：core 不认识这些名字，
 * 因此外部宿主不必实现它们，也不会被 Inkpoint 的功能清单牵着走。
 */
export interface HostCommandActionHandlers {
  readonly newDocument?: () => HostCommandResult;
  readonly openDocument?: () => HostCommandResult;
  readonly openRecentDocument?: () => HostCommandResult;
  readonly openFolder?: () => HostCommandResult;
  readonly saveDocument?: () => HostCommandResult;
  readonly saveDocumentAs?: () => HostCommandResult;
  readonly openDocumentHistory?: () => HostCommandResult;
  readonly exportHtml?: () => HostCommandResult;
  readonly exportPdf?: () => HostCommandResult;
  readonly copyAsHtml?: () => HostCommandResult;
  readonly checkLinks?: () => HostCommandResult;
  /** 打开中文排版预览，用户确认后再由编辑器应用计划。 */
  readonly openCjkTypography?: () => HostCommandResult;
  readonly openSettings?: () => HostCommandResult;
  readonly openAbout?: () => HostCommandResult;
  readonly toggleSidebarPrimary?: () => HostCommandResult;
  readonly searchWorkspace?: () => HostCommandResult;
  readonly returnFromWorkspaceSearch?: () => HostCommandResult;
  readonly continueAiWriting?: () => HostCommandResult;
  readonly fixAiGrammar?: () => HostCommandResult;
  /** 打开表格尺寸对话框（命令 `table.insert`）；实际插入由宿主实现。 */
  readonly openInsertTableDialog?: () => HostCommandResult;
  /** 打开 MDX 组件选择菜单（命令 `mdx.openComponentMenu`）。 */
  readonly openMdxComponentMenu?: () => HostCommandResult;
  /** 沿用当前 renderer 入口插入 Mermaid 模板（命令 `insert.mermaid.flowchart`）。 */
  readonly insertMermaidFlowchart?: () => HostCommandResult;
  /** 沿用当前 renderer 入口插入 Mermaid 模板（命令 `insert.mermaid.sequence`）。 */
  readonly insertMermaidSequence?: () => HostCommandResult;
}

/**
 * 一条宿主命令的描述符。
 *
 * 字段与原 core 内置清单逐字一致（title / group / keywords 都从 core 原样搬来），
 * 目的是让命令面板的分组、文案与搜索命中保持不变。
 */
export interface HostCommandDefinition {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly keywords: readonly string[];
  readonly action: keyof HostCommandActionHandlers;
}

/**
 * 宿主命令清单。
 *
 * 这里的顺序**不决定**命令面板的展示顺序：`listAvailable()` 会按 raw group + title 排序。
 * 它只影响 `keymaps.register` 的记录顺序，而后者决定键盘派发的「先匹配先赢」——见
 * `editor-runtime.ts` 对特性注册顺序的说明。
 */
export const HOST_COMMANDS: readonly HostCommandDefinition[] = [
  {
    id: "file.new",
    title: "New Document",
    group: "文件",
    keywords: ["新建", "new"],
    action: "newDocument",
  },
  {
    id: "file.open",
    title: "Open File",
    group: "文件",
    keywords: ["打开", "open"],
    action: "openDocument",
  },
  {
    id: "file.openRecent",
    title: "Open Recent File",
    group: "文件",
    keywords: ["最近", "recent"],
    action: "openRecentDocument",
  },
  {
    id: "file.openFolder",
    title: "Open Folder",
    group: "文件",
    keywords: ["文件夹", "folder"],
    action: "openFolder",
  },
  {
    id: "file.save",
    title: "Save",
    group: "文件",
    keywords: ["保存", "save"],
    action: "saveDocument",
  },
  {
    id: "file.saveAs",
    title: "Save As",
    group: "文件",
    keywords: ["另存为", "save as"],
    action: "saveDocumentAs",
  },
  {
    id: "file.history",
    title: "Document History",
    group: "文件",
    keywords: ["历史", "版本", "快照", "history", "snapshot", "revert"],
    action: "openDocumentHistory",
  },
  {
    id: "file.exportHtml",
    title: "Export as HTML",
    group: "文件",
    keywords: ["导出", "html", "export", "web"],
    action: "exportHtml",
  },
  {
    id: "file.exportPdf",
    title: "Export as PDF",
    group: "文件",
    keywords: ["导出", "pdf", "打印", "print"],
    action: "exportPdf",
  },
  {
    id: "edit.copyAsHtml",
    title: "Copy as HTML",
    group: "编辑",
    keywords: ["复制", "富文本", "copy", "html"],
    action: "copyAsHtml",
  },
  {
    id: "file.checkLinks",
    title: "Check Document Links & Lint",
    group: "工具",
    keywords: ["链接", "检查", "lint", "link", "check"],
    action: "checkLinks",
  },
  {
    id: "edit.cjkTypography",
    title: "Normalize CJK Typography",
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
    action: "openCjkTypography",
  },
  {
    id: "settings.open",
    title: "Settings",
    group: "设置",
    keywords: ["设置", "偏好", "settings"],
    action: "openSettings",
  },
  {
    id: "app.about",
    title: "About Inkpoint",
    group: "设置",
    keywords: ["关于", "版本", "about", "version"],
    action: "openAbout",
  },
  {
    id: "view.toggleSidebarPrimary",
    title: "Toggle File Tree and Outline",
    group: "视图",
    keywords: ["侧栏", "sidebar", "outline"],
    action: "toggleSidebarPrimary",
  },
  {
    id: "workspace.search",
    title: "Search Workspace",
    group: "视图",
    keywords: ["搜索", "workspace", "search"],
    action: "searchWorkspace",
  },
  {
    id: "workspace.returnFromSearch",
    title: "Return to Original Document",
    group: "视图",
    keywords: ["返回原文", "return", "search"],
    action: "returnFromWorkspaceSearch",
  },
  {
    id: "ai.continueWriting",
    title: "Continue Writing with AI",
    group: "AI",
    keywords: ["ai", "续写", "写作", "continue"],
    action: "continueAiWriting",
  },
  {
    id: "ai.fixGrammar",
    title: "Fix Grammar and Polish with AI",
    group: "AI",
    keywords: ["ai", "修复", "纠错", "语法", "润色", "fix", "grammar"],
    action: "fixAiGrammar",
  },
  {
    id: "mdx.openComponentMenu",
    title: "Insert MDX Component",
    group: "插入",
    keywords: ["mdx", "组件", "component"],
    action: "openMdxComponentMenu",
  },
  {
    id: "table.insert",
    title: "Insert Table",
    group: "插入",
    keywords: ["表格", "table", "insert"],
    action: "openInsertTableDialog",
  },
  {
    id: "insert.mermaid.flowchart",
    title: "New Mermaid Flowchart",
    group: "插入",
    keywords: ["mermaid", "diagram", "图表", "流程图", "时序图"],
    action: "insertMermaidFlowchart",
  },
  {
    id: "insert.mermaid.sequence",
    title: "New Mermaid Sequence Diagram",
    group: "插入",
    keywords: ["mermaid", "diagram", "图表", "流程图", "时序图"],
    action: "insertMermaidSequence",
  },
];

/**
 * 宿主命令的默认快捷键。
 *
 * 有默认 chord 的宿主命令包括文件/设置/侧栏/AI、表格/MDX；导出、复制 HTML、
 * 链接检查和中文排版等沿用无默认键位的行为，各端可自行绑定。
 * `owner` 缺省即 `"host"`：宿主安装监听并派发，编辑器一条都不绑，事件自由冒泡。
 */
export const HOST_COMMAND_KEYMAPS: readonly KeymapDescriptor[] = [
  // 顺序 = 搬家前 core 里的记录顺序，逐条对齐（`git show 1ce155f3:packages/core/src/index.ts`）。
  // 派发按 `keymaps.list()` 取第一条命中，所以两份宿主命令被用户改成同一个 chord 时，
  // 赢家取决于这张表的顺序；保持原顺序 = 保持原有行为（例如把 settings.open 改成 Mod-s
  // 的用户，⌘S 仍然打开设置，而不是变成保存）。
  // 表格/MDX 原本属于 core 内置特性，排在旧宿主键位之前；搬到宿主表时保持这一优先级。
  { id: "mdx.openComponentMenu", key: "Mod-Shift-M", commandId: "mdx.openComponentMenu" },
  { id: "table.insert", key: "Mod-Alt-T", commandId: "table.insert" },
  { id: "view.toggleSidebarPrimary", key: "Mod-Shift-B", commandId: "view.toggleSidebarPrimary" },
  { id: "workspace.search", key: "Mod-Shift-F", commandId: "workspace.search" },
  { id: "settings.open", key: "Mod-,", commandId: "settings.open" },
  { id: "file.save", key: "Mod-s", commandId: "file.save" },
  { id: "file.saveAs", key: "Mod-Alt-S", commandId: "file.saveAs" },
  { id: "file.new", key: "Mod-n", commandId: "file.new" },
  { id: "file.open", key: "Mod-o", commandId: "file.open" },
  { id: "file.openFolder", key: OPEN_FOLDER_SHORTCUT, commandId: "file.openFolder" },
  { id: "ai.continueWriting", key: "Mod-Shift-A", commandId: "ai.continueWriting" },
  { id: "ai.fixGrammar", key: "Mod-Shift-G", commandId: "ai.fixGrammar" },
];

/**
 * 从一次 `dispatch` 的 `context.actions` 里取出某个宿主动作。
 *
 * 这是应用层自己的类型守卫：core 的 `EditorActionHandlers` 不认识这些槽位，所以这里只能
 * 用结构化判断（存在且是函数）。断言失败返回 `null`，命令降级为 no-op 而不是抛错 ——
 * 与 core 对未实现动作的处理一致。
 */
export function resolveHostCommandAction(
  actions: unknown,
  action: keyof HostCommandActionHandlers,
): (() => HostCommandResult) | null {
  if (typeof actions !== "object" || actions === null) {
    return null;
  }
  const candidate = (actions as Record<string, unknown>)[action];
  return typeof candidate === "function" ? (candidate as () => HostCommandResult) : null;
}

/**
 * 创建「宿主命令」特性：注册上面这张清单与它的默认键位。
 *
 * 描述符只注册一次、不持有实现：每次分发都从该次 `dispatch` 的 context 解析处理器，
 * 所以运行期在模块加载阶段创建、以及同一进程存在多份上下文，都不会串线。
 */
export function createHostCommandsFeature(): FeatureDescriptor {
  return {
    id: "host.commands",
    title: "Host commands",
    setup(context) {
      for (const command of HOST_COMMANDS) {
        context.commands.register({
          id: command.id,
          title: command.title,
          placement: ["command-palette"],
          group: command.group,
          keywords: command.keywords,
          when: (commandContext) =>
            resolveHostCommandAction(commandContext.actions, command.action) !== null,
          async run(commandContext) {
            const handler = resolveHostCommandAction(commandContext.actions, command.action);
            if (!handler) {
              return false;
            }
            return await handler();
          },
        });
      }
      for (const keymap of HOST_COMMAND_KEYMAPS) {
        context.keymaps.register(keymap);
      }
    },
  };
}

/**
 * 默认快捷键的全表：core 的域内表 + 主机自有表。
 *
 * 快捷键设置页、web 快捷键派发与速查表都必须用这一份，否则会出现
 * 「设置页显示一个并不生效的键位」或「cheat sheet 漏掉宿主键位」。
 */
export function mergedBuiltInKeymaps(
  domainKeymaps: readonly KeymapDescriptor[],
): readonly KeymapDescriptor[] {
  return [...domainKeymaps, ...HOST_COMMAND_KEYMAPS];
}
