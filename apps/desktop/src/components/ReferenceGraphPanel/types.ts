/**
 * @file types.ts
 * @description 关系面板对外的**最小 props 契约**（面板骨架与宿主之间的唯一接口）。
 *
 * 边界：引用索引、视图模型与布局属于 `app/references/**` 与 `lib/reference-graph-*`（后续 lane），
 * 面板只消费**已经算好的**状态与文档列表 —— 它自己既不扫描文件，也不解析 Markdown。
 * 这条契约让面板可以在没有真实索引时用纯 props 测试（含五种状态）。
 */

/**
 * 关系面板的状态轴。
 *
 * - `no-workspace`：没有打开的工作区，先请用户打开文件夹；
 * - `scanning`：首次扫描未完成，已解析部分可以先呈现；
 * - `empty`：有工作区、扫描已完成，但当前视图没有任何引用；
 * - `ready`：有可绘制的关系（`documents` 非空）；
 * - `error`：至少一个文件读取失败，可重试。
 */
export type ReferenceGraphStatus = "no-workspace" | "scanning" | "empty" | "ready" | "error";

/** 关系面板要呈现的一篇文档。`path` 是身份（唯一键），`name` 是展示名。 */
export interface ReferenceGraphDocument {
  readonly path: string;
  readonly name: string;
}

/** 读取失败的文档，面板按文件名列出并允许整体重试。 */
export interface ReferenceGraphError {
  readonly path: string;
}

/** 关系面板的 props 契约。 */
export interface ReferenceGraphPanelProps {
  readonly status: ReferenceGraphStatus;
  readonly documents: readonly ReferenceGraphDocument[];
  readonly errors: readonly ReferenceGraphError[];
  readonly onRetry: () => void;
  /** 单击文档：在面板内切换/展开关系（不打开正文）。 */
  readonly onSelectDocument: (path: string) => void;
  /** 打开正文：与「展开关系」区分的独立路径。 */
  readonly onOpenDocument: (path: string) => void;
}
