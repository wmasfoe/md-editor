import { useTranslation } from "@md-editor/i18n";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ConfirmActionDialog } from "@md-editor/app-ui";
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
  resolveThemeColorScheme,
  shortcutKeyFromKeyboardEvent,
  type BuiltInThemeId,
} from "../app/settings/app-settings";
import { useAppSettings } from "../app/settings-context";
import { useSettingsEscape } from "../app/controller/useSettingsEscape";
import { useSettingsController } from "../app/controller/useSettingsController";
import { useToast } from "../app/controller/useToast";
import { EditorToast } from "../app/AppWindowChrome";
import { ShortcutNotices } from "./settings/ShortcutNotices";
import { ExternalPluginSettings } from "./settings/ExternalPluginSettings";
import { useAiSettingsBeam } from "../app/ai/use-ai-settings-beam";
import { useAiBeamIdleMount } from "../app/ai/use-ai-beam-idle-mount";
import type { AiEngineToggleSource } from "../app/ai/ai-settings-beam-types";
import { UpdateSettingsPanel } from "./settings/UpdateSettingsPanel";
import { isVersionSkipped } from "../app/updates/presentation";
import { openExternalTarget } from "../desktop/link-service";
import { APP_CHANGELOG_URL, APP_RELEASES_URL } from "../lib/app-links";
import { openAboutWindowWithToast } from "../desktop/about-window";
import { APP_DISPLAY_NAME } from "../lib/app-name";
import { safeUnlisten } from "../desktop/safe-unlisten";
import { isDictationPlatformSupported } from "../dictation/platform";
import { createLazySettingsSurface } from "./settings/SettingsSurface";

// AI and MCP share one chunk because they are disclosed by the same tab.
const AiSettingsTab = createLazySettingsSurface(() =>
  import("./settings/AiSettingsPanel").then((module) => module.AiSettingsTab),
);

// 「语音输入」卡片只在 macOS 桌面端（或 e2e 桥启用）出现，因此整块按需加载：
// 其他平台既不渲染也不下载听写相关代码。
const DictationSettingsSection = lazy(() =>
  import("./settings/DictationSettingsSection").then((m) => ({
    default: m.DictationSettingsSection,
  })),
);
// 液态玻璃光晕组件按需加载，避免把 WebGL 着色器带进设置页首批 chunk。
const AiActivationBeamOverlay = lazy(() =>
  import("@md-editor/app-ui/ai-beam").then((m) => ({
    default: m.AiActivationBeamOverlay,
  })),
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
  /**
   * 宿主窗口顶部标题栏（主编辑窗口 40px / 独立设置窗 44px AppTitleBar）。
   *
   * 渲染在 `refractionTargetRef` 内部顶部，使光晕折射目标与光晕覆盖层均从窗口 y=0 开始，
   * 覆盖标题栏与内容区；独立设置窗与主窗口内嵌降级共用同一条布局。
   */
  readonly titleBar?: ReactNode;
}

