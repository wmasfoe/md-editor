/**
 * @file backdrop-store.ts
 * @description 模块私有单槽快照底图存储：让 3MB 级 `Uint8Array` 像素彻底绕开 React state/props，
 * 避免 React 19 开发态性能追踪遍历字节索引及同步序列化 `performance.measure` detail。
 */

import { isValidBeamBackdrop, type AiActivationBeamBackdrop } from "./beam-geometry";

let tokenSequence = 0;
const backdropByToken = new Map<string, AiActivationBeamBackdrop>();
const activeTokenBySlot = new Map<string, string>();
const slotByToken = new Map<string, string>();

/**
 * 存入一帧有效的 GPU 底图快照并返回轻量字符串 token。
 *
 * 同一 `slotKey`（如 `"main"` / `"settings"`）存入新槽前会自动清理未消费的旧槽，防止内存泄漏。
 */
export function storeBeamBackdrop(
  backdrop: AiActivationBeamBackdrop | null | undefined,
  slotKey = "default",
): string | null {
  if (!isValidBeamBackdrop(backdrop)) return null;

  const previousToken = activeTokenBySlot.get(slotKey);
  if (previousToken) {
    releaseBeamBackdrop(previousToken);
  }

  tokenSequence += 1;
  const token = `ai-beam-backdrop:${slotKey}:${tokenSequence}`;
  backdropByToken.set(token, backdrop);
  activeTokenBySlot.set(slotKey, token);
  slotByToken.set(token, slotKey);
  return token;
}

/**
 * 取出并立即从 store 删除对应底图快照（一次性消费，防止 JS 侧长期持有大缓冲）。
 */
export function takeBeamBackdrop(
  token: string | null | undefined,
): AiActivationBeamBackdrop | null {
  if (!token) return null;
  const backdrop = backdropByToken.get(token) ?? null;
  releaseBeamBackdrop(token);
  return backdrop;
}

/**
 * 释放尚未被消费的底图快照引用（用于取消、被新触发覆盖或卸载清理）。
 */
export function releaseBeamBackdrop(token: string | null | undefined): void {
  if (!token) return;
  backdropByToken.delete(token);
  const slotKey = slotByToken.get(token);
  if (slotKey !== undefined) {
    slotByToken.delete(token);
    if (activeTokenBySlot.get(slotKey) === token) {
      activeTokenBySlot.delete(slotKey);
    }
  }
}

/** 清空全部暂存底图（仅用于测试清理）。 */
export function clearAllBeamBackdropsForTests(): void {
  backdropByToken.clear();
  activeTokenBySlot.clear();
  slotByToken.clear();
}
