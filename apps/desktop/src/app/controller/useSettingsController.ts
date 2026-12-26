import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { updateAiFeature, updateCloudAiEnabled, updateLocalAiEnabled } from "@md-editor/ai";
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
import { useSettingsSaveSession } from "./useSettingsSaveSession";
import { useSettingsDrafts, type SettingsDrafts } from "./useSettingsDrafts";
import { createSettingsPreviewLifecycle } from "./settings-preview-lifecycle";
import { nextPreviewOwnership } from "../settings/preview-ownership";
import {
  isLocalModelDownloadCancel,
  validateSettingsShortcuts,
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
  type AppSettings,
  type EditorDisplaySettings,
  type AppThemeSettings,
} from "../settings/app-settings";
import {
  applyCustomThemeCss,
  applyThemeBeforeWindowReveal,
  pickThemeCssFile,
  rememberThemeCssFile,
} from "../settings/theme-css";
import { formatActionError } from "@md-editor/app-ui";
import { changeLanguage, useTranslation } from "@md-editor/i18n";
import { useAppSettings } from "../settings-context";

interface UseSettingsControllerOptions {
  readonly showToast: (message: string | null) => void;
  readonly surface?: SettingsSurface;
}

function createDraftPreviewSessions(surface: SettingsSurface) {
  const ownership = surface === "settings-window" ? nextPreviewOwnership() : undefined;
  const themePreviewSession = createAppThemePreviewSession({ ownership });
  const editorPreviewSession = createAppEditorPreviewSession({ ownership });
  return {
    theme: { publish: themePreviewSession.publish, clear: () => themePreviewSession.publish(null) },
    editor: {
      publish: editorPreviewSession.publish,
      clear: () => editorPreviewSession.publish(null),
    },
  };
}

interface SettingsReopen {
  readonly isCurrent: () => boolean;
  readonly ready: Promise<boolean>;
  readonly failed: boolean;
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

  const { drafts, draftRef, setters, hydrate, beginReopenEdits, discardReopenEdits } =
    useSettingsDrafts(loadedSettings);
  const { editorSettingsDraft, themeDraft, aiSettingsDraft } = drafts;
  const {
    setShortcutDrafts,
    setAiSettingsDraft,
    setThemeDraft,
    setPluginsDraft,
    setLanguageDraft,
  } = setters;
  const [settingsErrorMessage, setSettingsErrorMessage] = useState<string | null>(null);
  const [isLocalModelActionPending, setIsLocalModelActionPending] = useState(false);
  const [systemSpecs, setSystemSpecs] = useState<SystemSpecs | null>(null);
  const [isCheckingModelUpdates, setIsCheckingModelUpdates] = useState(false);
  const {
    pendingConfirmation,
    requestConfirmation,
    resolvePendingConfirmation,
    isSavingSettings,
    resetSession,
    beginSave,
  } = useSettingsSaveSession();
  const hasInitialized = useRef(false);
  // 热复用：原生侧只负责「通知 + 兜底」，窗口何时可见由前端的 reveal 决定；
  // 每次 settings-window-shown 事件推进一个请求号，layout effect 据此重新承担一次 reveal。
  const [revealRequestId, setRevealRequestId] = useState(0);
  // -1 表示「尚未有 layout effect 承担过 reveal」，首次挂载（冷建）即为待 reveal 状态。
  const settledRevealRequestId = useRef(-1);
  const revealIntent = useRef<object | null>({});
  const suppressedThemeDraftRef = useRef<AppThemeSettings | null>(null);
  const suppressedEditorDraftRef = useRef<EditorDisplaySettings | null>(null);
  const latestPersistedSettingsRef = useRef(loadedSettings);
  useEffect(() => {
    latestPersistedSettingsRef.current = loadedSettings;
  }, [loadedSettings]);
  const [previews] = useState(() =>
    createSettingsPreviewLifecycle(() => createDraftPreviewSessions(surface)),
  );
  const reopening = useRef<SettingsReopen | null>(null);
  const savedDraft = useRef<SettingsDrafts | null>(null);

