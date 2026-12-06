/**
 * @file graph-center-recovery.ts
 * @description 局部图中心失效的判定（纯函数）。
 *
 * 切换工作区后旧 `centerPath` 还留在图谱 store 里，而新索引里没有这篇文档：
 * 局部图会算成空视图，连「工作区总览」按钮都跟着消失，用户就卡住了。
 * 这里给出「应该退回总览」的唯一判据，AppSidebar 只负责调用。
 */

import type { ReferenceGraphMode } from "../../lib/reference-graph-view";
import type { ReferenceIndexStatus } from "../../app/stores/reference-index-store";

export interface GraphCenterRecoveryInput {
  readonly mode: ReferenceGraphMode;
  readonly centerPath: string | null;
  readonly indexStatus: ReferenceIndexStatus;
  readonly documents: readonly { readonly path: string }[];
}

/**
 * 是否需要退回工作区总览。
 *
 * 只在「已经能确定新索引里没有中心」时返回 true：首轮扫描还没结束时不能误判，
 * 工作区为空时退回总览也没有意义（两种视图都空）。
 */
export function shouldResetGraphCenter({
  mode,
  centerPath,
  indexStatus,
  documents,
}: GraphCenterRecoveryInput): boolean {
  if (mode !== "local" || !centerPath) return false;
  if (documents.length === 0) return false;
  if (indexStatus === "scanning") return false;
  return !documents.some((document) => document.path === centerPath);
}
