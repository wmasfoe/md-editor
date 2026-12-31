/**
 * @file WebAiSettingsPanel.tsx
 * @description
 * Web 端 AI 设置面板：与桌面端共享「AI 引擎 → 写作能力」渐进式披露层级。
 *
 * - 一级分组 1 · AI 引擎：仅单张「云端 AI」卡片（Web 端无本地模型/写作偏好/混合模式）；
 * - 一级分组 2 · 写作能力：仅当云端 AI 开启时以 `grid-template-rows: 0fr → 1fr` 平滑披露；
 * - 折叠区展开/收起使用 200ms 轨道过渡，禁止动画 `height`。
 */

import { useCallback, useRef, useState } from "react";
import { CheckCircleIcon, ExclamationCircleIcon } from "@heroicons/react/24/outline";
import {
  AI_URL_PRESETS,
  applyAiUrlPreset,
  protocolApiKeyPlaceholder,
  providerEndpointPlaceholder,
  providerModelPlaceholder,
  updateAiEndpoint,
  updateAiFeature,
  updateAiProvider,
  updateCloudAiEnabled,
  type AiConnectionTestResult,
  type AiProtocolId,
  type AiSettings,
} from "@md-editor/ai";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsRowDividerClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import { useTranslation } from "@md-editor/i18n";

export interface WebAiSettingsPanelProps {
  readonly ai: AiSettings;
  readonly onChangeAi: (next: AiSettings) => void;
  /**
   * 「云端 AI」开关拨动瞬间回调（在更新设置/展开布局前同步触发）。
   * `anchor` 为开关 DOM 元素，供宿主计算光晕圆心与当前真实主题。
   */
  readonly onCloudEnabledChange?: (enabled: boolean, anchor: HTMLElement | null) => void;
}

/** 折叠披露轨道的共享类名：只动画 grid-template-rows，不触碰 height。 */
const disclosureClassName = `grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none`;

