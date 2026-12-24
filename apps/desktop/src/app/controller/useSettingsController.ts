import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  updateAiFeature,
  updateCloudAiEnabled,
  updateLocalAiEnabled,
  type AiSettings,
} from "@md-editor/ai";
import {
  cancelLocalAiModelDownload,
  checkLocalAiModelsRemoteUpdate,
  deleteLocalAiModel,
  downloadLocalAiModel,
  listenToLocalAiModelProgress,
  readSystemSpecs,
  type SystemSpecs,
} from "../ai/local-ai-model";
import { resolveBackgroundDestinationChange } from "../settings/ai-destination-change";
import { persistLocalAiDataClearedPatch } from "./settings-local-data-persistence";
import { useSettingsLocalData, type LocalAiDataCleanupProgress } from "./useSettingsLocalData";
import { useSettingsLocalRuntime } from "./useSettingsLocalRuntime";
import { useSettingsModelStatuses } from "./useSettingsModelStatuses";
import { useSettingsConfirmation } from "./useSettingsConfirmation";
import {
  createShortcutDrafts,
  isLocalModelDownloadCancel,
  validateShortcutDrafts,
} from "./settings-controller-helpers";
import { closeSettingsSurfaceAfterSave, type SettingsSurface } from "./settings-save-surface";

export { closeSettingsSurfaceAfterSave };

import {
  hideCurrentSettingsWindow,
  listenToSettingsWindowShown,
  revealCurrentSettingsWindow,
  syncNativeWindowTheme,
} from "../../desktop/settings-window";
import { sendUpdateCommand } from "../updates/update-bridge";
import {
  createAppThemePreviewSession,
  createAppEditorPreviewSession,
  keyboardShortcutLabel,
  loadAppSettings,
  listenToAppSettingsChanged,
  normalizeAiSettings,
  normalizeEditorDisplaySettings,
  publishAppLanguagePreview,
  saveAppSettings,
  validateAssetsDirectory,
  type AppDictationSettings,
  type AppSettings,
  type EditorDisplaySettings,
  type AppThemeSettings,
  type AppUpdateSettings,
  type McpBridgeSettings,
  type PluginSettings,
} from "../settings/app-settings";
import {
  applyCustomThemeCss,
  applyThemeBeforeWindowReveal,
  pickThemeCssFile,
  rememberThemeCssFile,
} from "../settings/theme-css";
import { formatActionError } from "@md-editor/app-ui";
import { setOperationSoundEnabled } from "@md-editor/app-ui/sound";
import { changeLanguage, useTranslation } from "@md-editor/i18n";
import { publishOperationSoundPreview } from "../settings/operation-sound-preview";
import { publishActivationHapticPreview } from "../settings/activation-haptic-preview";
import { setActivationHapticEnabled } from "../haptic/activation-haptic";
import { useAppSettings } from "../settings-context";

interface UseSettingsControllerOptions {
  readonly showToast: (message: string | null) => void;
  readonly surface?: SettingsSurface;
}

