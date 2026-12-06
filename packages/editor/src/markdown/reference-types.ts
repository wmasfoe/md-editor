/**
 * @file reference-types.ts
 * @description 文档引用关系的共享类型契约。
 *
 * 这些类型只描述「从 Markdown 文本里抽取出的引用」，不包含目标是否存在的判断：
 * 目标解析属于文件系统领域（`@md-editor/file-system`），宿主负责把两者拼起来。
 */

/** 源码内的一段范围，偏移基于传入的 Markdown 原文。 */
export interface MarkdownSourceRange {
  readonly from: number;
  readonly to: number;
}

/**
 * 引用种类。
 *
 * - `link`：行内链接 `[文本](url)`
 * - `image`：行内图片 `![替代文本](url)`
 * - `reference-definition`：引用定义 `[label]: url`
 * - `reference-use`：引用式使用 `[文本][label]` / `[文本][]` / `[文本]`，URL 来自定义
 */
export type MarkdownReferenceKind = "link" | "image" | "reference-definition" | "reference-use";

/** 一条引用记录。 */
export interface MarkdownReference {
  readonly kind: MarkdownReferenceKind;
  /** 整条引用语法（含方括号）在源码中的范围。 */
  readonly sourceRange: MarkdownSourceRange;
  /**
   * 目标地址文本在源码中的范围。
   *
   * 行内链接/图片与引用定义指向地址本身；引用式使用指向**定义**里的地址。
   * 永远是「源码里实际写着 URL 的那一段」，便于原地改写，不含尖括号。
   */
  readonly targetRange: MarkdownSourceRange;
  /** 地址原文（已去掉包裹的尖括号；未做百分号解码与 query 剥离）。 */
  readonly rawTarget: string;
  /** 引用式链接的标签（已折叠空白、小写化前的原始文本）；行内链接为 null。 */
  readonly label: string | null;
  /** 引用定义自身声明的标签；非定义记录为 null。 */
  readonly definitionLabel: string | null;
}

/**
 * 目标解析结果。
 *
 * - `resolved`：解析到了工作区内的文件
 * - `unresolved`：语法合法但没有对应文件
 * - `outside-workspace`：解析结果落在打开的工作区之外
 * - `external`：外部协议（http/https/mailto/file 等），不参与文档图谱
 * - `self-anchor`：只指向本文档内的锚点
 * - `unsupported`：语法合法但超出本期范围（比如暂不支持的绝对路径形式）
 */
export type ReferenceResolution =
  "resolved" | "unresolved" | "outside-workspace" | "external" | "self-anchor" | "unsupported";
