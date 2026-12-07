/**
 * @file graph-status.ts
 * @description 引用索引状态 → 关系面板状态轴的映射（纯函数，便于单独测试）。
 *
 * 优先级即顺序：没有工作区时先说「先打开文件夹」；已经确定的读取失败优先于扫描中
 * （失败文件已经可重试，不该被后续状态盖住）；扫描中优先于空；剩下的只有「可绘制」。
 */

import type { ReferenceGraphStatus } from "../../components/ReferenceGraphPanel";
import type { ReferenceIndexStatus } from "../stores/reference-index-store";

export interface ReferenceGraphStatusInput {
  /** 是否已打开工作区文件夹。 */
  readonly hasWorkspace: boolean;
  readonly indexStatus: ReferenceIndexStatus;
  /** 逐文件读取失败数（整轮扫描失败时 store 也会记一条）。 */
  readonly errorCount: number;
  /** 索引里的 Markdown 文档数。 */
  readonly documentCount: number;
}

export function resolveReferenceGraphStatus({
  hasWorkspace,
  indexStatus,
  errorCount,
  documentCount,
}: ReferenceGraphStatusInput): ReferenceGraphStatus {
  if (!hasWorkspace) return "no-workspace";
  if (indexStatus === "error" || errorCount > 0) return "error";
  if (indexStatus === "scanning") return "scanning";
  if (documentCount === 0) return "empty";
  return "ready";
}
