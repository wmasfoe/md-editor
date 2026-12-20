/**
 * @fileoverview 听写语言解析规则（唯一实现）。
 *
 * 设置页显示的语言、运行宿主请求的语言、控制器内部使用的语言必须是同一个答案，
 * 因此规则只放在这里一处：显式选择优先，否则跟随界面语言（zh* → zh-CN，其余 → en-US）。
 */
import type { DictationLocale } from "./types.ts";

export function isDictationLocale(value: unknown): value is DictationLocale {
  return value === "zh-CN" || value === "en-US";
}

export function resolveDictationLocale(
  preference: DictationLocale | null,
  uiLocale: string,
): DictationLocale {
  if (preference !== null) return preference;
  return uiLocale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}
