/**
 * @file dictation-settings.test.ts
 * @description 语音输入设置的持久化与规范化契约。
 *
 * 这里钉住的是「默认关闭」和「脏数据不得把听写意外打开」这两条硬边界：
 * `enabled: true` 意味着麦克风会在正文长按时打开，任何一次序列化把它读成 `true`
 * 都是隐私事故。语言则只接受两条受支持轨道，其余一律回落「跟随界面语言」。
 */
import { describe, expect, it } from "vitest";
import { en, ja, zh, zhHant } from "@md-editor/i18n";
import {
  createDefaultSettings,
  DEFAULT_DICTATION_SETTINGS,
  normalizeDictationSettings,
  normalizeSettings,
  resolveDictationLocale,
  toPersistedSettings,
} from "../../../src/app/settings/app-settings";

const locales = { zh, "zh-Hant": zhHant, en, ja } as const;

describe("normalizeDictationSettings", () => {
  it("defaults to off, following the interface language, and haptics on", () => {
    const defaults = { enabled: false, locale: null, hapticFeedback: true } as const;
    expect(DEFAULT_DICTATION_SETTINGS).toEqual(defaults);
    expect(normalizeDictationSettings(undefined)).toEqual(defaults);
    expect(normalizeDictationSettings(null)).toEqual(defaults);
    expect(normalizeDictationSettings({})).toEqual(defaults);
    expect(normalizeDictationSettings(true)).toEqual(defaults);
  });

  it("only accepts an explicit boolean true for enabling", () => {
    expect(normalizeDictationSettings({ enabled: true }).enabled).toBe(true);
    expect(normalizeDictationSettings({ enabled: "true" }).enabled).toBe(false);
    expect(normalizeDictationSettings({ enabled: 1 }).enabled).toBe(false);
  });

  it("defaults haptic feedback on for missing or non-boolean values", () => {
    expect(normalizeDictationSettings({ enabled: true }).hapticFeedback).toBe(true);
    expect(normalizeDictationSettings({ hapticFeedback: true }).hapticFeedback).toBe(true);
    expect(normalizeDictationSettings({ hapticFeedback: false }).hapticFeedback).toBe(false);
    expect(normalizeDictationSettings({ hapticFeedback: "false" }).hapticFeedback).toBe(true);
    expect(normalizeDictationSettings({ hapticFeedback: 0 }).hapticFeedback).toBe(true);
    expect(normalizeDictationSettings({ hapticFeedback: null }).hapticFeedback).toBe(true);
  });

  it("only accepts the two supported recognition tracks", () => {
    expect(normalizeDictationSettings({ locale: "zh-CN" }).locale).toBe("zh-CN");
    expect(normalizeDictationSettings({ locale: "en-US" }).locale).toBe("en-US");
    expect(normalizeDictationSettings({ locale: "fr-FR" }).locale).toBeNull();
    expect(normalizeDictationSettings({ locale: "zh" }).locale).toBeNull();
    expect(normalizeDictationSettings({ locale: 42 }).locale).toBeNull();
  });
});