export function SettingsPage({
  surface = "main",
  showTitleHeader = false,
  onApplyUpdate,
  titleBar,
}: SettingsPageProps) {
  const { settings, updateStatus, skipUpdateVersion, updatePromptState, lastCheckedAt } =
    useAppSettings();
  const { toast, showToast } = useToast();
  const ctrl = useSettingsController({ showToast, surface });
  const aiBeam = useAiSettingsBeam({ surface, themeMode: ctrl.themeDraft.mode });
  const showFullBeamOverlay = useAiBeamIdleMount(aiBeam.fullTrigger !== null);
  const beamTheme = resolveThemeColorScheme(ctrl.themeDraft.mode) === "dark" ? "dark" : "light";
  const { closeSettings, hideSettingsWindowAfterRollback, saveSettings } = ctrl;

  const cloudEnabled = ctrl.aiSettingsDraft.cloudEnabled;
  const localEnabled = ctrl.aiSettingsDraft.localModel.enabled;
  const { notifyEngineToggle, clearCardTriggers } = aiBeam;
  const { setCloudAiEnabled, setLocalAiEnabled } = ctrl;

  const handleToggleCloudAi = useCallback(
    (enabled: boolean, source: AiEngineToggleSource) => {
      const previousActiveCount = Number(cloudEnabled) + Number(localEnabled);
      const nextActiveCount = Number(enabled) + Number(localEnabled);
      notifyEngineToggle({
        engine: "cloud",
        enabled,
        previousActiveCount,
        nextActiveCount,
        source,
      });
      setCloudAiEnabled(enabled);
    },
    [cloudEnabled, localEnabled, notifyEngineToggle, setCloudAiEnabled],
  );

  const handleToggleLocalAi = useCallback(
    (enabled: boolean, source: AiEngineToggleSource) => {
      const previousActiveCount = Number(cloudEnabled) + Number(localEnabled);
      const nextActiveCount = Number(cloudEnabled) + Number(enabled);
      notifyEngineToggle({
        engine: "local",
        enabled,
        previousActiveCount,
        nextActiveCount,
        source,
      });
      setLocalAiEnabled(enabled);
    },
    [cloudEnabled, localEnabled, notifyEngineToggle, setLocalAiEnabled],
  );
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  const hideSettingsRef = useRef<() => Promise<void>>(async () => {});
  hideSettingsRef.current = async () => {
    clearCardTriggers();
    setScrollTarget(null);
    await hideSettingsWindowAfterRollback();
  };
  const [selectedTabIndex, setSelectedTabIndex] = useState(0);
  const handleSelectTab = useCallback(
    (index: number) => {
      clearCardTriggers();
      setScrollTarget(null);
      setSelectedTabIndex(index);
    },
    [clearCardTriggers],
  );
  const handleCloseSettings = useCallback(() => {
    clearCardTriggers();
    setScrollTarget(null);
    closeSettings();
  }, [clearCardTriggers, closeSettings]);
  const handleSaveSettings = useCallback(() => {
    clearCardTriggers();
    setScrollTarget(null);
    void saveSettings();
  }, [clearCardTriggers, saveSettings]);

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

  useSettingsEscape({
    hasPendingConfirmation: ctrl.pendingConfirmation !== null,
    resolvePendingConfirmation: ctrl.resolvePendingConfirmation,
    closeSettings: handleCloseSettings,
  });

  const { t } = useTranslation();
  const dictationSupported = isDictationPlatformSupported();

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
          >
            {dictationSupported ? (
              <Suspense fallback={null}>
                <DictationSettingsSection
                  settings={ctrl.dictationDraft}
                  onChange={ctrl.setDictationDraft}
                />
              </Suspense>
            ) : null}
          </EditorSettingsPanel>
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
          <AiSettingsTab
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
            isRuntimeAutoDownloading={ctrl.isRuntimeAutoDownloading}
            onCheckLocalRuntimeUpdate={() => void ctrl.checkLocalRuntimeUpdate()}
            onDownloadLocalRuntime={() => void ctrl.downloadLocalRuntime()}
            onCancelLocalRuntimeDownload={() => void ctrl.cancelLocalRuntimeDownload()}
            onDeleteLocalRuntime={() => void ctrl.deleteLocalRuntime()}
            onToggleCloudAi={handleToggleCloudAi}
            onToggleLocalAi={handleToggleLocalAi}
            cloudBeamTrigger={aiBeam.cloudTrigger}
            localBeamTrigger={aiBeam.localTrigger}
            beamCancelToken={aiBeam.cancelToken}
            onCloudBeamComplete={aiBeam.handleCloudComplete}
            onLocalBeamComplete={aiBeam.handleLocalComplete}
            beamTheme={beamTheme}
            localDataSummary={ctrl.localDataSummary}
            isClearingLocalData={ctrl.isClearingLocalData}
            onClearLocalData={ctrl.clearLocalData}
            mcp={{ settings: ctrl.mcpBridgeDraft, onChange: ctrl.setMcpBridgeDraft }}
          />
        ),
      },
      {
        id: "shortcuts",
        label: t("settings.tabs.shortcuts"),
        icon: <CommandLineIcon className="size-4 stroke-[1.5]" aria-hidden="true" />,
        panel: (
          <>
            <ShortcutNotices shortcuts={settings.shortcuts} drafts={ctrl.shortcutDrafts} />
            <ShortcutSettingsPanel
              mode="editable"
              shortcuts={formattedShortcuts}
              shortcutDrafts={ctrl.shortcutDrafts}
              onCaptureShortcut={(id, event) => {
                event.preventDefault();
                event.stopPropagation();
                // Backspace/Delete clears a binding; an empty draft is persisted as an explicit unbind.
                if (
                  (event.key === "Backspace" || event.key === "Delete") &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.altKey &&
                  !event.shiftKey
                ) {
                  ctrl.captureShortcutDraft(id, "");
                  return;
                }
                const nextKey = shortcutKeyFromKeyboardEvent(event);
                if (nextKey) {
                  ctrl.captureShortcutDraft(id, nextKey);
                }
              }}
              onResetShortcut={ctrl.resetShortcutDraft}
            />
          </>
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
      aiBeam,
      beamTheme,
      ctrl,
      dictationSupported,
      formattedShortcuts,
      settings.shortcuts,
      handleToggleCloudAi,
      handleToggleLocalAi,
      lastCheckedAt,
      onApplyUpdate,
      showToast,
      skipUpdateVersion,
      t,
      updatePromptState,
      updateStatus,
    ],
  );

  // 跨窗口跳转到指定设置卡片（AI 运行时 / 编辑器语音输入）。导航模块按需加载。
  // 用标签 id 而不是索引定位：标签顺序变化时跳转不会默默指向错误的页。
  const selectTarget = useEffectEvent((tabId: string, elementId: string) => {
    const index = tabs.findIndex((tab) => tab.id === tabId);
    if (index >= 0) {
      handleSelectTab(index);
      setScrollTarget(elementId);
    }
  });
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void import("../app/settings/settings-target-navigation")
      .then((module) => {
        if (disposed) return;
        stop = module.subscribeToSettingsTarget({
          surface,
          onSelectTarget: (tabId, elementId) => selectTarget(tabId, elementId),
        });
      })
      .catch((error: unknown) => {
        console.debug("[tauri] load settings target navigation failed:", error);
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [surface]);

  const { refractionTargetRef } = aiBeam;
  useEffect(() => {
    const root = refractionTargetRef.current;
    if (!scrollTarget || !root) return;

    // A cold panel (or a retry) may take longer than a fixed number of frames.
    const scroll = () => {
      const element = root.querySelector(`#${scrollTarget}`);
      if (!element) return;
      observer.disconnect();
      element.scrollIntoView({ block: "center", behavior: "smooth" });
      setScrollTarget(null);
    };
    const observer = new MutationObserver(scroll);
    observer.observe(root, { childList: true, subtree: true });
    scroll();
    return () => observer.disconnect();
  }, [refractionTargetRef, scrollTarget]);

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      {/* toast 只在独立设置窗口中显示，主窗口内嵌模式共用主窗口 toast */}
      {surface === "settings-window" ? <EditorToast toast={toast} /> : null}

      {/* 光晕折射目标从窗口 y=0 起覆盖标题栏与全部设置内容，避开 Toast 与确认对话框 */}
      <div
        ref={aiBeam.refractionTargetRef}
        data-ai-refraction-target=""
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {titleBar}
        <SettingsShell
          variant="page"
          title={t("settings.title")}
          showTitleHeader={showTitleHeader}
          tabs={tabs}
          selectedTabIndex={selectedTabIndex}
          onSelectTab={handleSelectTab}
          onClose={handleCloseSettings}
          onSave={handleSaveSettings}
          isSaving={ctrl.isSavingSettings}
          errorMessage={ctrl.settingsErrorMessage}
          cancelText={t("common.cancel")}
          saveText={t("common.save")}
          loadingText={t("common.loading")}
        />
      </div>

      {showFullBeamOverlay ? (
        <Suspense fallback={null}>
          <AiActivationBeamOverlay
            trigger={aiBeam.fullTrigger}
            cancelToken={aiBeam.cancelToken}
            theme={beamTheme}
            refractionTargetRef={aiBeam.refractionTargetRef}
            refractionMode={aiBeam.refractionMode ?? "rgb"}
            debugLabel={import.meta.env.DEV ? "settings" : undefined}
            onBackdropUpload={import.meta.env.DEV ? aiBeam.handleFullBackdropUpload : undefined}
            onContextLost={import.meta.env.DEV ? aiBeam.handleFullContextLost : undefined}
            onFirstFrame={import.meta.env.DEV ? aiBeam.handleFullFirstFrame : undefined}
            onPerfReport={import.meta.env.DEV ? aiBeam.handleFullPerfReport : undefined}
            onComplete={aiBeam.handleFullComplete}
          />
        </Suspense>
      ) : null}

      <ConfirmActionDialog
        confirmation={ctrl.pendingConfirmation}
        onResolve={ctrl.resolvePendingConfirmation}
      />
    </div>
  );
}

export const SettingsDialog = SettingsPage;