  const localRuntime = useSettingsLocalRuntime({
    showToast: (message) => showToastRef.current(message),
    translate: (key) => translateRef.current(key),
    isLocalAiEnabled: () => draftRef.current.aiSettingsDraft.localModel.enabled,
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
    (next: AppSettings, keepReopenEdits = false) => {
      suppressedThemeDraftRef.current = next.theme;
      suppressedEditorDraftRef.current = next.editor;
      if (!keepReopenEdits) resetRuntimeDraftSession();
      return hydrate({ ...next, ai: applyDiskStatusToDraft(next.ai) }, keepReopenEdits);
    },
    [applyDiskStatusToDraft, hydrate, resetRuntimeDraftSession],
  );

  const togglePluginDraft = useCallback(
    (pluginId: string, enabled: boolean) => {
      setPluginsDraft((current) => ({
        ...current,
        enabled: {
          ...current.enabled,
          [pluginId]: enabled,
        },
      }));
    },
    [setPluginsDraft],
  );

  // 设置窗口首次挂载时对齐草稿（主窗口内嵌模式每次打开时调用 syncDrafts）
  useEffect(() => {
    if (!hasLoadedSettings) return;
    if (!hasInitialized.current) {
      hasInitialized.current = true;
      previews.start();
      syncDrafts(loadedSettings);
    }
  }, [hasLoadedSettings, loadedSettings, previews, syncDrafts]);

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

  const reopenSettings = useCallback(() => {
    if (previews.isEditing) return;
    // 等待期间收到重复通知时重读设置，并保留自第一次打开以来的草稿编辑。
    if (!reopening.current) {
      resetRuntimeDraftSession();
      beginReopenEdits();
    }
    const isCurrent = resetSession();
    let failed = false;
    const ready = Promise.all([
      loadAppSettings(),
      previews.finishForReopen(isCurrent).catch((error: unknown) => {
        const message = formatActionError(error, "广播失败。");
        throw new Error(`设置预览清理失败：${message}`, { cause: error });
      }),
    ])
      .then(([latest]) => {
        if (!isCurrent()) return false;
        latestPersistedSettingsRef.current = latest;
        savedDraft.current = null;
        previews.start();
        const hydrated = syncDrafts(latest, true);
        reopening.current = null;
        setSettingsErrorMessage(null);
        void changeLanguage(hydrated.languageDraft);
        // 应用主题 CSS 后再由前端显示窗口；预览 effect 同时刷新等待期间的编辑。
        revealIntent.current = {};
        setRevealRequestId((current) => current + 1);
        return true;
      })
      .catch((error: unknown) => {
        failed = true;
        if (isCurrent()) setSettingsErrorMessage(formatActionError(error, "设置读取失败。"));
        return false;
      });
    const attempt: SettingsReopen = {
      isCurrent,
      ready,
      get failed() {
        return failed;
      },
    };
    reopening.current = attempt;
    return attempt;
  }, [beginReopenEdits, previews, resetRuntimeDraftSession, resetSession, syncDrafts]);

  useEffect(() => {
    if (surface !== "settings-window") return;
    let disposed = false;
    const stopListening = listenToSettingsWindowShown(() => {
      if (!disposed) reopenSettings();
    });
    return () => {
      disposed = true;
      stopListening?.();
    };
  }, [reopenSettings, surface]);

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

  // 热复用期间只更新草稿，旧队列排空后再从新会话发布保留的编辑。
  useEffect(() => {
    if (surface !== "settings-window" || suppressedThemeDraftRef.current === themeDraft) return;
    void previews.publish("theme", themeDraft)?.catch((error: unknown) => {
      console.warn("主题预览广播失败", error);
    });
  }, [previews, revealRequestId, surface, themeDraft]);

  useEffect(() => {
    if (surface !== "settings-window" || suppressedEditorDraftRef.current === editorSettingsDraft)
      return;
    void previews.publish("editor", editorSettingsDraft)?.catch((error: unknown) => {
      console.warn("编辑器字体预览广播失败", error);
    });
  }, [editorSettingsDraft, previews, revealRequestId, surface]);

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
    const intent = revealIntent.current;
    const pendingReveal = applyThemeBeforeWindowReveal(themeDraft, () =>
      intent && revealIntent.current === intent
        ? revealCurrentSettingsWindow()
        : Promise.resolve(false),
    );
    let didReveal = false;
    void pendingReveal.revealed
      .then(() => {
        didReveal = true;
      })
      .catch((error: unknown) => {
        if (intent && revealIntent.current === intent) {
          setSettingsErrorMessage(formatActionError(error, "设置窗口显示失败。"));
        }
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
      const current = draftRef.current.aiSettingsDraft;
      if (current.cloudEnabled === enabled) return;
      setAiSettingsDraft(updateCloudAiEnabled(current, enabled));
    },
    [draftRef, setAiSettingsDraft],
  );

  const setLocalAiEnabled = useCallback(
    (enabled: boolean) => {
      const current = draftRef.current.aiSettingsDraft;
      const previousEnabled = current.localModel.enabled;
      if (previousEnabled === enabled) return;
      setAiSettingsDraft(updateLocalAiEnabled(current, enabled));
      noteLocalAiEnabledChanged(previousEnabled, enabled);
    },
    [draftRef, noteLocalAiEnabledChanged, setAiSettingsDraft],
  );

  const changeLanguageDraft = useCallback(
    (nextLang: AppSettings["language"]) => {
      setLanguageDraft(nextLang);
      void changeLanguage(nextLang);
      if (surface === "settings-window") {
        void publishAppLanguagePreview(nextLang);
      }
    },
    [setLanguageDraft, surface],
  );

  const hideSettingsWindowAfterRollback = useCallback(async () => {
    reopening.current = null;
    discardReopenEdits();
    revealIntent.current = null;
    const isCurrent = resetSession();
    try {
      const persisted = latestPersistedSettingsRef.current;
      await cancelDraftOwnedRuntimeDownload();
      if (!isCurrent()) return;
      await previews.clear();
      if (!isCurrent()) return;
      await changeLanguage(persisted.language);
      if (!isCurrent()) return;
      await publishAppLanguagePreview(null);
      if (!isCurrent()) return;
      const hidden = await hideCurrentSettingsWindow();
      if (!isCurrent()) return;
      if (!hidden) previews.start(false);
      setSettingsErrorMessage(null);
      savedDraft.current = null;
      syncDrafts(persisted);
    } catch (error) {
      if (!isCurrent()) return;
      previews.start(false);
      setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
    }
  }, [cancelDraftOwnedRuntimeDownload, discardReopenEdits, previews, resetSession, syncDrafts]);

  const closeSettings = useCallback(() => {
    if (surface === "settings-window") {
      void hideSettingsWindowAfterRollback();
      return;
    }
    const isCurrent = resetSession();
    const persisted = latestPersistedSettingsRef.current;
    void cancelDraftOwnedRuntimeDownload();
    void previews
      .clear()
      .then(() => {
        if (!isCurrent()) return;
        savedDraft.current = null;
        setSettingsErrorMessage(null);
        syncDrafts(persisted);
        void changeLanguage(persisted.language);
        closeEmbedded();
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        previews.start(false);
        setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
      });
  }, [
    cancelDraftOwnedRuntimeDownload,
    resetSession,
    closeEmbedded,
    hideSettingsWindowAfterRollback,
    previews,
    surface,
    syncDrafts,
  ]);

  const captureShortcutDraft = useCallback(
    (id: string, key: string) => {
      setShortcutDrafts((current) => ({ ...current, [id]: keyboardShortcutLabel(key) }));
    },
    [setShortcutDrafts],
  );

  const resetShortcutDraft = useCallback(
    (id: string) => {
      const shortcut = loadedSettings.shortcuts.find((s) => s.id === id);
      if (!shortcut) return;
      setShortcutDrafts((current) => ({
        ...current,
        [id]: keyboardShortcutLabel(shortcut.defaultKey),
      }));
    },
    [loadedSettings.shortcuts, setShortcutDrafts],
  );

  const saveSettings = useCallback(async () => {
    const open = reopening.current?.failed ? reopenSettings() : reopening.current;
    if (open && (!(await open.ready) || !open.isCurrent())) return;
    let draftToPersist = draftRef.current;
    const {
      aiSettingsDraft: aiToPersist,
      assetsDirectoryDraft,
      dictationDraft,
      editorSettingsDraft: editorToPersist,
      errorReportingDraft,
      languageDraft,
      mcpBridgeDraft,
      pluginsDraft,
      shortcutDrafts,
      themeDraft: themeToPersist,
      updateSettingsDraft,
    } = draftToPersist;
    let persisted = savedDraft.current === draftToPersist;
    const { isCurrent, finish } = beginSave();
    try {
      setSettingsErrorMessage(null);
      if (!persisted) {
        const nextAssetsDirectory = validateAssetsDirectory(assetsDirectoryDraft);
        if (!nextAssetsDirectory) {
          setSettingsErrorMessage(
            "图片资源目录必须是当前文档目录内的子目录，例如 assets 或 images/posts。",
          );
          return;
        }

        console.info("[Settings] User requested save in surface:", surface, {
          provider: aiToPersist.provider,
          openaiModel: aiToPersist.endpoints.openai.model,
          hasApiKey: Boolean(aiToPersist.endpoints.openai.apiKey),
        });
        let nextAi = normalizeAiSettings(aiToPersist);
        const destinationChange = resolveBackgroundDestinationChange(
          latestPersistedSettingsRef.current.ai,
          nextAi,
        );
        if (destinationChange) {
          const choice = await requestConfirmation({
            title: translateWithOptionsRef.current("settings.ai.destinationChangeTitle"),
            description: translateWithOptionsRef.current("settings.ai.destinationChangeDesc", {
              origin: destinationChange.origin,
            }),
            confirmLabel: translateWithOptionsRef.current("settings.ai.destinationChangeAllow"),
            secondaryLabel: translateWithOptionsRef.current("settings.ai.destinationChangePause"),
          });
          if (!isCurrent() || choice === "cancel") return;
          if (choice === "secondary") {
            nextAi = updateAiFeature(nextAi, "backgroundProcessing", false);
            const unchanged = draftRef.current === draftToPersist;
            setAiSettingsDraft((current) =>
              updateAiFeature(current, "backgroundProcessing", false),
            );
            if (unchanged) draftToPersist = draftRef.current;
          }
        }
        const shortcutValidation = await validateSettingsShortcuts(
          {
            saved: latestPersistedSettingsRef.current.shortcuts,
            drafts: shortcutDrafts,
            translate: translateWithOptionsRef.current,
            translateWithOptions: translateWithOptionsRef.current,
          },
          surface === "settings-window",
        );
        if (!isCurrent()) return;
        if (!shortcutValidation.ok) {
          setSettingsErrorMessage(shortcutValidation.message);
          return;
        }
        const nextSettings: AppSettings = {
          shortcuts: shortcutValidation.shortcuts,
          assetsDirectory: nextAssetsDirectory,
          editor: normalizeEditorDisplaySettings(editorToPersist),
          theme: themeToPersist,
          ai: nextAi,
          update: updateSettingsDraft,
          plugins: pluginsDraft,
          language: languageDraft,
          errorReporting: errorReportingDraft,
          mcpBridge: mcpBridgeDraft,
          // 听写草稿只在授权成功后才翻成 `enabled: true`（见 DictationSettingsSection），
          // 因此在 `enablePending` 授权中点保存也不会误存未授权的开启状态。
          dictation: dictationDraft,
        };
        if (!isCurrent()) return;
        await saveAppSettings(nextSettings);
        if (!isCurrent()) return;
        latestPersistedSettingsRef.current = nextSettings;
        savedDraft.current = draftToPersist;
        persisted = true;
        // 保存后解除草稿独占：正在进行的运行时下载继续完成。
        releaseDraftOwnership();
      }
      revealIntent.current = null;
      await previews.clear();
      if (!isCurrent()) return;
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
          showSavedToast: () => {
            if (!isCurrent()) return;
            previews.start(false);
            showToast(t("toasts.settingsSaved", { defaultValue: "设置已保存。" }));
          },
        });
      } catch (error) {
        if (!isCurrent()) return;
        previews.start(false);
        setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
      }
    } catch (error) {
      if (!isCurrent()) return;
      previews.start(false);
      const message = formatActionError(error, "设置保存失败。");
      setSettingsErrorMessage(persisted ? `设置已保存，但预览清理失败：${message}` : message);
    } finally {
      finish();
    }
  }, [
    beginSave,
    draftRef,
    closeEmbedded,
    releaseDraftOwnership,
    reopenSettings,
    requestConfirmation,
    setAiSettingsDraft,
    showToast,
    surface,
    t,
    previews,
  ]);

  const chooseThemeCss = useCallback(
    async (scheme: "light" | "dark") => {
      setSettingsErrorMessage(null);
      try {
        const file = await pickThemeCssFile();
        if (!file) return;
        rememberThemeCssFile(file);
        setThemeDraft((current) =>
          scheme === "dark"
            ? { ...current, dark: { ...current.dark, source: "custom", customCssPath: file.path } }
            : {
                ...current,
                light: { ...current.light, source: "custom", customCssPath: file.path },
              },
        );
      } catch (error) {
        setSettingsErrorMessage(error instanceof Error ? error.message : "主题 CSS 选择失败。");
      }
    },
    [setThemeDraft],
  );

  const clearThemeCss = useCallback(
    (scheme: "light" | "dark") => {
      setThemeDraft((current) =>
        scheme === "dark"
          ? { ...current, dark: { ...current.dark, source: "builtin", customCssPath: null } }
          : { ...current, light: { ...current.light, source: "builtin", customCssPath: null } },
      );
    },
    [setThemeDraft],
  );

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
    ...drafts,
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
    setAssetsDirectoryDraft: setters.setAssetsDirectoryDraft,
    setEditorSettingsDraft: setters.setEditorSettingsDraft,
    setThemeDraft,
    setAiSettingsDraft,
    setUpdateSettingsDraft: setters.setUpdateSettingsDraft,
    setPluginsDraft,
    setMcpBridgeDraft: setters.setMcpBridgeDraft,
    setDictationDraft: setters.setDictationDraft,
    setLanguageDraft: changeLanguageDraft,
    setErrorReportingDraft: setters.setErrorReportingDraft,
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
