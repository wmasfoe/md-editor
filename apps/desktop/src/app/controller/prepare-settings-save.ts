import { resolveBackgroundDestinationChange } from "../settings/ai-destination-change";
import {
  normalizeAiSettings,
  normalizeEditorDisplaySettings,
  validateAssetsDirectory,
  type AppSettings,
} from "../settings/app-settings";
import { updateAiFeature } from "@md-editor/ai";
import type { SettingsDrafts } from "./useSettingsDrafts";
import { validateSettingsShortcuts } from "./settings-controller-helpers";

export async function prepareSettingsSave({
  draft,
  baseline,
  isCurrent,
  confirmDestination,
  pauseBackgroundProcessing,
  translate,
  checkPluginShortcuts,
  onValidationError,
}: {
  draft: SettingsDrafts;
  baseline: () => AppSettings;
  isCurrent: () => boolean;
  confirmDestination: (origin: string) => Promise<"confirm" | "secondary" | "cancel">;
  pauseBackgroundProcessing: () => void;
  translate: (key: string, options?: Record<string, unknown>) => string;
  checkPluginShortcuts: boolean;
  onValidationError: (message: string) => void;
}): Promise<AppSettings | undefined> {
  const assetsDirectory = validateAssetsDirectory(draft.assetsDirectoryDraft);
  if (!assetsDirectory) {
    onValidationError("图片资源目录必须是当前文档目录内的子目录，例如 assets 或 images/posts。");
    return undefined;
  }

  let ai = normalizeAiSettings(draft.aiSettingsDraft);
  const destinationChange = resolveBackgroundDestinationChange(baseline().ai, ai);
  if (destinationChange) {
    const choice = await confirmDestination(destinationChange.origin);
    if (!isCurrent() || choice === "cancel") return undefined;
    if (choice === "secondary") {
      ai = updateAiFeature(ai, "backgroundProcessing", false);
      pauseBackgroundProcessing();
    }
  }

  const shortcutValidation = await validateSettingsShortcuts(
    {
      saved: baseline().shortcuts,
      drafts: draft.shortcutDrafts,
      translate,
      translateWithOptions: translate,
    },
    checkPluginShortcuts,
  );
  if (!isCurrent()) return undefined;
  if (!shortcutValidation.ok) {
    onValidationError(shortcutValidation.message);
    return undefined;
  }
  return {
    shortcuts: shortcutValidation.shortcuts,
    assetsDirectory,
    editor: normalizeEditorDisplaySettings(draft.editorSettingsDraft),
    theme: draft.themeDraft,
    ai,
    update: draft.updateSettingsDraft,
    plugins: draft.pluginsDraft,
    language: draft.languageDraft,
    errorReporting: draft.errorReportingDraft,
    mcpBridge: draft.mcpBridgeDraft,
    // Dictation keeps the last authorized draft value while permission is pending.
    dictation: draft.dictationDraft,
    // The storage transaction preserves the on-disk pins even when this baseline is stale.
    commandPalette: baseline().commandPalette,
  };
}
