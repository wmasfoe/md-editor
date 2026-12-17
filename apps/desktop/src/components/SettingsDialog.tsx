import { useTranslation } from "@md-editor/i18n";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownTrayIcon,
  Cog6ToothIcon,
  CommandLineIcon,
  DocumentTextIcon,
  PuzzlePieceIcon,
  SparklesIcon,
  SunIcon,
} from "@heroicons/react/24/outline";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  SettingsShell,
  type SettingsTabItem,
  EditorSettingsPanel,
  AppearanceSettingsPanel,
  PluginSettingsPanel,
  ShortcutSettingsPanel,
  GeneralSettingsPanel,
} from "@md-editor/app-ui/settings";
import {
  keyboardShortcutLabel,
  shortcutKeyFromKeyboardEvent,
  type BuiltInThemeId,
} from "../app/settings/app-settings";
import { isComposingKeyboardEvent } from "../lib/keyboard";
import { useAppSettings } from "../app/settings-context";
import { useSettingsController } from "../app/controller/useSettingsController";
import { useToast } from "../app/controller/useToast";
import { EditorToast } from "../app/AppWindowChrome";
import { ExternalPluginSettings } from "./settings/ExternalPluginSettings";
import { AiSettingsPanel } from "./settings/AiSettingsPanel";
import { StyleLearningSettings } from "./settings/style-learning/StyleLearningSettings";
import { STANDARD_LOCAL_MODEL_ID } from "@md-editor/ai";
import { isLocalAiRuntimeReady } from "../app/ai/local-ai-runtime";
import {
  SETTINGS_TARGET_EVENT,
  consumeSettingsTarget,
  type SettingsTarget,
} from "../app/settings/settings-navigation";
import { listenToSettingsWindowShown } from "../desktop/settings-window";
import { UpdateSettingsPanel } from "./settings/UpdateSettingsPanel";
import { isVersionSkipped } from "../app/updates/presentation";
import { openExternalTarget } from "../desktop/link-service";
import { APP_CHANGELOG_URL, APP_RELEASES_URL } from "../lib/app-links";
import { openAboutWindowWithToast } from "../desktop/about-window";
import { APP_DISPLAY_NAME } from "../lib/app-name";
import { safeUnlisten } from "../desktop/safe-unlisten";

// 「本地 MCP 连接」是 AI 设置页内的一个独立小节：它不依赖 AI 提供商 / API key / 内置 AI 开关 /
// 联网状态，因此始终渲染；懒加载只为把它留在按需分包里（首屏预算不变）。
const McpBridgeSettings = lazy(() =>
  import("./settings/McpBridgeSettings").then((m) => ({ default: m.McpBridgeSettings })),
);

interface SettingsPageProps {
  // "main" = 主窗口内嵌降级，"settings-window" = 独立设置窗口
  readonly surface?: "main" | "settings-window";
  /**
   * 是否由设置骨架自绘顶部标题区。
   *
   * 默认为 false：桌面设置窗口的上方已经有窗口标题（原生标题栏 + macOS 自绘 `AppTitleBar`），
   * 再画一遍「设置」就是重复标题与 54px 占位。只有宿主没有可见标题时才传 true。
   */
  readonly showTitleHeader?: boolean;
  /** 内嵌设置页：安装已下载的更新并重启（由编辑器控制器完成未保存文档确认） */
  readonly onApplyUpdate?: () => void;
}

