/**
 * @fileoverview 语音输入（macOS 听写）设置模型。
 *
 * 听写是**显式 opt-in**：默认关闭。开启语义由设置页「编辑器 → 语音输入」卡片负责
 * （先取得系统麦克风/语音识别授权，成功后才写入 `enabled: true`），因此这里的
 * `enabled` 一旦为真就代表「已授权且用户要求启用」，运行宿主据此决定是否挂载。
 *
 * `locale` 存显式选择；`null` 表示跟随当前界面语言（zh* → zh-CN，其余 → en-US），
 * 这样界面语言变化时听写语言会自然跟随，而用户手动选过之后就不再被改写。
 */

/** 听写语言：与 macOS `SFSpeechRecognizer` 的两条受支持轨道一一对应。 */
export type AppDictationLocale = "zh-CN" | "en-US";

export interface AppDictationSettings {
  readonly enabled: boolean;
  /** 显式选择的语言；null 跟随当前界面语言（zh → zh-CN，其余 → en-US）。 */
  readonly locale: AppDictationLocale | null;
  /** 听写开始或被打断时的触控板震感；默认开启，跟随系统触控板触感设置。 */
  readonly hapticFeedback: boolean;
}

export const DEFAULT_DICTATION_SETTINGS: AppDictationSettings = Object.freeze({
  enabled: false,
  locale: null,
  hapticFeedback: true,
});

export function isAppDictationLocale(value: unknown): value is AppDictationLocale {
  return value === "zh-CN" || value === "en-US";
}

/**
 * 容忍旧配置 / 部分写入 / 非布尔值：任何一个字段无法表达成合法值时就回落默认，
 * 绝不让脏数据把听写意外打开。
 */
export function normalizeDictationSettings(input: unknown): AppDictationSettings {
  if (typeof input !== "object" || input === null) {
    return DEFAULT_DICTATION_SETTINGS;
  }
  const value = input as {
    readonly enabled?: unknown;
    readonly locale?: unknown;
    readonly hapticFeedback?: unknown;
  };
  return {
    enabled: value.enabled === true,
    locale: isAppDictationLocale(value.locale) ? value.locale : null,
    // 旧配置没有该字段时默认开启；非布尔脏数据也回落默认，不得把触感意外静默关掉。
    hapticFeedback: typeof value.hapticFeedback === "boolean" ? value.hapticFeedback : true,
  };
}

/**
 * 解析实际使用的听写语言：显式选择优先，否则跟随界面语言。
 *
 * 与设置模型放在一起，让「设置页显示的语言」和「运行宿主真正请求的语言」
 * 共用同一份规则，不会出现两处各自推断。
 */
export function resolveDictationLocale(
  preference: AppDictationLocale | null,
  uiLocale: string,
): AppDictationLocale {
  if (preference !== null) return preference;
  return uiLocale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}
