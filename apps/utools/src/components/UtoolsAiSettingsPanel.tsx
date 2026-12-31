/**
 * @file UtoolsAiSettingsPanel.tsx
 * @description
 * uTools 插件端 AI 设置面板组件。
 * 与桌面端 / Web 共享「AI 引擎 → 写作能力」渐进式披露层级与 `@md-editor/app-ui/settings`
 * 令牌体系：云端 AI 单卡、写作能力按云端开关平滑披露、11.5px 克制免责说明。
 */

import { useCallback, useRef, useState } from "react";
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
import { openOfficialSite } from "../utools/referral";
import { ExternalLinkIcon, InfoIcon } from "./Icons";

export interface UtoolsAiSettingsPanelProps {
  readonly aiSettings: AiSettings;
  readonly onChangeAiSettings: (next: AiSettings) => void;
  readonly onOpenDisclaimer: () => void;
  /**
   * 「云端 AI」开关拨动瞬间回调（在更新设置/展开布局前同步触发）。
   * `anchor` 为开关 DOM 元素，供宿主计算光晕圆心与当前真实主题。
   */
  readonly onCloudEnabledChange?: (enabled: boolean, anchor: HTMLElement | null) => void;
}

/** 折叠披露轨道类名：只动画 grid-template-rows，禁止动画 height。 */
const disclosureClassName =
  "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none";

