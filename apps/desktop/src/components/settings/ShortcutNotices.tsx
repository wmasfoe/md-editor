import { settingsCardClassName, settingsRowClassName } from "@md-editor/app-ui/settings";
import { useTranslation } from "@md-editor/i18n";
import {
  findShortcutConflict,
  resolveDesktopShortcuts,
} from "../../app/settings/shortcuts/effective";
import {
  keyboardShortcutLabel,
  normalizeShortcutKey,
  type ShortcutSetting,
} from "../../app/settings/app-settings";

/** Explain current collisions and unavailable defaults without assuming why a key
 * was cleared. Recompute from the draft so resolving a collision clears the notice. */
export function ShortcutNotices({
  shortcuts,
  drafts,
}: {
  readonly shortcuts: readonly ShortcutSetting[];
  readonly drafts: Readonly<Record<string, string>>;
}) {
  const { t } = useTranslation();
  const current = shortcuts.map((item) => ({
    ...item,
    key: normalizeShortcutKey(drafts[item.id] ?? item.key) ?? "",
  }));
  const { candidates } = resolveDesktopShortcuts(current, []);
  const notices = current.flatMap((item) => {
    const key = item.key || item.defaultKey;
    const conflict = findShortcutConflict(candidates, { id: item.id, key });
    if (!conflict) return [];
    const text = t(
      item.key ? "settings.shortcuts.duplicateShortcut" : "settings.shortcuts.defaultUnavailable",
      {
        key: keyboardShortcutLabel(key),
        name: t(`commands.titles.${item.id}`, { defaultValue: item.label }),
        owner: t(`commands.titles.${conflict.id}`, { defaultValue: conflict.id }),
      },
    );
    return [
      <p
        className={`${settingsRowClassName} m-0 text-xs text-[var(--theme-text)] [overflow-wrap:anywhere]`}
        key={item.id}
      >
        {text}
      </p>,
    ];
  });
  return notices.length ? (
    <div role="status" data-testid="shortcut-notices" className={settingsCardClassName}>
      {notices}
    </div>
  ) : null;
}