export function useSettingsController({
  showToast,
  surface = "main",
}: UseSettingsControllerOptions) {
  const {
    settings: loadedSettings,
    hasLoadedSettings,
    updateStatus,
    closeSettings: closeEmbedded,
    checkForUpdate,
    downloadUpdate,
  } = useAppSettings();
  const { t } = useTranslation();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const translateRef = useRef<(key: string) => string>(() => "");
  translateRef.current = (key) => (t as unknown as (key: string) => string)(key);
  const translateWithOptionsRef = useRef<
    (key: string, options?: Record<string, unknown>) => string
  >(() => "");
  translateWithOptionsRef.current = (key, options) =>
    (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options);

  // 草稿状态：用已加载设置初始化，对齐 loadedSettings 变化
  const [shortcutDrafts, setShortcutDrafts] = useState<Readonly<Record<string, string>>>(() =>
    createShortcutDrafts(loadedSettings.shortcuts),
  );
  const [assetsDirectoryDraft, setAssetsDirectoryDraft] = useState(loadedSettings.assetsDirectory);
  const [editorSettingsDraft, setEditorSettingsDraft] = useState<EditorDisplaySettings>(
    loadedSettings.editor,
  );
  const [themeDraft, setThemeDraft] = useState<AppThemeSettings>(loadedSettings.theme);
  const [aiSettingsDraft, setAiSettingsDraftState] = useState<AiSettings>(() => loadedSettings.ai);
  const aiSettingsDraftRef = useRef(aiSettingsDraft);
  const setAiSettingsDraft = useCallback(
    (value: AiSettings | ((current: AiSettings) => AiSettings)) => {
      const next =
        typeof value === "function"
          ? (value as (current: AiSettings) => AiSettings)(aiSettingsDraftRef.current)
          : value;
      aiSettingsDraftRef.current = next;
      setAiSettingsDraftState(next);
    },
    [],
  );
  const [updateSettingsDraft, setUpdateSettingsDraft] = useState<AppUpdateSettings>(
    loadedSettings.update,
  );
  const [pluginsDraft, setPluginsDraft] = useState<PluginSettings>(loadedSettings.plugins);
  const [mcpBridgeDraft, setMcpBridgeDraft] = useState<McpBridgeSettings>(loadedSettings.mcpBridge);
  const [dictationDraft, setDictationDraft] = useState<AppDictationSettings>(
    loadedSettings.dictation,
  );
  const [languageDraft, setLanguageDraft] = useState<AppSettings["language"]>(
    loadedSettings.language,
  );
  const [errorReportingDraft, setErrorReportingDraft] = useState(loadedSettings.errorReporting);
  const [operationSoundDraft, setOperationSoundDraftState] = useState(
    loadedSettings.operationSoundEnabled,
  );
  const setOperationSoundDraft = useCallback((enabled: boolean) => {
    const next = enabled === true;
    setOperationSoundDraftState(next);
    // 草稿拨动立即生效并跨窗同步：关闭时所有窗口停尾音并清空待播。
    publishOperationSoundPreview(next);
  }, []);
  const [activationHapticDraft, setActivationHapticDraftState] = useState(
    loadedSettings.activationHapticEnabled,
  );
  const setActivationHapticDraft = useCallback((enabled: boolean) => {
    const next = enabled === true;
    setActivationHapticDraftState(next);
    // 只同步开关预览，不触发任何原生触感；取消时回滚到已持久化值。
    publishActivationHapticPreview(next);
  }, []);
  const [settingsErrorMessage, setSettingsErrorMessage] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isLocalModelActionPending, setIsLocalModelActionPending] = useState(false);
  const [systemSpecs, setSystemSpecs] = useState<SystemSpecs | null>(null);
  const [isCheckingModelUpdates, setIsCheckingModelUpdates] = useState(false);
  const {
    pendingConfirmation,
    requestConfirmation,
    resolvePendingConfirmation,
    cancelPendingConfirmation,
  } = useSettingsConfirmation({ onCancel: () => setIsSavingSettings(false) });
  const hasInitialized = useRef(false);
  // 热复用：原生侧只负责「通知 + 兜底」，窗口何时可见由前端的 reveal 决定；
  // 每次 settings-window-shown 事件推进一个请求号，layout effect 据此重新承担一次 reveal。
  const [revealRequestId, setRevealRequestId] = useState(0);
  // -1 表示「尚未有 layout effect 承担过 reveal」，首次挂载（冷建）即为待 reveal 状态。
  const settledRevealRequestId = useRef(-1);
  const suppressedThemeDraftRef = useRef<AppThemeSettings | null>(null);
  const suppressedEditorDraftRef = useRef<EditorDisplaySettings | null>(null);
  const latestPersistedSettingsRef = useRef(loadedSettings);
  useEffect(() => {
    latestPersistedSettingsRef.current = loadedSettings;
  }, [loadedSettings]);
  const [themePreviewSession] = useState(() => createAppThemePreviewSession());
  const [editorPreviewSession] = useState(() => createAppEditorPreviewSession());

  const localRuntime = useSettingsLocalRuntime({
    showToast: (message) => showToastRef.current(message),
    translate: (key) => translateRef.current(key),
    isLocalAiEnabled: () => aiSettingsDraftRef.current.localModel.enabled,
  });
  const {
    status: localAiRuntimeStatus,
    isActionPending: isLocalRuntimeActionPending,
    isCheckingUpdate: isCheckingRuntimeUpdate,
    draftRuntimeJobId,
    isRuntimeAutoDownloading,
    refreshStatus: refreshLocalRuntimeStatus,
    checkUpdate: checkLocalRuntimeUpdate,
    download: downloadLocalRuntime,
    cancelDownload: cancelLocalRuntimeDownload,
    deleteRuntime: deleteLocalRuntime,
    deleteRuntimeSilent: deleteLocalRuntimeSilent,
    resetDraftSession: resetRuntimeDraftSession,
    noteLocalAiEnabledChanged,
    cancelDraftOwnedRuntimeDownload,
    releaseDraftOwnership,
  } = localRuntime;

  const {
    allModelStatuses,
    applyLocalModelStatus,
    applyModelStatusList,
    refreshAllModelStatuses,
    applyDiskStatusToDraft,
  } = useSettingsModelStatuses({ setAiSettingsDraft });

  useEffect(() => {
    let cancelled = false;
    void readSystemSpecs().then((specs) => {
      if (!cancelled && specs) setSystemSpecs(specs);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const syncDrafts = useCallback(
    (next: AppSettings) => {
      suppressedThemeDraftRef.current = next.theme;
      suppressedEditorDraftRef.current = next.editor;
      resetRuntimeDraftSession();
      setShortcutDrafts(createShortcutDrafts(next.shortcuts));
      setAssetsDirectoryDraft(next.assetsDirectory);
      setEditorSettingsDraft(next.editor);
      setThemeDraft(next.theme);
      setAiSettingsDraft(applyDiskStatusToDraft(next.ai));
      setUpdateSettingsDraft(next.update);
      setPluginsDraft(next.plugins);
      setMcpBridgeDraft(next.mcpBridge);
      setDictationDraft(next.dictation);
      setLanguageDraft(next.language);
      setErrorReportingDraft(next.errorReporting);
      setOperationSoundDraftState(next.operationSoundEnabled);
      setOperationSoundEnabled(next.operationSoundEnabled);
      setActivationHapticDraftState(next.activationHapticEnabled);
      setActivationHapticEnabled(next.activationHapticEnabled);
    },
    [applyDiskStatusToDraft, resetRuntimeDraftSession, setAiSettingsDraft],
  );

  const togglePluginDraft = useCallback((pluginId: string, enabled: boolean) => {
    setPluginsDraft((current) => ({
      ...current,
      enabled: {
        ...current.enabled,
        [pluginId]: enabled,
      },
    }));
  }, []);

  // 设置窗口首次挂载时对齐草稿（主窗口内嵌模式每次打开时调用 syncDrafts）
  useEffect(() => {
    if (!hasLoadedSettings) return;
    if (!hasInitialized.current) {
      hasInitialized.current = true;
      syncDrafts(loadedSettings);
    }
  }, [hasLoadedSettings, loadedSettings, syncDrafts]);

  // 跨窗口同步：settings-window 保存后，主窗口收到广播并对齐草稿。
  // 本地数据清理的最小化落盘广播与本窗口最新持久化基线一致时跳过，避免清空未保存草稿。
  useEffect(() => {
    if (surface !== "main") return;
    return listenToAppSettingsChanged((next) => {
      if (JSON.stringify(next) === JSON.stringify(latestPersistedSettingsRef.current)) return;
      latestPersistedSettingsRef.current = next;
      syncDrafts(next);
    });
  }, [surface, syncDrafts]);

  // 热复用同步：隐藏的设置窗口再次显示时异步重新读取持久化设置，确保草稿与磁盘状态一致。
  useEffect(() => {
    if (surface !== "settings-window") return;
    let disposed = false;
    const stopListening = listenToSettingsWindowShown(() => {
      void loadAppSettings()
        .then((latest) => {
          if (disposed) return;
          latestPersistedSettingsRef.current = latest;
          syncDrafts(latest);
          setSettingsErrorMessage(null);
          void changeLanguage(latest.language);
          // 原生侧不再先行 show：读盘并重算草稿后推进 reveal 请求，由下方 layout effect
          // 在「应用主题 CSS → 两帧合成提交」之后调用 revealCurrentSettingsWindow()。
          setRevealRequestId((current) => current + 1);
        })
        .catch((error: unknown) => {
          if (!disposed) {
            setSettingsErrorMessage(formatActionError(error, "设置读取失败。"));
          }
        });
    });
    return () => {
      disposed = true;
      stopListening?.();
    };
  }, [surface, syncDrafts]);

  /** 清理后只把本地模型清理结果补丁到磁盘已保存设置，绝不落盘其他未保存草稿字段。 */
  const persistLocalDataCleared = useCallback(
    (progress?: LocalAiDataCleanupProgress) =>
      persistLocalAiDataClearedPatch({
        loadAppSettings,
        saveAppSettings,
        setBaseline: (settings) => {
          latestPersistedSettingsRef.current = settings;
        },
        progress,
      }).then(() => undefined),
    [],
  );

  const localData = useSettingsLocalData({
    runtimeStatus: localAiRuntimeStatus,
    allModelStatuses,
    draftLocalModel: aiSettingsDraft.localModel,
    refreshRuntimeStatus: refreshLocalRuntimeStatus,
    refreshModelStatuses: refreshAllModelStatuses,
    persistLocalDataCleared,
    deleteRuntimeSilent: deleteLocalRuntimeSilent,
    applyLocalModelStatus,
    showToast: (message) => showToastRef.current(message),
    onError: (message) => setSettingsErrorMessage(message),
    translate: (key) => translateRef.current(key),
  });

  // 设置窗口主题草稿实时广播给主窗口预览
  useEffect(() => {
    if (surface !== "settings-window" || !hasInitialized.current) return;
    if (suppressedThemeDraftRef.current === themeDraft) {
      suppressedThemeDraftRef.current = null;
      return;
    }
    suppressedThemeDraftRef.current = null;
    void themePreviewSession.publish(themeDraft).catch((error: unknown) => {
      console.warn("主题预览广播失败", error);
    });
  }, [surface, themeDraft, themePreviewSession]);

  // 设置窗口编辑器排版与字体草稿实时广播给主窗口预览
  useEffect(() => {
    if (surface !== "settings-window" || !hasInitialized.current) return;
    if (suppressedEditorDraftRef.current === editorSettingsDraft) {
      suppressedEditorDraftRef.current = null;
      return;
    }
    suppressedEditorDraftRef.current = null;
    void editorPreviewSession.publish(editorSettingsDraft).catch((error: unknown) => {
      console.warn("编辑器字体预览广播失败", error);
    });
  }, [editorPreviewSession, editorSettingsDraft, surface]);

  // 应用主题 CSS（设置窗口或内嵌设置页打开时应用草稿主题）
  useLayoutEffect(() => {
    if (surface !== "settings-window") {
      return applyCustomThemeCss(themeDraft);
    }
    void syncNativeWindowTheme(themeDraft.mode);
    if (settledRevealRequestId.current === revealRequestId) {
      return applyCustomThemeCss(themeDraft);
    }
    // 冷建与热复用共用同一条「先水合、后 show」门控：
    // 主题 CSS（含自定义 CSS 预加载）应用完成后才调用 reveal，避免首帧暴露上一轮旧主题/旧草稿。
    settledRevealRequestId.current = revealRequestId;
    const pendingReveal = applyThemeBeforeWindowReveal(themeDraft, revealCurrentSettingsWindow);
    let didReveal = false;
    void pendingReveal.revealed
      .then(() => {
        didReveal = true;
      })
      .catch((error: unknown) => {
        setSettingsErrorMessage(formatActionError(error, "设置窗口显示失败。"));
      });
    return () => {
      pendingReveal.dispose();
      // React StrictMode 会重放 layout effect；未显示时允许下一次 setup 重新承担 reveal。
      if (!didReveal) settledRevealRequestId.current = -1;
    };
  }, [surface, themeDraft, revealRequestId]);

  // 本地模型进度监听
  useEffect(() => {
    return listenToLocalAiModelProgress((status) => {
      applyLocalModelStatus(status);
      if (status.status === "failed") {
        const isCancel = status.error !== null && isLocalModelDownloadCancel(status.error);
        setSettingsErrorMessage(isCancel ? null : (status.error ?? "本地模型状态更新失败。"));
      } else {
        setSettingsErrorMessage(null);
      }
    });
  }, [applyLocalModelStatus]);

  const setCloudAiEnabled = useCallback(
    (enabled: boolean) => {
      const current = aiSettingsDraftRef.current;
      if (current.cloudEnabled === enabled) return;
      setAiSettingsDraft(updateCloudAiEnabled(current, enabled));
    },
    [setAiSettingsDraft],
  );

  const setLocalAiEnabled = useCallback(
    (enabled: boolean) => {
      const current = aiSettingsDraftRef.current;
      const previousEnabled = current.localModel.enabled;
      if (previousEnabled === enabled) return;
      setAiSettingsDraft(updateLocalAiEnabled(current, enabled));
      noteLocalAiEnabledChanged(previousEnabled, enabled);
    },
    [noteLocalAiEnabledChanged, setAiSettingsDraft],
  );

  const changeLanguageDraft = useCallback(
    (nextLang: AppSettings["language"]) => {
      setLanguageDraft(nextLang);
      void changeLanguage(nextLang);
      if (surface === "settings-window") {
        void publishAppLanguagePreview(nextLang);
      }
    },
    [surface],
  );

  const restoreSavedThemePreview = useCallback(async () => {
    await themePreviewSession.publish(null);
  }, [themePreviewSession]);

  const restoreSavedEditorPreview = useCallback(async () => {
    await editorPreviewSession.publish(null);
  }, [editorPreviewSession]);

  const cancelPendingSaveConfirmation = useCallback(() => {
    cancelPendingConfirmation();
    setIsSavingSettings(false);
  }, [cancelPendingConfirmation]);

  // 卸载（内嵌关闭/窗口销毁）时同样以 cancel 结束挂起确认，避免旧 Promise 悬空或用旧闭包保存。
  useEffect(() => {
    return () => {
      cancelPendingSaveConfirmation();
    };
  }, [cancelPendingSaveConfirmation]);

  const hideSettingsWindowAfterRollback = useCallback(async () => {
    // 先取消挂起的保存确认并清空保存中状态，再执行预览回滚/隐藏，杜绝重开残留确认框。
    cancelPendingSaveConfirmation();
    const persisted = latestPersistedSettingsRef.current;
    await cancelDraftOwnedRuntimeDownload();
    await Promise.all([restoreSavedThemePreview(), restoreSavedEditorPreview()]);
    await changeLanguage(persisted.language);
    await publishAppLanguagePreview(null);
    // 取消设置时把跨窗实时预览恢复为已持久化值（不补播任何音/不震）。
    publishOperationSoundPreview(persisted.operationSoundEnabled);
    publishActivationHapticPreview(persisted.activationHapticEnabled);
    await hideCurrentSettingsWindow();
    setSettingsErrorMessage(null);
    syncDrafts(persisted);
  }, [
    cancelDraftOwnedRuntimeDownload,
    cancelPendingSaveConfirmation,
    restoreSavedEditorPreview,
    restoreSavedThemePreview,
    syncDrafts,
  ]);

  const closeSettings = useCallback(() => {
    cancelPendingSaveConfirmation();
    if (surface === "settings-window") {
      void hideSettingsWindowAfterRollback().catch((error: unknown) => {
        setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
      });
      return;
    }
    const persisted = latestPersistedSettingsRef.current;
    closeEmbedded();
    void cancelDraftOwnedRuntimeDownload();
    setSettingsErrorMessage(null);
    syncDrafts(persisted);
    publishOperationSoundPreview(persisted.operationSoundEnabled);
    publishActivationHapticPreview(persisted.activationHapticEnabled);
    void changeLanguage(persisted.language);
    void Promise.all([restoreSavedThemePreview(), restoreSavedEditorPreview()]).catch(
      (error: unknown) => {
        console.warn("主题与字体预览回滚失败", error);
      },
    );
  }, [
    cancelDraftOwnedRuntimeDownload,
    cancelPendingSaveConfirmation,
    closeEmbedded,
    hideSettingsWindowAfterRollback,
    restoreSavedEditorPreview,
    restoreSavedThemePreview,
    surface,
    syncDrafts,
  ]);

  const captureShortcutDraft = useCallback((id: string, key: string) => {
    setShortcutDrafts((current) => ({ ...current, [id]: keyboardShortcutLabel(key) }));
  }, []);

  const resetShortcutDraft = useCallback(
    (id: string) => {
      const shortcut = loadedSettings.shortcuts.find((s) => s.id === id);
      if (!shortcut) return;
      setShortcutDrafts((current) => ({
        ...current,
        [id]: keyboardShortcutLabel(shortcut.defaultKey),
      }));
    },
    [loadedSettings.shortcuts],
  );

  const saveSettings = useCallback(async () => {
    const nextAssetsDirectory = validateAssetsDirectory(assetsDirectoryDraft);
    if (!nextAssetsDirectory) {
      setSettingsErrorMessage(
        "图片资源目录必须是当前文档目录内的子目录，例如 assets 或 images/posts。",
      );
      return;
    }

    const shortcutValidation = validateShortcutDrafts({
      saved: loadedSettings.shortcuts,
      drafts: shortcutDrafts,
      translate: t as unknown as (key: string, options?: { defaultValue?: string }) => string,
      translateWithOptions: (key, options) =>
        (t as unknown as (key: string, options?: Record<string, unknown>) => string)(key, options),
    });
    if (!shortcutValidation.ok) {
      setSettingsErrorMessage(shortcutValidation.message);
      return;
    }
    const normalizedShortcuts = shortcutValidation.shortcuts;

    setIsSavingSettings(true);
    setSettingsErrorMessage(null);
    try {
      console.info("[Settings] User requested save in surface:", surface, {
        provider: aiSettingsDraft.provider,
        openaiModel: aiSettingsDraft.endpoints.openai.model,
        hasApiKey: Boolean(aiSettingsDraft.endpoints.openai.apiKey),
      });
      let nextAi = normalizeAiSettings(aiSettingsDraft);
      const destinationChange = resolveBackgroundDestinationChange(loadedSettings.ai, nextAi);
      if (destinationChange) {
        const choice = await requestConfirmation({
          title: translateWithOptionsRef.current("settings.ai.destinationChangeTitle"),
          description: translateWithOptionsRef.current("settings.ai.destinationChangeDesc", {
            origin: destinationChange.origin,
          }),
          confirmLabel: translateWithOptionsRef.current("settings.ai.destinationChangeAllow"),
          secondaryLabel: translateWithOptionsRef.current("settings.ai.destinationChangePause"),
        });
        if (choice === "cancel") return;
        if (choice === "secondary") {
          nextAi = updateAiFeature(nextAi, "backgroundProcessing", false);
          setAiSettingsDraft(updateAiFeature(aiSettingsDraft, "backgroundProcessing", false));
        }
      }
      const nextSettings: AppSettings = {
        shortcuts: normalizedShortcuts,
        assetsDirectory: nextAssetsDirectory,
        editor: normalizeEditorDisplaySettings(editorSettingsDraft),
        theme: themeDraft,
        ai: nextAi,
        update: updateSettingsDraft,
        plugins: pluginsDraft,
        language: languageDraft,
        errorReporting: errorReportingDraft,
        mcpBridge: mcpBridgeDraft,
        // 听写草稿只在授权成功后才翻成 `enabled: true`（见 DictationSettingsSection），
        // 因此在 `enablePending` 授权中点保存也不会误存未授权的开启状态。
        dictation: dictationDraft,
        operationSoundEnabled: operationSoundDraft,
        activationHapticEnabled: activationHapticDraft,
      };
      await saveAppSettings(nextSettings);
      latestPersistedSettingsRef.current = nextSettings;
      // 保存后解除草稿独占：正在进行的运行时下载继续完成。
      releaseDraftOwnership();
      await Promise.all([themePreviewSession.publish(null), editorPreviewSession.publish(null)]);
      if (surface === "settings-window") {
        void publishAppLanguagePreview(null);
      }
      // saveAppSettings 广播 listenToAppSettingsChanged，Context 会自动更新 settings
      try {
        console.info("[Settings] Save successful, closing settings surface:", surface);
        await closeSettingsSurfaceAfterSave({
          surface,
          closeEmbeddedSettings: closeEmbedded,
          closeSettingsWindow: hideCurrentSettingsWindow,
          showSavedToast: () =>
            showToast(t("toasts.settingsSaved", { defaultValue: "设置已保存。" })),
        });
      } catch (error) {
        setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
      }
    } catch (error) {
      setSettingsErrorMessage(error instanceof Error ? error.message : "设置保存失败。");
    } finally {
      setIsSavingSettings(false);
    }
  }, [
    aiSettingsDraft,
    assetsDirectoryDraft,
    closeEmbedded,
    editorSettingsDraft,
    errorReportingDraft,
    dictationDraft,
    languageDraft,
    loadedSettings.ai,
    loadedSettings.shortcuts,
    mcpBridgeDraft,
    operationSoundDraft,
    activationHapticDraft,
    pluginsDraft,
    releaseDraftOwnership,
    requestConfirmation,
    setAiSettingsDraft,
    shortcutDrafts,
    showToast,
    surface,
    t,
    themeDraft,
    themePreviewSession,
    editorPreviewSession,
    updateSettingsDraft,
  ]);

  const chooseThemeCss = useCallback(async (scheme: "light" | "dark") => {
    setSettingsErrorMessage(null);
    try {
      const file = await pickThemeCssFile();
      if (!file) return;
      rememberThemeCssFile(file);
      setThemeDraft((current) =>
        scheme === "dark"
          ? { ...current, dark: { ...current.dark, source: "custom", customCssPath: file.path } }
          : { ...current, light: { ...current.light, source: "custom", customCssPath: file.path } },
      );
    } catch (error) {
      setSettingsErrorMessage(error instanceof Error ? error.message : "主题 CSS 选择失败。");
    }
  }, []);

  const clearThemeCss = useCallback((scheme: "light" | "dark") => {
    setThemeDraft((current) =>
      scheme === "dark"
        ? { ...current, dark: { ...current.dark, source: "builtin", customCssPath: null } }
        : { ...current, light: { ...current.light, source: "builtin", customCssPath: null } },
    );
  }, []);

  const downloadLocalModel = useCallback(
    async (targetModelId?: string) => {
      const modelId = targetModelId || aiSettingsDraft.localModel.modelId;
      setSettingsErrorMessage(null);
      const existingStatus = allModelStatuses[modelId] || loadedSettings.ai.localModel;
      applyLocalModelStatus({
        ...existingStatus,
        modelId,
        status: "downloading",
        downloadedBytes: 0,
        error: null,
      });
      try {
        const status = await downloadLocalAiModel(modelId);
        applyLocalModelStatus(status);
      } catch (error) {
        if (isLocalModelDownloadCancel(error)) {
          setSettingsErrorMessage(null);
          return;
        }
        setSettingsErrorMessage(formatActionError(error, "本地模型下载失败。"));
      }
    },
    [
      aiSettingsDraft.localModel.modelId,
      allModelStatuses,
      applyLocalModelStatus,
      loadedSettings.ai.localModel,
    ],
  );

  const cancelLocalModelDownload = useCallback(
    async (targetModelId?: string) => {
      const modelId = targetModelId || aiSettingsDraft.localModel.modelId;
      setIsLocalModelActionPending(true);
      setSettingsErrorMessage(null);
      try {
        const status = await cancelLocalAiModelDownload(modelId);
        applyLocalModelStatus(status);
        showToast("本地模型下载已取消。");
      } catch (error) {
        setSettingsErrorMessage(formatActionError(error, "取消本地模型下载失败。"));
      } finally {
        setIsLocalModelActionPending(false);
      }
    },
    [aiSettingsDraft.localModel.modelId, applyLocalModelStatus, showToast],
  );

  const deleteLocalModel = useCallback(
    async (targetModelId?: string) => {
      const modelId = targetModelId || aiSettingsDraft.localModel.modelId;
      setIsLocalModelActionPending(true);
      setSettingsErrorMessage(null);
      try {
        const status = await deleteLocalAiModel(modelId);
        applyLocalModelStatus(status);
        showToast("本地模型已删除，已释放磁盘空间。");
      } catch (error) {
        setSettingsErrorMessage(formatActionError(error, "本地模型删除失败。"));
      } finally {
        setIsLocalModelActionPending(false);
      }
    },
    [aiSettingsDraft.localModel.modelId, applyLocalModelStatus, showToast],
  );

  const checkLocalModelUpdates = useCallback(async () => {
    setIsCheckingModelUpdates(true);
    try {
      const statuses = await checkLocalAiModelsRemoteUpdate();
      let updateCount = 0;

      for (const s of statuses) {
        if (s.hasUpdate) updateCount += 1;
      }
      applyModelStatusList(statuses);
      if (updateCount > 0) {
        showToast(`发现 ${updateCount} 个模型有新版本，可点击「更新模型」进行更新。`);
      } else {
        showToast("当前已是最新模型，暂无可用更新。");
      }
    } catch {
      showToast("检查模型更新失败，请稍后重试。");
    } finally {
      setIsCheckingModelUpdates(false);
    }
  }, [applyModelStatusList, showToast]);

  const runUpdateCheck = useCallback(async () => {
    setSettingsErrorMessage(null);
    await checkForUpdate();
  }, [checkForUpdate]);

  /**
   * 设置页「下载更新 / 安装并重启」。
   * 安装必须经过编辑器控制器的未保存文档确认：独立设置窗口拿不到主窗口的文档状态，
   * 因此转交主窗口执行；内嵌设置页（Web 预览降级）直接调用同一入口。
   */
  const installUpdate = useCallback(
    async (applyInMainWindow?: () => void) => {
      setSettingsErrorMessage(null);
      if (updateStatus.state === "available") {
        await downloadUpdate();
        return;
      }
      if (updateStatus.state !== "downloaded" && updateStatus.state !== "installed") return;
      if (surface === "settings-window") {
        sendUpdateCommand("apply");
        return;
      }
      applyInMainWindow?.();
    },
    [downloadUpdate, surface, updateStatus.state],
  );

  return {
    shortcutDrafts,
    assetsDirectoryDraft,
    editorSettingsDraft,
    themeDraft,
    aiSettingsDraft,
    updateSettingsDraft,
    pluginsDraft,
    mcpBridgeDraft,
    dictationDraft,
    languageDraft,
    errorReportingDraft,
    operationSoundDraft,
    activationHapticDraft,
    isLocalModelActionPending,
    systemSpecs,
    allModelStatuses,
    isCheckingModelUpdates,
    localAiRuntimeStatus,
    isLocalRuntimeActionPending,
    isCheckingRuntimeUpdate,
    draftRuntimeJobId,
    isRuntimeAutoDownloading,
    localDataSummary: localData.summary,
    isClearingLocalData: localData.isClearing,
    clearLocalData: localData.clearLocalData,
    pendingConfirmation,
    resolvePendingConfirmation,
    settingsErrorMessage,
    isSavingSettings,
    setCloudAiEnabled,
    setLocalAiEnabled,
    setAssetsDirectoryDraft,
    setEditorSettingsDraft,
    setThemeDraft,
    setAiSettingsDraft,
    setUpdateSettingsDraft,
    setPluginsDraft,
    setMcpBridgeDraft,
    setDictationDraft,
    setLanguageDraft: changeLanguageDraft,
    setErrorReportingDraft,
    setOperationSoundDraft,
    setActivationHapticDraft,
    togglePluginDraft,
    chooseThemeCss,
    clearThemeCss,
    closeSettings,
    hideSettingsWindowAfterRollback,
    captureShortcutDraft,
    resetShortcutDraft,
    saveSettings,
    downloadLocalModel,
    cancelLocalModelDownload,
    deleteLocalModel,
    checkLocalModelUpdates,
    checkLocalRuntimeUpdate,
    downloadLocalRuntime,
    cancelLocalRuntimeDownload,
    deleteLocalRuntime,
    runUpdateCheck,
    installUpdate,
  };
}
