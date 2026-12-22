import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AiSettings } from "@md-editor/ai";
import {
  cancelLocalAiModelDownload,
  checkLocalAiModelsRemoteUpdate,
  deleteLocalAiModel,
  downloadLocalAiModel,
  listenToLocalAiModelProgress,
  mergeLocalAiModelStatus,
  readAllLocalAiModelsStatus,
  readSystemSpecs,
  type LocalAiModelCommandStatus,
  type SystemSpecs,
} from "../ai/local-ai-model";
import type { LocalAiRuntimeController } from "../ai/local-ai-runtime-controller";
import type { LocalAiRuntimeStatus } from "../ai/local-ai-runtime-state";

import {
  hideCurrentSettingsWindow,
  listenToSettingsWindowShown,
  revealCurrentSettingsWindow,
  syncNativeWindowTheme,
} from "../../desktop/settings-window";
import { sendUpdateCommand } from "../updates/update-bridge";
import {
  keyboardShortcutLabel,
  createAppThemePreviewSession,
  createAppEditorPreviewSession,
  loadAppSettings,
  listenToAppSettingsChanged,
  normalizeAiSettings,
  normalizeEditorDisplaySettings,
  normalizeShortcutKey,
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
  type ShortcutSetting,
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

const LOCAL_MODEL_CANCEL_MESSAGE = "本地模型下载已取消。";

type SettingsSurface = "main" | "settings-window";

interface UseSettingsControllerOptions {
  readonly showToast: (message: string | null) => void;
  readonly surface?: SettingsSurface;
}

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

  // 草稿状态：用已加载设置初始化，对齐 loadedSettings 变化
  const [shortcutDrafts, setShortcutDrafts] = useState<Readonly<Record<string, string>>>(() =>
    createShortcutDrafts(loadedSettings.shortcuts),
  );
  const [assetsDirectoryDraft, setAssetsDirectoryDraft] = useState(loadedSettings.assetsDirectory);
  const [editorSettingsDraft, setEditorSettingsDraft] = useState<EditorDisplaySettings>(
    loadedSettings.editor,
  );
  const [themeDraft, setThemeDraft] = useState<AppThemeSettings>(loadedSettings.theme);
  const [aiSettingsDraft, setAiSettingsDraft] = useState<AiSettings>(() => loadedSettings.ai);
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
  const [settingsErrorMessage, setSettingsErrorMessage] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isLocalModelActionPending, setIsLocalModelActionPending] = useState(false);
  const [systemSpecs, setSystemSpecs] = useState<SystemSpecs | null>(null);
  const [allModelStatuses, setAllModelStatuses] = useState<
    Record<string, LocalAiModelCommandStatus>
  >({});
  const [isCheckingModelUpdates, setIsCheckingModelUpdates] = useState(false);
  const [localAiRuntimeStatus, setLocalAiRuntimeStatus] = useState<LocalAiRuntimeStatus | null>(
    null,
  );
  const [isLocalRuntimeActionPending, setIsLocalRuntimeActionPending] = useState(false);
  const [isCheckingRuntimeUpdate, setIsCheckingRuntimeUpdate] = useState(false);
  const localRuntimeControllerRef = useRef<LocalAiRuntimeController | null>(null);
  const localRuntimeStopRef = useRef<(() => void) | null>(null);
  const localRuntimeCreationRef = useRef<Promise<LocalAiRuntimeController | null> | null>(null);
  const localRuntimeMountedRef = useRef(false);
  const hasInitialized = useRef(false);
  // 热复用：原生侧只负责「通知 + 兜底」，窗口何时可见由前端的 reveal 决定；
  // 每次 settings-window-shown 事件推进一个请求号，layout effect 据此重新承担一次 reveal。
  const [revealRequestId, setRevealRequestId] = useState(0);
  // -1 表示「尚未有 layout effect 承担过 reveal」，首次挂载（冷建）即为待 reveal 状态。
  const settledRevealRequestId = useRef(-1);
  const suppressedThemeDraftRef = useRef<AppThemeSettings | null>(null);
  const suppressedEditorDraftRef = useRef<EditorDisplaySettings | null>(null);
  const latestPersistedSettingsRef = useRef(loadedSettings);
  latestPersistedSettingsRef.current = loadedSettings;
  const [themePreviewSession] = useState(() => createAppThemePreviewSession());
  const [editorPreviewSession] = useState(() => createAppEditorPreviewSession());

  useEffect(() => {
    let cancelled = false;
    void readSystemSpecs().then((specs) => {
      if (!cancelled && specs) setSystemSpecs(specs);
    });
    void readAllLocalAiModelsStatus().then((statuses) => {
      if (!cancelled) {
        const map: Record<string, LocalAiModelCommandStatus> = {};
        for (const s of statuses) {
          map[s.modelId] = s;
        }
        setAllModelStatuses(map);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const ensureLocalRuntimeController = useCallback((): Promise<LocalAiRuntimeController | null> => {
    if (localRuntimeControllerRef.current) {
      return Promise.resolve(localRuntimeControllerRef.current);
    }
    if (!localRuntimeCreationRef.current) {
      localRuntimeCreationRef.current = import("../ai/local-ai-runtime-controller")
        .then(({ createLocalAiRuntimeController }) => {
          if (!localRuntimeMountedRef.current) return null;
          const controller = createLocalAiRuntimeController({
            setStatus: setLocalAiRuntimeStatus,
            setActionPending: setIsLocalRuntimeActionPending,
            setCheckingUpdate: setIsCheckingRuntimeUpdate,
            showToast: (message) => showToastRef.current(message),
            translate: (key) => translateRef.current(key),
          });
          localRuntimeControllerRef.current = controller;
          localRuntimeStopRef.current = controller.start();
          return controller;
        })
        .finally(() => {
          localRuntimeCreationRef.current = null;
        });
    }
    return localRuntimeCreationRef.current;
  }, []);

  // 本地推理运行时控制器按需加载：仅设置页挂载时才加载运行时桥接、事件监听与错误映射。
  useEffect(() => {
    localRuntimeMountedRef.current = true;
    void ensureLocalRuntimeController().catch((error: unknown) => {
      console.warn("本地推理运行时控制器加载失败", error);
    });
    return () => {
      localRuntimeMountedRef.current = false;
      localRuntimeStopRef.current?.();
      localRuntimeStopRef.current = null;
      localRuntimeControllerRef.current = null;
      localRuntimeCreationRef.current = null;
    };
  }, [ensureLocalRuntimeController]);

  const syncDrafts = useCallback((next: AppSettings) => {
    suppressedThemeDraftRef.current = next.theme;
    suppressedEditorDraftRef.current = next.editor;
    setShortcutDrafts(createShortcutDrafts(next.shortcuts));
    setAssetsDirectoryDraft(next.assetsDirectory);
    setEditorSettingsDraft(next.editor);
    setThemeDraft(next.theme);
    setAiSettingsDraft(next.ai);
    setUpdateSettingsDraft(next.update);
    setPluginsDraft(next.plugins);
    setMcpBridgeDraft(next.mcpBridge);
    setDictationDraft(next.dictation);
    setLanguageDraft(next.language);
    setErrorReportingDraft(next.errorReporting);
  }, []);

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

  // 跨窗口同步：settings-window 保存后，主窗口收到广播并对齐草稿
  useEffect(() => {
    if (surface !== "main") return;
    return listenToAppSettingsChanged((next) => syncDrafts(next));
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

  const applyLocalModelStatus = useCallback((status: LocalAiModelCommandStatus) => {
    // 模型状态从命令结果和进度事件两路进入，同步到全量字典与当前选中草稿
    setAllModelStatuses((prev) => ({
      ...prev,
      [status.modelId]: status,
    }));
    setAiSettingsDraft((current) => {
      if (current.localModel.modelId === status.modelId) {
        return {
          ...current,
          localModel: mergeLocalAiModelStatus(current.localModel, status),
        };
      }
      return current;
    });
  }, []);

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
        setSettingsErrorMessage(
          status.error === LOCAL_MODEL_CANCEL_MESSAGE
            ? null
            : (status.error ?? "本地模型状态更新失败。"),
        );
      } else {
        setSettingsErrorMessage(null);
      }
    });
  }, [applyLocalModelStatus]);

  const runLocalRuntimeAction = useCallback(
    async (action: (controller: LocalAiRuntimeController) => Promise<void>, label: string) => {
      try {
        const controller = await ensureLocalRuntimeController();
        if (controller) await action(controller);
      } catch (error: unknown) {
        console.warn(`${label}失败`, error);
      }
    },
    [ensureLocalRuntimeController],
  );

  const checkLocalRuntimeUpdate = useCallback(
    () => runLocalRuntimeAction((controller) => controller.checkUpdate(), "检查本地推理运行时更新"),
    [runLocalRuntimeAction],
  );

  const downloadLocalRuntime = useCallback(
    () => runLocalRuntimeAction((controller) => controller.download(), "下载本地推理运行时"),
    [runLocalRuntimeAction],
  );

  const cancelLocalRuntimeDownload = useCallback(
    () =>
      runLocalRuntimeAction((controller) => controller.cancelDownload(), "取消本地推理运行时下载"),
    [runLocalRuntimeAction],
  );

  const deleteLocalRuntime = useCallback(
    () => runLocalRuntimeAction((controller) => controller.deleteRuntime(), "删除本地推理运行时"),
    [runLocalRuntimeAction],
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

  const hideSettingsWindowAfterRollback = useCallback(async () => {
    const persisted = latestPersistedSettingsRef.current;
    await Promise.all([restoreSavedThemePreview(), restoreSavedEditorPreview()]);
    await changeLanguage(persisted.language);
    await publishAppLanguagePreview(null);
    await hideCurrentSettingsWindow();
    setSettingsErrorMessage(null);
    syncDrafts(persisted);
  }, [restoreSavedEditorPreview, restoreSavedThemePreview, syncDrafts]);

  const closeSettings = useCallback(() => {
    if (surface === "settings-window") {
      void hideSettingsWindowAfterRollback().catch((error: unknown) => {
        setSettingsErrorMessage(formatActionError(error, "设置窗口关闭失败。"));
      });
      return;
    }
    closeEmbedded();
    setSettingsErrorMessage(null);
    syncDrafts(loadedSettings);
    void changeLanguage(loadedSettings.language);
    void Promise.all([restoreSavedThemePreview(), restoreSavedEditorPreview()]).catch(
      (error: unknown) => {
        console.warn("主题与字体预览回滚失败", error);
      },
    );
  }, [
    closeEmbedded,
    hideSettingsWindowAfterRollback,
    loadedSettings,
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

    const normalizedShortcuts: ShortcutSetting[] = [];
    for (const shortcut of loadedSettings.shortcuts) {
      const key = normalizeShortcutKey(shortcutDrafts[shortcut.id] ?? shortcut.key);
      if (!key) {
        const translate = t as (key: string, options?: { defaultValue?: string }) => string;
        const localizedName = shortcut.commandId
          ? translate(`commands.titles.${shortcut.commandId}`, { defaultValue: shortcut.label })
          : shortcut.label;
        setSettingsErrorMessage(
          t("settings.shortcuts.invalidShortcutFormat", {
            name: localizedName,
            defaultValue: `"${localizedName}"快捷键格式无效，请使用 Command+Shift+B 这类组合。`,
          }),
        );
        return;
      }
      normalizedShortcuts.push({ ...shortcut, key });
    }
    const duplicate = findDuplicateShortcut(normalizedShortcuts.map((s) => s.key));
    if (duplicate) {
      setSettingsErrorMessage(
        t("settings.shortcuts.duplicateShortcut", {
          key: keyboardShortcutLabel(duplicate),
          defaultValue: `快捷键 ${keyboardShortcutLabel(duplicate)} 被重复使用。`,
        }),
      );
      return;
    }

    setIsSavingSettings(true);
    setSettingsErrorMessage(null);
    try {
      console.info("[Settings] User requested save in surface:", surface, {
        provider: aiSettingsDraft.provider,
        openaiModel: aiSettingsDraft.endpoints.openai.model,
        hasApiKey: Boolean(aiSettingsDraft.endpoints.openai.apiKey),
      });
      const nextSettings: AppSettings = {
        shortcuts: normalizedShortcuts,
        assetsDirectory: nextAssetsDirectory,
        editor: normalizeEditorDisplaySettings(editorSettingsDraft),
        theme: themeDraft,
        ai: normalizeAiSettings(aiSettingsDraft),
        update: updateSettingsDraft,
        plugins: pluginsDraft,
        language: languageDraft,
        errorReporting: errorReportingDraft,
        mcpBridge: mcpBridgeDraft,
        // 听写草稿只在授权成功后才翻成 `enabled: true`（见 DictationSettingsSection），
        // 因此在 `enablePending` 授权中点保存也不会误存未授权的开启状态。
        dictation: dictationDraft,
      };
      await saveAppSettings(nextSettings);
      latestPersistedSettingsRef.current = nextSettings;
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
    loadedSettings.shortcuts,
    mcpBridgeDraft,
    pluginsDraft,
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
        showToast(LOCAL_MODEL_CANCEL_MESSAGE);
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
      const map: Record<string, LocalAiModelCommandStatus> = {};
      let updateCount = 0;

      for (const s of statuses) {
        map[s.modelId] = s;
        if (s.hasUpdate) updateCount += 1;
      }
      setAllModelStatuses(map);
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
  }, [showToast]);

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
    isLocalModelActionPending,
    systemSpecs,
    allModelStatuses,
    isCheckingModelUpdates,
    localAiRuntimeStatus,
    isLocalRuntimeActionPending,
    isCheckingRuntimeUpdate,
    settingsErrorMessage,
    isSavingSettings,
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

function createShortcutDrafts(
  shortcuts: readonly ShortcutSetting[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(shortcuts.map((s) => [s.id, keyboardShortcutLabel(s.key)]));
}

function findDuplicateShortcut(shortcuts: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const key of shortcuts) {
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

function isLocalModelDownloadCancel(error: unknown): boolean {
  return error instanceof Error
    ? error.message.includes(LOCAL_MODEL_CANCEL_MESSAGE)
    : String(error).includes(LOCAL_MODEL_CANCEL_MESSAGE);
}