describe("dictation settings round trip", () => {
  it("ships off with haptics on in the factory defaults", () => {
    expect(createDefaultSettings().dictation).toEqual({
      enabled: false,
      locale: null,
      hapticFeedback: true,
    });
  });

  it("persists and reloads an enabled configuration", () => {
    const settings = {
      ...createDefaultSettings(),
      dictation: { enabled: true, locale: "zh-CN" as const, hapticFeedback: true },
    };
    const persisted = toPersistedSettings(settings);
    expect(persisted.dictation).toEqual({
      enabled: true,
      locale: "zh-CN",
      hapticFeedback: true,
    });
    expect(normalizeSettings(persisted).dictation).toEqual({
      enabled: true,
      locale: "zh-CN",
      hapticFeedback: true,
    });
  });

  it("persists an explicit haptic opt-out through a round trip", () => {
    const settings = {
      ...createDefaultSettings(),
      dictation: { enabled: true, locale: "zh-CN" as const, hapticFeedback: false },
    };
    const persisted = toPersistedSettings(settings);
    expect(persisted.dictation).toEqual({
      enabled: true,
      locale: "zh-CN",
      hapticFeedback: false,
    });
    expect(normalizeSettings(persisted).dictation).toEqual({
      enabled: true,
      locale: "zh-CN",
      hapticFeedback: false,
    });
  });

  it("treats a legacy config without the dictation field as off with haptics defaulting on", () => {
    const legacy = { ...toPersistedSettings(createDefaultSettings()), dictation: undefined };
    expect(normalizeSettings(legacy).dictation).toEqual({
      enabled: false,
      locale: null,
      hapticFeedback: true,
    });
    // 旧配置只有 enabled/locale 时升级后默认开启触感。
    expect(normalizeSettings({ dictation: { enabled: true, locale: "zh-CN" } }).dictation).toEqual({
      enabled: true,
      locale: "zh-CN",
      hapticFeedback: true,
    });
  });

  it("keeps locale null (follow the interface language) through a round trip", () => {
    const settings = {
      ...createDefaultSettings(),
      dictation: { enabled: true, locale: null, hapticFeedback: true },
    };
    const persisted = toPersistedSettings(settings);
    expect(persisted.dictation).toEqual({
      enabled: true,
      locale: null,
      hapticFeedback: true,
    });
    expect(normalizeSettings(persisted).dictation).toEqual({
      enabled: true,
      locale: null,
      hapticFeedback: true,
    });
  });
});

describe("dictation locale resolution", () => {
  it("follows Chinese interfaces to zh-CN and others to en-US", () => {
    expect(resolveDictationLocale(null, "zh")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "zh-Hant")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "en")).toBe("en-US");
    expect(resolveDictationLocale(null, "ja")).toBe("en-US");
  });

  it("keeps an explicit choice regardless of the interface language", () => {
    expect(resolveDictationLocale("en-US", "zh")).toBe("en-US");
    expect(resolveDictationLocale("zh-CN", "ja")).toBe("zh-CN");
  });
});

