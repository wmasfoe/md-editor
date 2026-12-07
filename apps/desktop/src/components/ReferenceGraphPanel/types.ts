/**
 * @file types.ts
 * @description 关系面板对外的**最小 props 契约**（面板骨架与宿主之间的唯一接口）。
 *
 * 边界：引用索引属于 `app/references/**`，视图模型与布局属于 `lib/reference-graph-*`，
 * 面板只消费**已经算好的**状态、视图模型与布局 —— 它自己既不扫描文件，也不解析 Markdown。
 * 这条契约让面板可以在没有真实索引时用纯 props 测试（含五种状态）。
 *
 * 视图模型本身就带 `mode`，面板不再额外接收一份 `mode`：两份事实源一旦不一致，
 * 「高亮哪个模式按钮」和「画哪张图」就会各说各话。
 */

import type { ReferenceLocation } from "../../app/references/reference-index";
import type {
  ReferenceGraphMode,
  ReferenceGraphView,
  ReferenceGraphViewEdge,
} from "../../lib/reference-graph-view";

/**
 * 关系面板的状态轴。
 *
 * - `no-workspace`：没有打开的工作区，先请用户打开文件夹；
 * - `scanning`：首次扫描未完成，已解析部分可以先呈现；
 * - `empty`：有工作区、扫描已完成，但当前视图没有任何引用；
 * - `ready`：有可绘制的关系（`documents` 与视图模型都非空）；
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
  /** 工作区里的 Markdown 文档（`ready` 的空判定依据）。 */
  readonly documents: readonly ReferenceGraphDocument[];
  readonly errors: readonly ReferenceGraphError[];
  readonly onRetry: () => void;
  /** 单击文档：在面板内切换/展开关系（不打开正文）。 */
  readonly onSelectDocument: (path: string) => void;
  /** 打开正文：与「展开关系」区分的独立路径。 */
  readonly onOpenDocument: (path: string) => void;
  /** 已经构建好的视图模型（总览或局部图）。 */
  readonly view: ReferenceGraphView;
  /** 切换「工作区总览」/「局部图」。 */
  readonly onToggleMode: (mode: ReferenceGraphMode) => void;
  /**
   * 点开某条边的引用位置列表时通知宿主。
   *
   * 位置列表由面板自己按 `edge.locations` 渲染；这个回调只留给宿主做额外处理
   * （例如后续把某一处引用跳到正文），因此是可选的。
   */
  readonly onSelectEdge?: (edge: ReferenceGraphViewEdge) => void;
  /**
   * 打开正文并滚动到指定行（引用位置列表用）。
   *
   * 缺省时退化为 `onOpenDocument`：面板不假设宿主一定能定位。
   */
  readonly onOpenSourceLine?: (location: ReferenceLocation) => void;
}
