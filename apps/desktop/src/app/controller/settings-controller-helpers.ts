/**
 * @file settings-controller-helpers.ts
 * @description 设置控制器内部的快捷键校验与取消错误识别纯函数。
 */

import { keyboardShortcutLabel, normalizeShortcutKey } from "../settings/app-settings";
import type { ShortcutSetting } from "../settings/app-settings";

export type ShortcutValidationResult =
  | { readonly ok: true; readonly shortcuts: ShortcutSetting[] }
  | { readonly ok: false; readonly message: string };

export function validateShortcutDrafts(input: {
  readonly saved: readonly ShortcutSetting[];
  readonly drafts: Readonly<Record<string, string>>;
  readonly translate: (key: string, options?: { defaultValue?: string }) => string;
  readonly translateWithOptions: (key: string, options?: Record<string, unknown>) => string;
}): ShortcutValidationResult {
  const { saved, drafts, translate, translateWithOptions } = input;
  const normalizedShortcuts: ShortcutSetting[] = [];
  for (const shortcut of saved) {
    const raw = drafts[shortcut.id] ?? shortcut.key;
    if (raw.trim() === "") {
      // 显式清空 = 解绑；保存/重载不能把它回退成默认键位。
      normalizedShortcuts.push({ ...shortcut, key: "" });
      continue;
    }
    const key = normalizeShortcutKey(raw);
    if (!key) {
      const localizedName = shortcut.commandId
        ? translate(`commands.titles.${shortcut.commandId}`, { defaultValue: shortcut.label })
        : shortcut.label;
      return {
        ok: false,
        message: translateWithOptions("settings.shortcuts.invalidShortcutFormat", {
          name: localizedName,
          defaultValue: `"${localizedName}"快捷键格式无效，请使用 Command+Shift+B 这类组合。`,
        }),
      };
    }
    normalizedShortcuts.push({ ...shortcut, key });
  }
  const duplicate = findDuplicateShortcut(
    normalizedShortcuts.map((s) => s.key).filter((key) => key !== ""),
  );
  if (duplicate) {
    return {
      ok: false,
      message: translateWithOptions("settings.shortcuts.duplicateShortcut", {
        key: keyboardShortcutLabel(duplicate),
        defaultValue: `快捷键 ${keyboardShortcutLabel(duplicate)} 被重复使用。`,
      }),
    };
  }
  return { ok: true, shortcuts: normalizedShortcuts };
}

export function createShortcutDrafts(
  shortcuts: readonly ShortcutSetting[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(shortcuts.map((s) => [s.id, keyboardShortcutLabel(s.key)]));
}

export function isLocalModelDownloadCancel(error: unknown): boolean {
  const message = "本地模型下载已取消。";
  return error instanceof Error ? error.message.includes(message) : String(error).includes(message);
}

function findDuplicateShortcut(shortcuts: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const key of shortcuts) {
    if (!key) continue;
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}