export function WebAiSettingsPanel({
  ai,
  onChangeAi,
  onCloudEnabledChange,
}: WebAiSettingsPanelProps) {
  const { t } = useTranslation();
  const cloudSwitchRef = useRef<HTMLSpanElement | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiConnectionTestResult | null>(null);

  // 归一化后的 AiSettings 只会保留 openai / anthropic / google 三个云端协议槽位。
  const activeProtocol: AiProtocolId = ai.provider;
  const currentEndpoint = ai.endpoints[activeProtocol];
  const cloudEnabled = ai.cloudEnabled;

  const resetTestResult = useCallback(() => {
    setTestResult(null);
  }, []);

  const handleCloudEnabledChange = (checked: boolean) => {
    const anchor =
      cloudSwitchRef.current?.querySelector<HTMLElement>("input") ?? cloudSwitchRef.current;
    // 必须在 React 提交展开布局之前同步触发宿主光晕采集。
    onCloudEnabledChange?.(checked, anchor);
    onChangeAi(updateCloudAiEnabled(ai, checked));
    resetTestResult();
  };

  const handleApplyPreset = (presetId: (typeof AI_URL_PRESETS)[number]["id"]) => {
    onChangeAi(applyAiUrlPreset(ai, presetId));
    resetTestResult();
  };

  const handleTestConnection = useCallback(async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      // 显式指定 cloud：即使云端总开关尚未开启也直接探测当前云端协议端点。
      const { webAiService } = await import("../lib/web-ai-service");
      const result = await webAiService.testConnection(ai, { targetOverride: "cloud" });
      setTestResult(result);
    } catch (err: unknown) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : t("common.error"),
      });
    } finally {
      setIsTesting(false);
    }
  }, [ai, t]);

  return (
    <section className={settingsModuleClassName} aria-labelledby="ai-settings-title">
      <div className="mb-3">
        <h2 id="ai-settings-title" className={settingsSectionTitleClassName}>
          {t("settings.ai.title")}
        </h2>
        <p className={settingsDescriptionClassName}>{t("web.aiDesc")}</p>
      </div>

      <div className="grid">
        {/* 一级分组 1 · AI 引擎（仅云端单卡） */}
        <section aria-labelledby="ai-engines-title">
          <h3 id="ai-engines-title" className={settingsSectionTitleClassName}>
            {t("settings.ai.enginesTitle")}
          </h3>
          <div className={settingsCardClassName}>
            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>{t("settings.ai.cloudTitle")}</span>
                <span className={`block ${settingsRowDescClassName}`}>
                  {t("settings.ai.cloudDesc")}
                </span>
              </span>
              <span ref={cloudSwitchRef} className="inline-flex shrink-0">
                <SettingsCheckboxSwitch
                  checked={cloudEnabled}
                  ariaLabel={t("settings.ai.cloudTitle")}
                  testId="web-ai-cloud-switch"
                  onChange={handleCloudEnabledChange}
                />
              </span>
            </label>

            <div
              className={`${settingsRowDividerClassName} ${disclosureClassName}`}
              style={{ gridTemplateRows: cloudEnabled ? "1fr" : "0fr" }}
              data-testid="web-ai-cloud-panel"
              data-state={cloudEnabled ? "open" : "closed"}
              aria-hidden={!cloudEnabled}
            >
              <div className="min-h-0 overflow-hidden" inert={!cloudEnabled}>
                {/* 协议规范 */}
                <label className={settingsFieldRowClassName}>
                  <span className={settingsFieldLabelClassName}>{t("settings.ai.protocol")}</span>
                  <span className={settingsFieldControlClassName}>
                    <select
                      className={settingsInputClassName}
                      value={activeProtocol}
                      onChange={(event) => {
                        onChangeAi(updateAiProvider(ai, event.target.value as AiProtocolId));
                        resetTestResult();
                      }}
                    >
                      <option value="openai">{t("settings.ai.protocolOpenAi")}</option>
                      <option value="anthropic">{t("settings.ai.protocolAnthropic")}</option>
                      <option value="google">{t("settings.ai.protocolGoogle")}</option>
                    </select>
                  </span>
                </label>

                {/* 快速预设（标签禁止折行） */}
                <div className={settingsFieldRowClassName}>
                  <span className={`shrink-0 whitespace-nowrap ${settingsFieldLabelClassName}`}>
                    {t("settings.ai.presets")}
                  </span>
                  <div className="flex flex-wrap items-center justify-end gap-1.5 max-[560px]:justify-start">
                    {AI_URL_PRESETS.map((preset) => {
                      const isPresetActive =
                        ai.provider === preset.protocol &&
                        currentEndpoint.baseUrl === preset.baseUrl;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`shrink-0 whitespace-nowrap rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transform-none ${
                            isPresetActive
                              ? "bg-[var(--theme-primary-fill)] text-white"
                              : "bg-[var(--theme-control-hover)] text-[var(--theme-title)] hover:bg-[var(--theme-control-active)]"
                          }`}
                          onClick={() => handleApplyPreset(preset.id)}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Base URL */}
                <label className={settingsFieldRowClassName}>
                  <span className="min-w-0 flex-1">
                    <span className={settingsFieldLabelClassName}>{t("settings.ai.baseUrl")}</span>
                    <span className={`block ${settingsRowDescClassName}`}>
                      {t("settings.ai.customBaseUrlHint")}
                    </span>
                  </span>
                  <span className={settingsFieldControlClassName}>
                    <input
                      type="text"
                      className={settingsInputClassName}
                      value={currentEndpoint.baseUrl}
                      placeholder={providerEndpointPlaceholder(activeProtocol)}
                      spellCheck={false}
                      onChange={(event) => {
                        onChangeAi(
                          updateAiEndpoint(ai, activeProtocol, { baseUrl: event.target.value }),
                        );
                        resetTestResult();
                      }}
                    />
                  </span>
                </label>

                {/* Model */}
                <label className={settingsFieldRowClassName}>
                  <span className={settingsFieldLabelClassName}>{t("settings.ai.model")}</span>
                  <span className={settingsFieldControlClassName}>
                    <input
                      type="text"
                      className={settingsInputClassName}
                      value={currentEndpoint.model}
                      placeholder={providerModelPlaceholder(activeProtocol)}
                      spellCheck={false}
                      onChange={(event) => {
                        onChangeAi(
                          updateAiEndpoint(ai, activeProtocol, { model: event.target.value }),
                        );
                        resetTestResult();
                      }}
                    />
                  </span>
                </label>

                {/* API Key */}
                <label className={settingsFieldRowClassName}>
                  <span className={settingsFieldLabelClassName}>{t("settings.ai.apiKey")}</span>
                  <span className={settingsFieldControlClassName}>
                    <input
                      type="password"
                      className={settingsInputClassName}
                      value={currentEndpoint.apiKey}
                      placeholder={protocolApiKeyPlaceholder(
                        activeProtocol,
                        currentEndpoint.baseUrl,
                      )}
                      spellCheck={false}
                      onChange={(event) => {
                        onChangeAi(
                          updateAiEndpoint(ai, activeProtocol, { apiKey: event.target.value }),
                        );
                        resetTestResult();
                      }}
                    />
                  </span>
                </label>

                {/* 测试连接 */}
                <div className={settingsRowClassName}>
                  <div className="min-w-0 flex-1">
                    {testResult ? (
                      <span
                        className={`inline-flex items-start gap-1.5 text-[12px] leading-[1.45] ${
                          testResult.ok
                            ? "text-[var(--theme-tip)]"
                            : "text-[var(--theme-danger-text)]"
                        }`}
                      >
                        {testResult.ok ? (
                          <CheckCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <ExclamationCircleIcon
                            className="mt-0.5 size-4 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          <span className="block">{testResult.message}</span>
                          {testResult.latencyMs ? (
                            <span className="mt-0.5 block opacity-80">
                              {t("web.latency", { ms: testResult.latencyMs })}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={isTesting}
                    className={settingsSmallButtonClassName}
                    data-testid="web-ai-test-connection"
                    onClick={handleTestConnection}
                  >
                    {isTesting
                      ? t("settings.ai.testingConnection")
                      : t("settings.ai.testConnection")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 一级分组 2 · 写作能力（仅云端 AI 开启时平滑披露） */}
        <div
          className={disclosureClassName}
          style={{ gridTemplateRows: cloudEnabled ? "1fr" : "0fr" }}
          data-testid="web-ai-capabilities-region"
          data-state={cloudEnabled ? "open" : "closed"}
          aria-hidden={!cloudEnabled}
        >
          <div className="min-h-0 overflow-hidden" inert={!cloudEnabled}>
            <section className="pt-4" aria-labelledby="ai-capabilities-title">
              <h3 id="ai-capabilities-title" className={settingsSectionTitleClassName}>
                {t("settings.ai.capabilitiesTitle")}
              </h3>
              <div className={settingsCardClassName}>
                <label className={`${settingsRowClassName} cursor-pointer`}>
                  <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                    {t("settings.ai.featureEditing")}
                  </span>
                  <SettingsCheckboxSwitch
                    checked={ai.features.editing}
                    ariaLabel={t("settings.ai.featureEditing")}
                    testId="web-ai-feature-editing"
                    onChange={(checked) => onChangeAi(updateAiFeature(ai, "editing", checked))}
                  />
                </label>
                <label className={`${settingsRowClassName} cursor-pointer`}>
                  <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                    {t("settings.ai.featureContinuation")}
                  </span>
                  <SettingsCheckboxSwitch
                    checked={ai.features.continuation}
                    ariaLabel={t("settings.ai.featureContinuation")}
                    testId="web-ai-feature-continuation"
                    onChange={(checked) => onChangeAi(updateAiFeature(ai, "continuation", checked))}
                  />
                </label>
              </div>
            </section>
          </div>
        </div>
      </div>
    </section>
  );
}
