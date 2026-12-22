/**
 * 官方语法插件元数据定义
 * 用于设置面板展示、状态管理以及插件清单归一化
 */

export type OfficialSyntaxPluginId =
  "markdown.math" | "markdown.mermaid" | "markdown.directive" | "markdown.highlight";

export interface OfficialSyntaxPluginDescriptor {
  readonly id: OfficialSyntaxPluginId;
  /** 插件用户可见名称 */
  readonly name: string;
  /** 插件分类：语法增强 | 矢量图表 | 版式布局 */
  readonly category: "syntax" | "diagram" | "layout";
  /** 详细功能描述 */
  readonly description: string;
  /** 语法示例提示，例如 $E=mc^2$ 或 ```mermaid */
  readonly syntaxHint: string;
  /** 是否为内置官方出品插件 */
  readonly isOfficial: true;
  /** 默认启用状态 */
  readonly defaultEnabled: boolean;
  /** 特性标签 */
  readonly tags: readonly string[];
}

export const OFFICIAL_SYNTAX_PLUGINS_METADATA: readonly OfficialSyntaxPluginDescriptor[] =
  Object.freeze([
    Object.freeze({
      id: "markdown.highlight",
      name: "文本高亮",
      category: "syntax",
      description: "用 ==高亮== 标记重点文本。",
      syntaxHint: "==高亮文本==",
      isOfficial: true,
      defaultEnabled: true,
      tags: Object.freeze(["高亮", "Obsidian", "Typora", "所见即所得"]),
    }),
    Object.freeze({
      id: "markdown.math",
      name: "LaTeX 数学公式",
      category: "syntax",
      description: "排版行内与块级数学公式。",
      syntaxHint: "$E=mc^2$",
      isOfficial: true,
      defaultEnabled: true,
      tags: Object.freeze(["KaTeX", "数学排版", "所见即所得"]),
    }),
    Object.freeze({
      id: "markdown.mermaid",
      name: "Mermaid 图表",
      category: "diagram",
      description: "用代码块绘制流程图、时序图等图表。",
      syntaxHint: "```mermaid",
      isOfficial: true,
      defaultEnabled: true,
      tags: Object.freeze(["Mermaid.js", "矢量图表", "异步加载"]),
    }),
    Object.freeze({
      id: "markdown.directive",
      name: "提示卡片",
      category: "layout",
      description: "用 :::info 等指令渲染带主题色的提示卡片。",
      syntaxHint: ":::info",
      isOfficial: true,
      defaultEnabled: true,
      tags: Object.freeze(["CommonMark 扩展", "提示卡片", "主题适配"]),
    }),
  ]);

export function getOfficialPluginMetadata(id: string): OfficialSyntaxPluginDescriptor | undefined {
  return OFFICIAL_SYNTAX_PLUGINS_METADATA.find((item) => item.id === id);
}
