/**
 * @fileoverview 命令面板固定命令列表的规范化与纯函数变换
 */

import { DEFAULT_COMMAND_PALETTE_SETTINGS } from "./defaults.ts";
import type { AppCommandPaletteSettings, CommandPinChange } from "./types.ts";

/**
 * 规范化固定命令 ID 列表：只保留非空字符串并保持首次出现的顺序去重。
 *
 * 持久化数据可能被外部写坏（非数组、混入数字/对象、重复 ID、空白 ID），
 * 这里全部静默丢弃并回落到可用子集，绝不因脏数据抛错或改写其余命令。
 * 不会过滤当前注册表里不存在的 ID —— 插件卸载重装后固定状态必须恢复。
 */
export function normalizePinnedCommandIds(input: unknown): readonly string[] {
  if (!Array.isArray(input)) {
    return DEFAULT_COMMAND_PALETTE_SETTINGS.pinnedCommandIds;
  }
  const seen = new Set<string>();
  const pinned: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    pinned.push(id);
  }
  return pinned;
}

/**
 * 规范化命令面板设置对象，容忍损坏或旧版本数据。
 */
export function normalizeCommandPaletteSettings(input: unknown): AppCommandPaletteSettings {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return DEFAULT_COMMAND_PALETTE_SETTINGS;
  }
  const pinnedCommandIds = normalizePinnedCommandIds(
    (input as { readonly pinnedCommandIds?: unknown }).pinnedCommandIds,
  );
  return pinnedCommandIds.length === 0 ? DEFAULT_COMMAND_PALETTE_SETTINGS : { pinnedCommandIds };
}

/**
 * 对已规范化的 ID 应用目标状态，重复固定命令不会改变它的位置。
 */
export function applyCommandPin(
  ids: readonly string[],
  { commandId, pinned }: CommandPinChange,
): readonly string[] {
  if (ids.includes(commandId) === pinned) return ids;
  return pinned ? [...ids, commandId] : ids.filter((id) => id !== commandId);
}