export function SettingsPage({
  surface = "main",
  showTitleHeader = false,
  onApplyUpdate,
}: SettingsPageProps) {
  const { settings, updateStatus, skipUpdateVersion, updatePromptState, lastCheckedAt } =
    useAppSettings();
  const { toast, showToast } = useToast();
  const ctrl = useSettingsController({ showToast, surface });
  const { closeSettings, hideSettingsWindowAfterRollback } = ctrl;
  const hideSettingsRef = useRef(hideSettingsWindowAfterRollback);
  hideSettingsRef.current = hideSettingsWindowAfterRollback;
  const [selectedTabIndex, setSelectedTabIndex] = useState(0);

  // settings-window：监听原生关闭按钮，回滚主题预览后再隐藏窗口以支持热复用。
  // 通过 ref 引用最新的 hideSettingsWindowAfterRollback，避免保存设置后重放监听与注销竞态引发 Issue #214
  useEffect(() => {
    if (surface !== "settings-window" || !isTauri()) return;
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        event.preventDefault();
        void hideSettingsRef.current().catch((error: unknown) => {
          console.warn("设置窗口关闭回滚失败", error);
        });
      })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((error: unknown) => {
        console.warn("设置窗口注册关闭监听失败", error);
      });
    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }, [surface]);

  useEffect(() => {
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        isComposingKeyboardEvent(event)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [closeSettings]);

  const { t } = useTranslation();

  const formattedShortcuts = useMemo(
    () =>
      settings.shortcuts.map((shortcut) => ({
        id: shortcut.id,
        commandId: shortcut.commandId,
        label: shortcut.label,
        key: keyboardShortcutLabel(shortcut.key),
        defaultKey: keyboardShortcutLabel(shortcut.defaultKey),
      })),
    [settings.shortcuts],
  );

  const tabs: readonly SettingsTabItem[] = useMemo(
    () => [
      {
        id: "editor",
        label: t("settings.tabs.editor"),
        icon: <DocumentTextIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <EditorSettingsPanel
            fontSize={{
              value: ctrl.editorSettingsDraft.wysiwygFontSize,
              onChange: (size) =>
                ctrl.setEditorSettingsDraft((prev) => ({ ...prev, wysiwygFontSize: size })),
            }}
            proseFont={{
              value: ctrl.editorSettingsDraft.proseFontFamily,
              onChange: (family) =>
                ctrl.setEditorSettingsDraft((prev) => ({ ...prev, proseFontFamily: family })),
            }}
            codeFont={{
              value: ctrl.editorSettingsDraft.codeFontFamily,
              onChange: (family) =>
                ctrl.setEditorSettingsDraft((prev) => ({ ...prev, codeFontFamily: family })),
            }}
            showLineNumbers={{
              checked: ctrl.editorSettingsDraft.showCodeBlockLineNumbers,
              onChange: (checked) =>
                ctrl.setEditorSettingsDraft((prev) => ({
                  ...prev,
                  showCodeBlockLineNumbers: checked,
                })),
            }}
            showInlineStyleMarkers={{
              checked: ctrl.editorSettingsDraft.showInlineStyleMarkers,
              onChange: (checked) =>
                ctrl.setEditorSettingsDraft((prev) => ({
                  ...prev,
                  showInlineStyleMarkers: checked,
                })),
            }}
            enableMarkdownLint={{
              checked: ctrl.editorSettingsDraft.enableMarkdownLint,
              onChange: (checked) =>
                ctrl.setEditorSettingsDraft((prev) => ({
                  ...prev,
                  enableMarkdownLint: checked,
                })),
            }}
            assetsDirectory={{
              value: ctrl.assetsDirectoryDraft,
              onChange: ctrl.setAssetsDirectoryDraft,
            }}
          />
        ),
      },
      {
        id: "appearance",
        label: t("settings.tabs.appearance"),
        icon: <SunIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <AppearanceSettingsPanel
            mode={ctrl.themeDraft.mode}
            onChangeMode={(mode) => ctrl.setThemeDraft((prev) => ({ ...prev, mode }))}
            builtInThemes={{
              lightTheme: ctrl.themeDraft.light.builtinTheme,
              darkTheme: ctrl.themeDraft.dark.builtinTheme,
              onChangeLightTheme: (theme) =>
                ctrl.setThemeDraft((prev) => ({
                  ...prev,
                  light:
                    theme === "custom"
                      ? { ...prev.light, source: "custom" }
                      : { ...prev.light, source: "builtin", builtinTheme: theme as BuiltInThemeId },
                })),
              onChangeDarkTheme: (theme) =>
                ctrl.setThemeDraft((prev) => ({
                  ...prev,
                  dark:
                    theme === "custom"
                      ? { ...prev.dark, source: "custom" }
                      : { ...prev.dark, source: "builtin", builtinTheme: theme as BuiltInThemeId },
                })),
            }}
            customCss={{
              isLightCustom:
                ctrl.themeDraft.light.source === "custom" ||
                ctrl.themeDraft.light.customCssPath !== null,
              isDarkCustom:
                ctrl.themeDraft.dark.source === "custom" ||
                ctrl.themeDraft.dark.customCssPath !== null,
              lightPath: ctrl.themeDraft.light.customCssPath,
              darkPath: ctrl.themeDraft.dark.customCssPath,
              onChoose: (scheme) => void ctrl.chooseThemeCss(scheme),
              onClear: (scheme) => ctrl.clearThemeCss(scheme),
            }}
          />
        ),
      },
      {
        id: "plugins",
        label: t("settings.tabs.plugins"),
        icon: <PuzzlePieceIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <PluginSettingsPanel plugins={ctrl.pluginsDraft} onTogglePlugin={ctrl.togglePluginDraft}>
            <ExternalPluginSettings />
          </PluginSettingsPanel>
        ),
      },
      {
        id: "ai",
        label: t("settings.tabs.ai"),
        icon: <SparklesIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <>
            <AiSettingsPanel
              aiSettingsDraft={ctrl.aiSettingsDraft}
              isLocalModelActionPending={ctrl.isLocalModelActionPending}
              allModelStatuses={ctrl.allModelStatuses}
              systemSpecs={ctrl.systemSpecs}
              isCheckingModelUpdates={ctrl.isCheckingModelUpdates}
              onChangeAiSettings={ctrl.setAiSettingsDraft}
              onDownloadLocalModel={ctrl.downloadLocalModel}
              onCancelLocalModelDownload={ctrl.cancelLocalModelDownload}
              onDeleteLocalModel={ctrl.deleteLocalModel}
              onCheckModelUpdates={ctrl.checkLocalModelUpdates}
              localAiRuntimeStatus={ctrl.localAiRuntimeStatus}
              isLocalRuntimeActionPending={ctrl.isLocalRuntimeActionPending}
              isCheckingRuntimeUpdate={ctrl.isCheckingRuntimeUpdate}
              onCheckLocalRuntimeUpdate={() => void ctrl.checkLocalRuntimeUpdate()}
              onDownloadLocalRuntime={() => void ctrl.downloadLocalRuntime()}
              onCancelLocalRuntimeDownload={() => void ctrl.cancelLocalRuntimeDownload()}
              onDeleteLocalRuntime={() => void ctrl.deleteLocalRuntime()}
            />
            {/* 本地 MCP 连接：与 AI 提供商/密钥/内置模型开关无关，任何 AI 配置下都可用 */}
            <Suspense fallback={null}>
              <McpBridgeSettings settings={ctrl.mcpBridgeDraft} onChange={ctrl.setMcpBridgeDraft} />
            </Suspense>
            <StyleLearningSettings
              aiSettingsDraft={ctrl.aiSettingsDraft}
              onChangeAiSettings={ctrl.setAiSettingsDraft}
              standardModelReady={
                ctrl.allModelStatuses[STANDARD_LOCAL_MODEL_ID]?.status === "available"
              }
              runtimeReady={
                ctrl.localAiRuntimeStatus
                  ? isLocalAiRuntimeReady(ctrl.localAiRuntimeStatus)
                  : undefined
              }
              onDownloadStandardModel={ctrl.downloadLocalModel}
            />
          </>
        ),
      },
      {
        id: "shortcuts",
        label: t("settings.tabs.shortcuts"),
        icon: <CommandLineIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <ShortcutSettingsPanel
            mode="editable"
            shortcuts={formattedShortcuts}
            shortcutDrafts={ctrl.shortcutDrafts}
            onCaptureShortcut={(id, event) => {
              event.preventDefault();
              event.stopPropagation();
              const nextKey = shortcutKeyFromKeyboardEvent(event);
              if (nextKey) {
                ctrl.captureShortcutDraft(id, nextKey);
              }
            }}
            onResetShortcut={ctrl.resetShortcutDraft}
          />
        ),
      },
      {
        id: "updates",
        label: t("settings.tabs.updates"),
        icon: <ArrowDownTrayIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <UpdateSettingsPanel
            updateStatus={updateStatus}
            isSkippedVersion={isVersionSkipped(updateStatus, updatePromptState)}
            updateSettingsDraft={ctrl.updateSettingsDraft}
            isCheckingForUpdates={updateStatus.state === "checking"}
            lastCheckedAt={lastCheckedAt}
            onChangeUpdateSettings={ctrl.setUpdateSettingsDraft}
            onCheckForUpdates={() => void ctrl.runUpdateCheck()}
            onInstallUpdate={() => void ctrl.installUpdate(onApplyUpdate)}
            onSkipVersion={() => void skipUpdateVersion()}
            onOpenChangelog={() => void openExternalTarget(APP_CHANGELOG_URL)}
            onOpenEnglishChangelog={() => void openExternalTarget(APP_RELEASES_URL)}
          />
        ),
      },
      {
        id: "general",
        label: t("settings.tabs.general"),
        icon: <Cog6ToothIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <GeneralSettingsPanel
            language={{
              value: ctrl.languageDraft,
              onChange: ctrl.setLanguageDraft,
            }}
            errorReporting={{
              enabled: ctrl.errorReportingDraft.enabled,
              onChange: (enabled) => ctrl.setErrorReportingDraft({ enabled }),
            }}
            about={{
              appName: APP_DISPLAY_NAME,
              onOpen: () => void openAboutWindowWithToast(showToast),
            }}
          />
        ),
      },
    ],
    [
      ctrl,
      formattedShortcuts,
      lastCheckedAt,
      onApplyUpdate,
      showToast,
      skipUpdateVersion,
      t,
      updatePromptState,
      updateStatus,
    ],
  );

  // 跨窗口跳转到「AI 设置 → 本地推理运行时」卡片
  const aiTabIndex = tabs.findIndex((tab) => tab.id === "ai");
  const applySettingsTarget = useCallback(
    (target: SettingsTarget | null) => {
      if (target !== "ai-runtime") return;
      if (aiTabIndex >= 0) setSelectedTabIndex(aiTabIndex);
      const scroll = () => {
        const card = document.getElementById("local-ai-runtime-card");
        if (card && typeof card.scrollIntoView === "function") {
          card.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => requestAnimationFrame(scroll));
      } else {
        globalThis.setTimeout?.(scroll, 0);
      }
    },
    [aiTabIndex],
  );
  useEffect(() => {
    applySettingsTarget(consumeSettingsTarget());
    const stopShown =
      surface === "settings-window"
        ? listenToSettingsWindowShown(() => applySettingsTarget(consumeSettingsTarget()))
        : undefined;
    let disposed = false;
    let unlisten: (() => void | Promise<void>) | undefined;
    if (isTauri()) {
      void listen<{ target?: string }>(SETTINGS_TARGET_EVENT, (event) => {
        if (event.payload?.target === "ai-runtime") {
          consumeSettingsTarget();
          applySettingsTarget("ai-runtime");
        }
      })
        .then((dispose) => {
          if (disposed) {
            safeUnlisten(dispose);
            return;
          }
          unlisten = dispose;
        })
        .catch((error: unknown) => {
          console.debug("[tauri] listen to settings target failed:", error);
        });
    }
    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
      stopShown?.();
    };
  }, [applySettingsTarget, surface]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* toast 只在独立设置窗口中显示，主窗口内嵌模式共用主窗口 toast */}
      {surface === "settings-window" ? <EditorToast toast={toast} /> : null}

      <SettingsShell
        variant="page"
        title={t("settings.title")}
        showTitleHeader={showTitleHeader}
        tabs={tabs}
        selectedTabIndex={selectedTabIndex}
        onSelectTab={setSelectedTabIndex}
        onClose={ctrl.closeSettings}
        onSave={() => void ctrl.saveSettings()}
        isSaving={ctrl.isSavingSettings}
        errorMessage={ctrl.settingsErrorMessage}
        cancelText={t("common.cancel")}
        saveText={t("common.save")}
        loadingText={t("common.loading")}
      />
    </div>
  );
}

export const SettingsDialog = SettingsPage;
