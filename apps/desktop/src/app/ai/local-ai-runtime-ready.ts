/**
 * @file local-ai-runtime-ready.ts
 * @description
 * 本地推理运行时状态是否可用的轻量判定。独立于完整的状态归一化/错误投影模块，
 * 供首屏设置页只读取已安装/需更新布尔结果而不引入整套运行时 UI 代码。
 */
import type { LocalAiRuntimeStatusKind } from "./local-ai-runtime-state";

const READY_RUNTIME_STATUSES: ReadonlySet<LocalAiRuntimeStatusKind> = new Set([
  "installed",
  "update-available",
]);

export function isLocalAiRuntimeReady(
  status: { readonly status: LocalAiRuntimeStatusKind } | null | undefined,
): boolean {
  return status ? READY_RUNTIME_STATUSES.has(status.status) : false;
}
