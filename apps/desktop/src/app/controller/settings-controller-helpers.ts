/**
 * @file settings-controller-helpers.ts
 * @description 设置控制器内部的快捷键校验与取消错误识别。
 */

import { requestPluginStatus } from "../plugins/storage";
import { runtime } from "../runtime/editor-runtime";
import {
  findShortcutConflict,
  resolveDesktopShortcuts,
  type ShortcutOwner,
} from "../settings/shortcuts/effective";
import {
  keyboardShortcutLabel,
  normalizeShortcutKey,
  shortcutIdentity,
} from "../settings/app-settings";
import type { ShortcutSetting } from "../settings/app-settings";

export type ShortcutValidationResult =
  | { readonly ok: true; readonly shortcuts: ShortcutSetting[] }
  | { readonly ok: false; readonly message: string };

export function validateShortcutDrafts(input: {
  readonly otherKeys?: readonly ShortcutOwner[];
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
  // Check the final draft (so swaps and unbinds work) against the host's live
  // plugin snapshot. Existing collisions remain editable without blocking other saves.
  const { candidates } = resolveDesktopShortcuts(normalizedShortcuts, runtime.keymaps.list());
  const occupied = [...candidates, ...(input.otherKeys ?? [])];
  for (const [index, shortcut] of normalizedShortcuts.entries()) {
    if (shortcutIdentity(shortcut.key) === shortcutIdentity(saved[index]!.key)) continue;
    const conflict = findShortcutConflict(occupied, shortcut);
    if (!conflict) continue;
    const key = keyboardShortcutLabel(shortcut.key);
    const name = translate(`commands.titles.${shortcut.id}`, { defaultValue: shortcut.label });
    const owner = translate(`commands.titles.${conflict.id}`, { defaultValue: conflict.id });
    return {
      ok: false,
      message: translateWithOptions("settings.shortcuts.duplicateShortcut", {
        key,
        name,
        owner,
        defaultValue: `${name} · ${key} · ${owner}`,
      }),
    };
  }
  return { ok: true, shortcuts: normalizedShortcuts };
}

// Only the main window owns plugin registrations. A settings-only save must
// not depend on IPC when no new key is being claimed.
export async function validateSettingsShortcuts(
  input: Parameters<typeof validateShortcutDrafts>[0],
  remote: boolean,
): Promise<ShortcutValidationResult> {
  if (
    !remote ||
    !input.saved.some(({ id, key }) => {
      const draft = input.drafts[id];
      return draft?.trim() && shortcutIdentity(draft) !== shortcutIdentity(key);
    })
  )
    return validateShortcutDrafts(input);

  const status = await requestPluginStatus().catch(() => null);
  if (!status)
    return { ok: false, message: input.translate("pluginPreview.shortcutStatusUnavailable") };
  // Editable rows are replaced by drafts. The other window's old values must
  // not prevent releasing or swapping keys in a single save.
  const editable = new Set(input.saved.map(({ id }) => id));
  const otherKeys = status.occupiedKeys.filter(({ id }) => !editable.has(id));
  return validateShortcutDrafts({ ...input, otherKeys });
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
