/**
 * @file settings-save-surface.ts
 * @description 保存设置后关闭对应设置界面（主窗口内嵌 / 独立设置窗口）的共享逻辑。
 */

export type SettingsSurface = "main" | "settings-window";

export async function closeSettingsSurfaceAfterSave({
  surface,
  closeEmbeddedSettings,
  closeSettingsWindow,
  showSavedToast,
}: {
  readonly surface: SettingsSurface;
  readonly closeEmbeddedSettings: () => void;
  readonly closeSettingsWindow: () => Promise<boolean>;
  readonly showSavedToast: () => void;
}): Promise<void> {
  if (surface === "main") {
    closeEmbeddedSettings();
    return;
  }
  const didClose = await closeSettingsWindow();
  if (!didClose) showSavedToast();
}
