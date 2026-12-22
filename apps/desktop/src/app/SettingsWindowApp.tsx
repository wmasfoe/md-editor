import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "@md-editor/i18n";
import { SettingsPage } from "../components/SettingsDialog";
import { AppTitleBar, EditorToast, isMacPlatform, type AppToast } from "./AppWindowChrome";
import { AppSettingsProvider, useAppSettings } from "./settings-context";
import { useToast } from "./controller/useToast";

export function SettingsWindowApp() {
  const { toast, showToast } = useToast();
  return (
    <AppSettingsProvider showToast={showToast} surface="settings-window">
      <SettingsWindowContent toast={toast} />
    </AppSettingsProvider>
  );
}

function SettingsWindowContent({ toast }: { readonly toast: AppToast | null }) {
  const { t } = useTranslation();
  const { hasLoadedSettings } = useAppSettings();
  const shouldShowOverlayTitleBar = isMacPlatform();

  useEffect(() => {
    const title = t("settings.title");
    // document.title 不会同步到原生窗口标题栏；Windows/Linux 的可见标题只来自窗口自身，
    // 所以跟随界面语言设一次（macOS 是 overlay + hidden title，设置也无副作用）。
    document.title = title;
    if (!isTauri()) return;
    void getCurrentWindow()
      .setTitle(title)
      .catch((error: unknown) => {
        console.warn("设置窗口标题同步失败", error);
      });
  }, [t]);

  const titleBar = (
    <AppTitleBar
      title={t("settings.title")}
      isVisible={shouldShowOverlayTitleBar}
      hasWindowControlsInset
      titleAlign="center"
    />
  );

  return (
    <main className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-[var(--theme-bg)]">
      {/* EditorToast 为 fixed z-80 浮层，置于光晕折射目标之外避免被 SVG 滤镜变形 */}
      <EditorToast toast={toast} />
      {hasLoadedSettings ? (
        <SettingsPage surface="settings-window" showTitleHeader={false} titleBar={titleBar} />
      ) : (
        // 设置尚未加载完成时保留标题栏，避免窗口首帧标题栏闪烁。
        titleBar
      )}
    </main>
  );
}
