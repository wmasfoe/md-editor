/**
 * @file 更新状态的 E2E 注入缝（仅 `--mode e2e` 生效）
 * @module apps/desktop/app/updates/e2e-update-status
 *
 * 「标题栏有可用更新」的界面必须能被真实渲染验证，但验证不该联网、也不该依赖
 * 真实的 updater 插件（浏览器里 `isTauri()` 为假，自动检查直接被跳过，状态永远是 idle）。
 * 因此留一条显式的测试缝：E2E 运行时可以把状态机直接置成任意 `UpdateStatus`，
 * 组件照常从 `useAppUpdates` 读状态，走的仍是生产渲染路径。
 *
 * 边界：非 e2e 构建里 `readE2eUpdateStatusOverride()` 恒为 null、订阅恒为空操作，
 * 生产行为不受影响。
 */

import type { UpdateStatus } from "../settings/app-settings";

type UpdateStatusListener = () => void;

let override: UpdateStatus | null = null;
const listeners = new Set<UpdateStatusListener>();

/** 当前构建是否允许注入（只有 `vite --mode e2e` 为真）。 */
export function isE2eUpdateStatusSeamEnabled(): boolean {
  return import.meta.env.MODE === "e2e";
}

/** 读取注入的更新状态；未注入或非 e2e 构建返回 null。 */
export function readE2eUpdateStatusOverride(): UpdateStatus | null {
  return isE2eUpdateStatusSeamEnabled() ? override : null;
}

/**
 * 注入（或清除，传 null）更新状态。
 *
 * 只在 e2e 构建里生效；调用方负责给出与真实 updater 相同形状的 `UpdateStatus`。
 */
export function setE2eUpdateStatusOverride(next: UpdateStatus | null): void {
  if (!isE2eUpdateStatusSeamEnabled()) {
    return;
  }
  override = next;
  for (const listener of listeners) {
    listener();
  }
}

/** 订阅注入值变化；返回取消订阅函数。 */
export function subscribeE2eUpdateStatusOverride(listener: UpdateStatusListener): () => void {
  if (!isE2eUpdateStatusSeamEnabled()) {
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
