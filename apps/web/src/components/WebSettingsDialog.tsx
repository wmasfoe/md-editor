import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentIcon,
} from "@heroicons/react/24/outline";
import {
  AiActivationBeamOverlay,
  type AiActivationBeamTheme,
  type AiActivationBeamTrigger,
} from "@md-editor/app-ui/ai-beam";
import {
  SettingsShell,
  type SettingsTabItem,
  EditorSettingsPanel,
  AppearanceSettingsPanel,
  PluginSettingsPanel,
  ShortcutSettingsPanel,
  GeneralSettingsPanel,
  settingsDescriptionClassName,
  settingsGroupStackClassName,
  settingsModuleClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import { createBuiltInKeymaps } from "@md-editor/core";
import { mergedBuiltInKeymaps } from "@md-editor/app-ui";
import { buildWebShortcutItems } from "../lib/web-settings-shortcuts";
import { type BuiltInThemeId, type WebSettings } from "../lib/web-settings";
import { changeLanguage, useTranslation, type LanguageSetting } from "@md-editor/i18n";
import { playOperationSound, setOperationSoundEnabled } from "@md-editor/app-ui/sound";
import { resolveActiveColorScheme } from "../lib/theme-manager";
import { WebAiSettingsPanel } from "./WebAiSettingsPanel";

export interface WebSettingsDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly settings: WebSettings;
  readonly onSaveSettings: (settings: WebSettings) => void;
  readonly mode?: "wysiwyg" | "source";
  readonly onChangeMode?: (mode: "wysiwyg" | "source") => void;
  readonly onExport?: () => void;
  readonly onCopy?: () => void;
  readonly isCopied?: boolean;
  readonly onReset?: () => void;
}