export function UtoolsAiSettingsPanel({
  aiSettings,
  onChangeAiSettings,
  onOpenDisclaimer,
  onCloudEnabledChange,
}: UtoolsAiSettingsPanelProps) {
  const cloudSwitchRef = useRef<HTMLSpanElement | null>(null);
  const [testState, setTestState] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });

  // 归一化后的 AiSettings 只会保留 openai / anthropic / google 三个云端协议槽位。
  const activeProtocol: AiProtocolId = aiSettings.provider;
  const currentEndpoint = aiSettings.endpoints[activeProtocol];
  const cloudEnabled = aiSettings.cloudEnabled;

  const handleCloudEnabledChange = (checked: boolean) => {
    const anchor =
      cloudSwitchRef.current?.querySelector<HTMLElement>("input") ?? cloudSwitchRef.current;
    // 必须在 React 提交展开布局之前同步触发宿主光晕采集。
    onCloudEnabledChange?.(checked, anchor);
    onChangeAiSettings(updateCloudAiEnabled(aiSettings, checked));
    setTestState({ status: "idle", message: "" });
  };

  const handleTestConnection = useCallback(async () => {
    setTestState({ status: "testing", message: "正在测试连接..." });
    try {
      const { utoolsAiService } = await import("../utools/ai-service");
      const result: AiConnectionTestResult = await utoolsAiService.testConnection(aiSettings, {
        targetOverride: "cloud",
      });
      if (result.ok) {
        setTestState({
          status: "success",
          message: `连接成功 (延迟: ${result.latencyMs ?? 0}ms)`,
        });
      } else {
        setTestState({
          status: "error",
          message: result.message || "连接失败",
        });
      }
    } catch (error) {
      setTestState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [aiSettings]);

  return (
    <div>
      <div className="mb-4">
        <h2 className={settingsSectionTitleClassName}>AI 智能助写</h2>
        <p className={settingsDescriptionClassName}>
          支持 OpenAI、Anthropic、Google Gemini 各大协议及自定义端点，提供行内续写与语法错别字审校。
        </p>
      </div>

      {/* 一级分组 1 · AI 引擎（云端 AI 单卡） */}
      <section className={settingsModuleClassName} aria-labelledby="utools-ai-engines-title">
        <h3 id="utools-ai-engines-title" className={settingsSectionTitleClassName}>
          AI 引擎
        </h3>
        <div className={settingsCardClassName}>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>云端 AI</span>
              <span className={`block ${settingsRowDescClassName}`}>
                行内智能续写、语法与表达修复，支持多协议与自定义端点。
              </span>
            </span>
            <span ref={cloudSwitchRef} className="inline-flex shrink-0">
              <SettingsCheckboxSwitch
                checked={cloudEnabled}
                ariaLabel="云端 AI"
                testId="utools-ai-cloud-switch"
                onChange={handleCloudEnabledChange}
              />
            </span>
          </label>

          <div
            className={`${settingsRowDividerClassName} ${disclosureClassName}`}
            style={{ gridTemplateRows: cloudEnabled ? "1fr" : "0fr" }}
            data-testid="utools-ai-cloud-panel"
            data-state={cloudEnabled ? "open" : "closed"}
            aria-hidden={!cloudEnabled}
          >
            <div className="min-h-0 overflow-hidden" inert={!cloudEnabled}>
              {/* 协议选择 */}
              <label className={settingsFieldRowClassName}>
                <span className={settingsFieldLabelClassName}>协议规范</span>
                <span className={settingsFieldControlClassName}>
                  <select
                    className={settingsInputClassName}
                    value={activeProtocol}
                    onChange={(e) => {
                      onChangeAiSettings(
                        updateAiProvider(aiSettings, e.target.value as AiProtocolId),
                      );
                      setTestState({ status: "idle", message: "" });
                    }}
                  >
                    <option value="openai">OpenAI 协议 (ChatGPT / 兼容)</option>
                    <option value="anthropic">Anthropic 协议 (Claude)</option>
                    <option value="google">Google 协议 (Gemini)</option>
                  </select>
                </span>
              </label>

              {/* 快速预设（标签禁止折行） */}
              <div className={settingsFieldRowClassName}>
                <span className={`shrink-0 whitespace-nowrap ${settingsFieldLabelClassName}`}>
                  快速预设
                </span>
                <div className="flex flex-wrap items-center justify-end gap-1.5 max-[560px]:justify-start">
                  {AI_URL_PRESETS.map((preset) => {
                    const isPresetActive =
                      aiSettings.provider === preset.protocol &&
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
                        onClick={() => {
                          onChangeAiSettings(applyAiUrlPreset(aiSettings, preset.id));
                          setTestState({ status: "idle", message: "" });
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Endpoint (Base URL) */}
              <label className={settingsFieldRowClassName}>
                <span className="min-w-0 flex-1">
                  <span className={settingsFieldLabelClassName}>Endpoint (Base URL)</span>
                  <span className={`block ${settingsRowDescClassName}`}>
                    支持自定义 Base URL，可连接任意中转代理、DeepSeek、Ollama 或本地服务
                  </span>
                </span>
                <span className={settingsFieldControlClassName}>
                  <input
                    type="text"
                    className={settingsInputClassName}
                    value={currentEndpoint.baseUrl}
                    placeholder={providerEndpointPlaceholder(activeProtocol)}
                    spellCheck={false}
                    onChange={(e) => {
                      onChangeAiSettings(
                        updateAiEndpoint(aiSettings, activeProtocol, { baseUrl: e.target.value }),
                      );
                      setTestState({ status: "idle", message: "" });
                    }}
                  />
                </span>
              </label>

              {/* Model 名称 */}
              <label className={settingsFieldRowClassName}>
                <span className={settingsFieldLabelClassName}>Model 名称</span>
                <span className={settingsFieldControlClassName}>
                  <input
                    type="text"
                    className={settingsInputClassName}
                    value={currentEndpoint.model}
                    placeholder={providerModelPlaceholder(activeProtocol)}
                    spellCheck={false}
                    onChange={(e) => {
                      onChangeAiSettings(
                        updateAiEndpoint(aiSettings, activeProtocol, { model: e.target.value }),
                      );
                      setTestState({ status: "idle", message: "" });
                    }}
                  />
                </span>
              </label>

              {/* API Key */}
              <label className={settingsFieldRowClassName}>
                <span className={settingsFieldLabelClassName}>API Key</span>
                <span className={settingsFieldControlClassName}>
                  <input
                    type="password"
                    className={settingsInputClassName}
                    value={currentEndpoint.apiKey}
                    placeholder={protocolApiKeyPlaceholder(activeProtocol, currentEndpoint.baseUrl)}
                    spellCheck={false}
                    onChange={(e) => {
                      onChangeAiSettings(
                        updateAiEndpoint(aiSettings, activeProtocol, { apiKey: e.target.value }),
                      );
                      setTestState({ status: "idle", message: "" });
                    }}
                  />
                </span>
              </label>

              {/* 连接测试 */}
              <div className={settingsRowClassName}>
                <div className="min-w-0 flex-1">
                  {testState.status === "success" && (
                    <span className="text-[12px] text-[var(--theme-tip)]">{testState.message}</span>
                  )}
                  {testState.status === "error" && (
                    <span className="text-[12px] text-[var(--theme-danger-text)]">
                      {testState.message}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className={settingsSmallButtonClassName}
                  data-testid="utools-ai-test-connection"
                  onClick={handleTestConnection}
                  disabled={testState.status === "testing"}
                >
                  {testState.status === "testing" ? "测试中..." : "测试连接"}
                </button>
              </div>
            </div>
          </div>

          {/* 免责说明：11.5px 克制行内辅助说明贴于云端卡片底部 */}
          <div
            className={`${settingsRowDividerClassName} flex flex-wrap items-center gap-x-1 gap-y-0.5 px-3.5 py-2 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]`}
          >
            <span>当前处于 uTools 宿主环境，API Key 直接留存于插件本地存储。</span>
            <button
              type="button"
              onClick={onOpenDisclaimer}
              className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 text-[11.5px] leading-[1.45] text-[var(--theme-primary)] transition-colors duration-150 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
            >
              查看免责条款
            </button>
          </div>
        </div>
      </section>

      {/* 一级分组 2 · 写作能力（仅云端 AI 开启时平滑披露） */}
      <div
        className={disclosureClassName}
        style={{ gridTemplateRows: cloudEnabled ? "1fr" : "0fr" }}
        data-testid="utools-ai-capabilities-region"
        data-state={cloudEnabled ? "open" : "closed"}
        aria-hidden={!cloudEnabled}
      >
        <div className="min-h-0 overflow-hidden" inert={!cloudEnabled}>
          <section className="pt-4" aria-labelledby="utools-ai-capabilities-title">
            <h3 id="utools-ai-capabilities-title" className={settingsSectionTitleClassName}>
              写作能力
            </h3>
            <div className={settingsCardClassName}>
              <label className={`${settingsRowClassName} cursor-pointer`}>
                <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                  语法、错别字与标点修复
                </span>
                <SettingsCheckboxSwitch
                  checked={aiSettings.features.editing}
                  ariaLabel="语法、错别字与标点修复"
                  testId="utools-ai-feature-editing"
                  onChange={(checked) =>
                    onChangeAiSettings(updateAiFeature(aiSettings, "editing", checked))
                  }
                />
              </label>
              <label className={`${settingsRowClassName} cursor-pointer`}>
                <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                  AI 行内智能续写
                </span>
                <SettingsCheckboxSwitch
                  checked={aiSettings.features.continuation}
                  ariaLabel="AI 行内智能续写"
                  testId="utools-ai-feature-continuation"
                  onChange={(checked) =>
                    onChangeAiSettings(updateAiFeature(aiSettings, "continuation", checked))
                  }
                />
              </label>
            </div>
          </section>
        </div>
      </div>

      {/* 桌面端本地小模型推荐：低调的一行次级提示 */}
      <p className="mb-0 mt-4 flex flex-wrap items-center gap-1.5 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]">
        <InfoIcon className="size-3.5 shrink-0" />
        <span>需要完全离线使用本地小模型？桌面版支持</span>
        <button
          type="button"
          onClick={() => openOfficialSite("settings")}
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-[4px] border-0 bg-transparent p-0 text-[11.5px] leading-[1.45] text-[var(--theme-primary)] transition-colors duration-150 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
        >
          <span>下载原生桌面端</span>
          <ExternalLinkIcon className="size-3" />
        </button>
      </p>
    </div>
  );
}