describe("dictation copy", () => {
  it("has the settings card and title-bar copy in every locale", () => {
    for (const [name, locale] of Object.entries(locales)) {
      const dictation = locale.editor.dictation as Record<string, unknown>;
      for (const key of [
        "popoverTitle",
        "popoverSubtitle",
        "bodyLongPressLabel",
        "bodyLongPressDescription",
        "languageLabel",
        "hapticLabel",
        "hapticDescription",
        "allow",
        "retry",
        "titleBarActive",
        "openSettings",
        "openSystemSettings",
      ]) {
        expect(`${name}.${key}=${typeof dictation[key]}`).toBe(`${name}.${key}=string`);
      }
    }
  });

  it("no longer tells users to click a title-bar mic button or hold Space", () => {
    for (const [name, locale] of Object.entries(locales)) {
      const serialized = JSON.stringify(locale.editor.dictation);
      for (const retired of [
        "triggerLabel",
        "triggerRecordingLabel",
        "triggerHint",
        "hintHowToEnable",
      ]) {
        expect(`${name}.${retired}=${serialized.includes(retired)}`).toBe(
          `${name}.${retired}=false`,
        );
      }
      // 顶栏按钮与 Space 长按的引导文案必须彻底消失。
      expect(
        `${name}:mic-button-copy=${/麦克风按钮|麦克风重试|mic button|マイクボタン/u.test(serialized)}`,
      ).toBe(`${name}:mic-button-copy=false`);
      expect(/按住空格|hold Space|空白鍵|Space を長押し/u.test(serialized)).toBe(false);
    }
  });

  it("points permission errors at the settings card instead of the removed button", () => {
    const zhErrors = zh.editor.dictation.errors;
    expect(zhErrors.permissionRequired).toContain("设置");
    expect(zhErrors.microphoneDenied).toContain("设置");
    expect(zhErrors.speechDenied).toContain("设置");
    expect(en.editor.dictation.errors.microphoneDenied).toContain("Settings");
    expect(ja.editor.dictation.errors.microphoneDenied).toContain("設定");
  });

  it("points disabled on-device dictation to the system Keyboard Dictation setting", () => {
    const expected: Record<
      keyof typeof locales,
      { readonly permission: string; readonly error: string }
    > = {
      zh: {
        permission: "本机语音识别暂不可用。请在「系统设置 > 键盘 > 听写」中开启听写后重试。",
        error: "本机听写未开启 · 请在系统设置 > 键盘 > 听写中开启",
      },
      "zh-Hant": {
        permission: "本機語音辨識暫不可用。請在「系統設定 > 鍵盤 > 聽寫」中開啟聽寫後重試。",
        error: "本機聽寫未開啟 · 請在系統設定 > 鍵盤 > 聽寫中開啟",
      },
      en: {
        permission:
          "On-device speech recognition is unavailable. Turn on Dictation in System Settings > Keyboard > Dictation, then retry.",
        error:
          "On-device Dictation is unavailable · Turn on Dictation in System Settings > Keyboard > Dictation",
      },
      ja: {
        permission:
          "オンデバイス音声認識は利用できません。「システム設定 > キーボード > 音声入力」で音声入力をオンにしてから再試行してください。",
        error:
          "オンデバイス音声入力が利用できません · システム設定 > キーボード > 音声入力をオンにしてください",
      },
    };
    for (const [name, locale] of Object.entries(locales) as [
      keyof typeof locales,
      (typeof locales)[keyof typeof locales],
    ][]) {
      expect(locale.editor.dictation.permission.unavailable).toBe(expected[name].permission);
      expect(locale.editor.dictation.errors.unavailable).toBe(expected[name].error);
    }
  });

  it("has dedicated macOS 26+ resource and failure copy in every locale without Keyboard Dictation guidance", () => {
    for (const [name, locale] of Object.entries(locales)) {
      const permission = locale.editor.dictation.permission as Record<string, string>;
      const errors = locale.editor.dictation.errors as Record<string, string>;
      const resources = locale.editor.dictation.resources as Record<string, string>;
      for (const key of [
        "localeUnsupported",
        "resourcesRequired",
        "backendUnavailable",
        "noAudioDevice",
      ]) {
        expect(`${name}.permission.${key}=${typeof permission[key]}`).toBe(
          `${name}.permission.${key}=string`,
        );
        expect(`${name}.errors.${key}=${typeof errors[key]}`).toBe(`${name}.errors.${key}=string`);
        expect(permission[key].length).toBeGreaterThan(0);
      }
      expect(errors.resourceDownloadFailed.length).toBeGreaterThan(0);
      for (const key of ["waiting", "downloading", "progressAria", "failed", "timeout"]) {
        expect(`${name}.resources.${key}=${typeof resources[key]}`).toBe(
          `${name}.resources.${key}=string`,
        );
        expect(resources[key].length).toBeGreaterThan(0);
      }
      // New path copy must never tell users to turn on system Keyboard Dictation.
      for (const copy of [
        permission.localeUnsupported,
        permission.resourcesRequired,
        permission.backendUnavailable,
        permission.noAudioDevice,
        errors.localeUnsupported,
        errors.resourcesRequired,
        errors.backendUnavailable,
        errors.noAudioDevice,
        errors.resourceDownloadFailed,
        resources.failed,
      ]) {
        expect(copy).not.toMatch(
          /键盘 > 听写|鍵盤 > 聽寫|Keyboard > Dictation|キーボード > 音声入力/u,
        );
      }
    }
  });

  it("labels the macOS System Settings action in every locale", () => {
    expect(zh.editor.dictation.openSystemSettings).toBe("打开系统设置");
    expect(zhHant.editor.dictation.openSystemSettings).toBe("開啟系統設定");
    expect(en.editor.dictation.openSystemSettings).toBe("Open System Settings");
    expect(ja.editor.dictation.openSystemSettings).toBe("システム設定を開く");
  });

  it("describes the body long-press as the only trigger", () => {
    expect(zh.editor.dictation.permission.readyNotice).toContain("正文长按");
    expect(en.editor.dictation.permission.readyNotice).toContain("in the body");
  });
});