interface WebAiBeamGeometry {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function WebSettingsDialog({
  open,
  onClose,
  settings,
  onSaveSettings,
  mode,
  onChangeMode,
  onExport,
  onCopy,
  isCopied,
  onReset,
}: WebSettingsDialogProps) {
  const { t } = useTranslation();
  const [localSettings, setLocalSettings] = useState<WebSettings>(settings);
  const [selectedTabIndex, setSelectedTabIndex] = useState(0);
  const shellHostRef = useRef<HTMLDivElement | null>(null);
  const beamRefractionTargetRef = useRef<HTMLElement | null>(null);
  const beamCounterRef = useRef(0);
  const [beamTrigger, setBeamTrigger] = useState<AiActivationBeamTrigger | null>(null);
  const [beamGeometry, setBeamGeometry] = useState<WebAiBeamGeometry | null>(null);
  const [beamTheme, setBeamTheme] = useState<AiActivationBeamTheme>("light");
  const [beamCancelToken, setBeamCancelToken] = useState(0);

  // 当外部 settings 改变时同步到 localSettings
  React.useEffect(() => {
    setLocalSettings(settings);
  }, [settings]);

  React.useEffect(() => {
    if (!open) {
      setBeamTrigger(null);
      setBeamGeometry(null);
    }
  }, [open]);

  const handleLanguageChange = async (lang: LanguageSetting) => {
    setLocalSettings((prev) => ({ ...prev, language: lang }));
    await changeLanguage(lang);
  };

  /**
   * 「云端 AI」开关拨动瞬间：展开布局前同步测量开关中心相对设置弹窗容器的坐标。
   * 开启时播放 full 光束；关闭时递增 cancelToken，触发 180ms 柔和淡出打断。
   */
  const handleCloudEnabledChange = useCallback(
    (enabled: boolean, anchor: HTMLElement | null) => {
      if (!enabled) {
        setBeamCancelToken((token) => token + 1);
        return;
      }
      // Web 仅有一个云端引擎：0 → 1 即首次点亮。先发提示音，不依赖光晕 DOM 是否可测。
      const firstEngineEnable = !localSettings.ai.cloudEnabled;
      beamCounterRef.current += 1;
      const triggerId = `web-ai-cloud-${beamCounterRef.current}`;
      if (firstEngineEnable) {
        playOperationSound("soft-thump", { actionId: triggerId });
      }
      const container = shellHostRef.current?.querySelector<HTMLElement>(
        "section[aria-labelledby='settings-shell-title']",
      );
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      const anchorRect = (anchor ?? container).getBoundingClientRect();
      const originX = anchorRect.left + anchorRect.width / 2 - containerRect.left;
      const originY = anchorRect.top + anchorRect.height / 2 - containerRect.top;
      beamRefractionTargetRef.current = container;
      setBeamTheme(resolveActiveColorScheme(settings.theme));
      setBeamGeometry({
        left: containerRect.left,
        top: containerRect.top,
        width: containerRect.width,
        height: containerRect.height,
      });
      setBeamTrigger({
        id: triggerId,
        originX,
        originY,
        intensity: "full",
      });
    },
    [localSettings.ai.cloudEnabled, settings.theme],
  );

  const handleBeamComplete = useCallback((triggerId: string) => {
    setBeamTrigger((prev) => (prev && prev.id === triggerId ? null : prev));
  }, []);

  const handleSave = () => {
    onSaveSettings(localSettings);
    onClose();
  };

  // 取消/关闭弹窗：把未保存的操作音效预览恢复为已持久化值（不补播任何音）。
  const handleCancel = useCallback(() => {
    setLocalSettings(settings);
    setOperationSoundEnabled(settings.operationSoundEnabled);
    onClose();
  }, [onClose, settings]);

  // 重置演示与取消共用草稿回滚：保留演示文档重置，同时不留下未保存音效/设置草稿。
  const handleReset = useCallback(() => {
    onReset?.();
    handleCancel();
  }, [handleCancel, onReset]);

  // 快捷键列表配置（只读速查表）。
  // chord 一律来自「域内表 + 宿主表」合并后的完整表：宿主派发的是其中不归编辑器的那部分，
  // 编辑器内置的（⌘/）也要显示，所以这里用完整表查 chord —— 与真正生效的键位同源。
  const shortcutsList = useMemo(
    () =>
      buildWebShortcutItems(t as (key: string, options?: { defaultValue?: string }) => string, () =>
        mergedBuiltInKeymaps(createBuiltInKeymaps()),
      ),
    [t],
  );

  const tabs: readonly SettingsTabItem[] = useMemo(
    () => [
      {
        id: "editor",
        label: t("settings.tabs.editor"),
        description: t("settings.tabs.editorDesc"),
        panel: (
          <EditorSettingsPanel
            fontSize={{
              value: localSettings.fontSize,
              onChange: (size) => setLocalSettings((prev) => ({ ...prev, fontSize: size })),
            }}
            proseFont={{
              value: localSettings.proseFontFamily,
              onChange: (fam) => setLocalSettings((prev) => ({ ...prev, proseFontFamily: fam })),
            }}
            codeFont={{
              value: localSettings.codeFontFamily,
              onChange: (fam) => setLocalSettings((prev) => ({ ...prev, codeFontFamily: fam })),
            }}
            showLineNumbers={{
              checked: localSettings.showCodeBlockLineNumbers,
              onChange: (checked) =>
                setLocalSettings((prev) => ({ ...prev, showCodeBlockLineNumbers: checked })),
            }}
            showInlineStyleMarkers={{
              checked: localSettings.showInlineStyleMarkers,
              onChange: (checked) =>
                setLocalSettings((prev) => ({ ...prev, showInlineStyleMarkers: checked })),
            }}
            enableMarkdownLint={{
              checked: localSettings.enableMarkdownLint,
              onChange: (checked) =>
                setLocalSettings((prev) => ({ ...prev, enableMarkdownLint: checked })),
            }}
            operationSound={{
              checked: localSettings.operationSoundEnabled,
              onChange: (checked) => {
                // 草稿拨动即时生效（关闭立即停余音并清空待播），取消时在 handleCancel 恢复。
                setOperationSoundEnabled(checked);
                setLocalSettings((prev) => ({ ...prev, operationSoundEnabled: checked }));
              },
            }}
            editorMode={
              onChangeMode
                ? {
                    mode: mode ?? "wysiwyg",
                    onChange: onChangeMode,
                  }
                : undefined
            }
          />
        ),
      },
      {
        id: "appearance",
        label: t("settings.tabs.appearance"),
        description: t("settings.tabs.appearanceDesc"),
        panel: (
          <AppearanceSettingsPanel
            mode={localSettings.theme}
            onChangeMode={(theme) => setLocalSettings((prev) => ({ ...prev, theme }))}
            builtInThemes={{
              lightTheme: localSettings.lightTheme,
              darkTheme: localSettings.darkTheme,
              onChangeLightTheme: (theme) =>
                setLocalSettings((prev) => ({
                  ...prev,
                  lightTheme: theme as BuiltInThemeId,
                })),
              onChangeDarkTheme: (theme) =>
                setLocalSettings((prev) => ({
                  ...prev,
                  darkTheme: theme as BuiltInThemeId,
                })),
            }}
          />
        ),
      },
      {
        id: "plugins",
        label: t("settings.tabs.plugins"),
        description: t("settings.tabs.pluginsDesc"),
        panel: (
          <PluginSettingsPanel
            plugins={localSettings.plugins}
            onTogglePlugin={(id, enabled) =>
              setLocalSettings((prev) => ({
                ...prev,
                plugins: {
                  enabled: {
                    ...prev.plugins.enabled,
                    [id]: enabled,
                  },
                },
              }))
            }
          />
        ),
      },
      {
        id: "ai",
        label: t("settings.tabs.ai"),
        description: t("settings.tabs.aiDesc"),
        panel: (
          <WebAiSettingsPanel
            ai={localSettings.ai}
            onChangeAi={(nextAi) => setLocalSettings((prev) => ({ ...prev, ai: nextAi }))}
            onCloudEnabledChange={handleCloudEnabledChange}
          />
        ),
      },
      {
        id: "shortcuts",
        label: t("settings.tabs.shortcuts"),
        description: t("settings.tabs.shortcutsDesc"),
        panel: <ShortcutSettingsPanel mode="readonly" shortcuts={shortcutsList} />,
      },
      {
        id: "general",
        label: t("settings.tabs.general"),
        description: t("settings.tabs.generalDesc"),
        panel: (
          <GeneralSettingsPanel
            language={{
              value: localSettings.language,
              onChange: handleLanguageChange,
            }}
            about={{
              description: t("web.aboutDesc"),
            }}
            extraSections={
              <div className={settingsGroupStackClassName}>
                <section
                  className={settingsModuleClassName}
                  aria-labelledby="document-settings-title"
                >
                  <div className="mb-3">
                    <h2 id="document-settings-title" className={settingsSectionTitleClassName}>
                      {t("web.documentOutput")}
                    </h2>
                    <p className={settingsDescriptionClassName}>{t("web.documentOutputDesc")}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onExport && (
                      <button
                        type="button"
                        className={settingsSmallButtonClassName}
                        onClick={onExport}
                      >
                        <span className="flex items-center gap-1.5">
                          <ArrowDownTrayIcon className="size-3.5 text-[var(--theme-muted)]" />
                          <span>{t("web.exportMarkdown")}</span>
                        </span>
                      </button>
                    )}
                    {onCopy && (
                      <button
                        type="button"
                        className={settingsSmallButtonClassName}
                        onClick={onCopy}
                      >
                        <span className="flex items-center gap-1.5">
                          {isCopied ? (
                            <>
                              <ClipboardDocumentCheckIcon className="size-3.5 text-green-500" />
                              <span className="text-green-500">{t("web.copied")}</span>
                            </>
                          ) : (
                            <>
                              <ClipboardDocumentIcon className="size-3.5 text-[var(--theme-muted)]" />
                              <span>{t("web.copyMarkdown")}</span>
                            </>
                          )}
                        </span>
                      </button>
                    )}
                  </div>
                </section>

                {onReset && (
                  <section
                    className={settingsModuleClassName}
                    aria-labelledby="reset-settings-title"
                  >
                    <div className="mb-3">
                      <h2 id="reset-settings-title" className={settingsSectionTitleClassName}>
                        {t("web.resetDemo")}
                      </h2>
                      <p className={settingsDescriptionClassName}>{t("web.resetDemoDesc")}</p>
                    </div>
                    <button
                      type="button"
                      className="h-8 rounded-lg border border-[var(--theme-danger-text)]/30 bg-[var(--theme-danger-bg)] px-3 text-xs font-medium text-[var(--theme-danger-text)] transition-colors hover:opacity-80"
                      onClick={handleReset}
                    >
                      <span className="flex items-center gap-1.5">
                        <ArrowPathIcon className="size-3.5" />
                        <span>{t("web.resetDemoButton")}</span>
                      </span>
                    </button>
                  </section>
                )}
              </div>
            }
          />
        ),
      },
    ],
    [
      handleCloudEnabledChange,
      handleReset,
      isCopied,
      localSettings,
      mode,
      onChangeMode,
      onCopy,
      onExport,
      onReset,
      shortcutsList,
      t,
    ],
  );

  return (
    <>
      <div ref={shellHostRef}>
        <SettingsShell
          variant="modal"
          open={open}
          title={t("settings.title")}
          tabs={tabs}
          selectedTabIndex={selectedTabIndex}
          onSelectTab={setSelectedTabIndex}
          onClose={handleCancel}
          onSave={handleSave}
          cancelText={t("common.cancel")}
          saveText={t("common.save")}
        />
      </div>
      {open && beamGeometry ? (
        <div
          className="pointer-events-none fixed z-[60]"
          style={{
            left: beamGeometry.left,
            top: beamGeometry.top,
            width: beamGeometry.width,
            height: beamGeometry.height,
          }}
        >
          <AiActivationBeamOverlay
            trigger={beamTrigger}
            cancelToken={beamCancelToken}
            theme={beamTheme}
            cornerRadius={16}
            refractionTargetRef={beamRefractionTargetRef}
            onComplete={handleBeamComplete}
          />
        </div>
      ) : null}
    </>
  );
}
