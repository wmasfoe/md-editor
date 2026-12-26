import { useCallback, useRef, useState, type SetStateAction } from "react";
import type { AppSettings } from "../settings/app-settings";
import { createShortcutDrafts } from "./settings-controller-helpers";

function settingsDrafts(settings: AppSettings) {
  return {
    shortcutDrafts: createShortcutDrafts(settings.shortcuts),
    assetsDirectoryDraft: settings.assetsDirectory,
    editorSettingsDraft: settings.editor,
    themeDraft: settings.theme,
    aiSettingsDraft: settings.ai,
    updateSettingsDraft: settings.update,
    pluginsDraft: settings.plugins,
    mcpBridgeDraft: settings.mcpBridge,
    dictationDraft: settings.dictation,
    languageDraft: settings.language,
    errorReportingDraft: settings.errorReporting,
  };
}

export type SettingsDrafts = ReturnType<typeof settingsDrafts>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type DraftChanges = Map<string, true | DraftChanges>;

function recordChange(changes: DraftChanges, key: string, before: unknown, after: unknown) {
  const previous = changes.get(key);
  if (previous === true || Object.is(before, after)) return;
  if (!isRecord(before) || !isRecord(after)) {
    changes.set(key, true);
    return;
  }
  const nested = previous ?? new Map();
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    recordChange(nested, field, before[field], after[field]);
  }
  if (nested.size) changes.set(key, nested);
}

/** Replay fields edited during this reopen, including edits that return to an earlier value. */
function mergeDraft<T>(changes: DraftChanges, edited: T, persisted: T): T {
  if (!isRecord(edited) || !isRecord(persisted)) return edited;

  const result = { ...persisted };
  let changed = false;
  for (const [key, change] of changes) {
    const merged = change === true ? edited[key] : mergeDraft(change, edited[key], persisted[key]);
    if (Object.is(merged, persisted[key])) continue;
    if (Object.hasOwn(edited, key)) {
      Object.defineProperty(result, key, {
        value: merged,
        configurable: true,
        enumerable: true,
        writable: true,
      });
    } else {
      delete result[key];
    }
    changed = true;
  }
  return changed ? (result as T) : persisted;
}

export function useSettingsDrafts(initial: AppSettings) {
  const [drafts, setDrafts] = useState(() => settingsDrafts(initial));
  const draftRef = useRef(drafts);
  const reopenChanges = useRef<DraftChanges | null>(null);
  const beginReopenEdits = useCallback(() => {
    reopenChanges.current = new Map();
  }, []);
  const discardReopenEdits = useCallback(() => {
    reopenChanges.current = null;
  }, []);
  const replace = useCallback((next: SettingsDrafts) => {
    draftRef.current = next;
    setDrafts(next);
  }, []);
  const [setters] = useState(() => {
    const field =
      <Key extends keyof SettingsDrafts>(key: Key) =>
      (update: SetStateAction<SettingsDrafts[Key]>) => {
        const current = draftRef.current;
        const next = typeof update === "function" ? update(current[key]) : update;
        if (Object.is(current[key], next)) return;
        if (reopenChanges.current) recordChange(reopenChanges.current, key, current[key], next);
        replace({ ...current, [key]: next });
      };

    return {
      setShortcutDrafts: field("shortcutDrafts"),
      setAssetsDirectoryDraft: field("assetsDirectoryDraft"),
      setEditorSettingsDraft: field("editorSettingsDraft"),
      setThemeDraft: field("themeDraft"),
      setAiSettingsDraft: field("aiSettingsDraft"),
      setUpdateSettingsDraft: field("updateSettingsDraft"),
      setPluginsDraft: field("pluginsDraft"),
      setMcpBridgeDraft: field("mcpBridgeDraft"),
      setDictationDraft: field("dictationDraft"),
      setLanguageDraft: field("languageDraft"),
      setErrorReportingDraft: field("errorReportingDraft"),
    };
  });
  const hydrate = useCallback(
    (settings: AppSettings, keepReopenEdits: boolean) => {
      const persisted = settingsDrafts(settings);
      const changes = reopenChanges.current;
      reopenChanges.current = null;
      const next =
        keepReopenEdits && changes ? mergeDraft(changes, draftRef.current, persisted) : persisted;
      replace(next);
      return next;
    },
    [replace],
  );

  return { drafts, draftRef, setters, hydrate, beginReopenEdits, discardReopenEdits };
}
