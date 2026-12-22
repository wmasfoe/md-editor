/**
 * @file CloudAiEngineCard.tsx
 * @description 云端 AI 引擎卡片：独立开关 + 渐进式披露的协议 / 预设 / 端点 / 连接测试。
 */

import { useEffect, useRef, useState } from "react";
import { CheckCircleIcon, ExclamationCircleIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  AI_URL_PRESETS,
  applyAiUrlPreset,
  updateAiEndpoint,
  updateAiProvider,
  updateCloudAiEnabled,
  type AiProtocolId,
  type AiSettings,
} from "@md-editor/ai";
import { AiActivationBeamOverlay, type AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsInputClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsRowDividerClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import { desktopAiService } from "../../app/ai/desktop-ai-service";
import type { AiEngineToggleSource } from "../../app/ai/ai-settings-beam-types";
import { createTrustedPointerGestureTracker } from "../../app/haptic/pointer-gesture";
import {
  providerEndpointPlaceholder,
  providerModelPlaceholder,
  readAiProvider,
} from "./settingsUtils";
import { CollapsibleReveal } from "./CollapsibleReveal";

export interface CloudAiEngineCardProps {
  readonly aiSettingsDraft: AiSettings;
  readonly onChangeAiSettings: (value: AiSettings) => void;
  readonly onToggleEnabled?: (enabled: boolean, source: AiEngineToggleSource) => void;
  readonly beamTrigger?: AiActivationBeamTrigger | null;
  readonly beamCancelToken?: number;
  readonly beamTheme?: "light" | "dark";
  readonly onBeamComplete?: (triggerId: string) => void;
}

const CLOUD_PROTOCOLS: readonly AiProtocolId[] = ["openai", "anthropic", "google"];

function protocolLabelKey(protocol: AiProtocolId): string {
  switch (protocol) {
    case "anthropic":
      return "settings.ai.protocolAnthropic";
    case "google":
      return "settings.ai.protocolGoogle";
    case "openai":
    default:
      return "settings.ai.protocolOpenAi";
  }
}

export function CloudAiEngineCard({
  aiSettingsDraft,
  onChangeAiSettings,
  onToggleEnabled,
  beamTrigger = null,
  beamCancelToken = 0,
  beamTheme = "light",
  onBeamComplete,
}: CloudAiEngineCardProps) {
  const { t } = useTranslation();
  const translate = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const cardRef = useRef<HTMLElement | null>(null);
  const switchRef = useRef<HTMLSpanElement | null>(null);
  const pointerGestureRef = useRef(createTrustedPointerGestureTracker());
  useEffect(() => {
    const cancelGesture = () => pointerGestureRef.current.cancel();
    window.addEventListener("blur", cancelGesture);
    return () => window.removeEventListener("blur", cancelGesture);
  }, []);
  const [testState, setTestState] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });

  const cloudEnabled = aiSettingsDraft.cloudEnabled;
  const activeProtocol: AiProtocolId = readAiProvider(aiSettingsDraft.provider);
  const currentEndpoint =
    aiSettingsDraft.endpoints[activeProtocol] ?? aiSettingsDraft.endpoints.openai;

  const handleToggle = (checked: boolean) => {
    // 0→1 成功路径才消费可信指针手势；关闭路径只清理残留，不携带 trusted 标记。
    const trustedPointerClick = checked && pointerGestureRef.current.consume();
    if (!checked) pointerGestureRef.current.cancel();
    if (onToggleEnabled) {
      onToggleEnabled(checked, {
        switchElement: switchRef.current,
        cardElement: cardRef.current,
        trustedPointerClick,
      });
      return;
    }
    onChangeAiSettings(updateCloudAiEnabled(aiSettingsDraft, checked));
  };

  const handleTestConnection = async () => {
    setTestState({ status: "testing", message: t("settings.ai.testingConnection") });
    try {
      const result = await desktopAiService.testConnection(aiSettingsDraft, {
        targetOverride: "cloud",
      });
      if (result.ok) {
        setTestState({
          status: "success",
          message: result.message || `连接成功 (延迟: ${result.latencyMs ?? 0}ms)`,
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
  };

  return (
    <section
      ref={cardRef}
      data-ai-engine-card="cloud"
      className={`${settingsCardClassName} relative`}
      aria-labelledby="cloud-ai-engine-title"
    >
      <label
        className={`${settingsRowClassName} cursor-pointer`}
        onPointerDown={(event) => {
          const nativeEvent = event.nativeEvent;
          pointerGestureRef.current.recordPointerDown(
            nativeEvent.isTrusted,
            nativeEvent.button,
            nativeEvent.isPrimary,
          );
        }}
        onClickCapture={(event) => {
          pointerGestureRef.current.recordClick(
            event.nativeEvent.isTrusted,
            event.nativeEvent.detail,
          );
        }}
        onKeyDownCapture={() => pointerGestureRef.current.cancel()}
        onPointerCancel={() => pointerGestureRef.current.cancel()}
        onPointerLeave={() => pointerGestureRef.current.cancel()}
        onBlur={() => pointerGestureRef.current.recordBlur()}
      >
        <span className="min-w-0 flex-1">
          <span id="cloud-ai-engine-title" className={settingsFieldLabelClassName}>
            {t("settings.ai.cloudTitle")}
          </span>
          <span className={`block ${settingsRowDescClassName}`}>{t("settings.ai.cloudDesc")}</span>
        </span>
        <span ref={switchRef} className="inline-flex shrink-0 items-center">
          <SettingsCheckboxSwitch
            checked={cloudEnabled}
            onChange={handleToggle}
            testId="ai-cloud-toggle"
          />
        </span>
      </label>

      <CollapsibleReveal open={cloudEnabled} className={settingsRowDividerClassName}>
        <div className="grid">
          <label className={settingsFieldRowClassName}>
            <span className={settingsFieldLabelClassName}>{t("settings.ai.protocol")}</span>
            <span className={settingsFieldControlClassName}>
              <select
                className={settingsInputClassName}
                value={activeProtocol}
                onChange={(event) => {
                  onChangeAiSettings(
                    updateAiProvider(aiSettingsDraft, readAiProvider(event.target.value)),
                  );
                  setTestState({ status: "idle", message: "" });
                }}
              >
                {CLOUD_PROTOCOLS.map((protocol) => (
                  <option key={protocol} value={protocol}>
                    {translate(protocolLabelKey(protocol))}
                  </option>
                ))}
              </select>
            </span>
          </label>

          <div className={settingsFieldRowClassName}>
            <span className={`${settingsFieldLabelClassName} shrink-0 whitespace-nowrap`}>
              {t("settings.ai.presets")}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
              {AI_URL_PRESETS.map((preset) => {
                const isPresetActive =
                  aiSettingsDraft.provider === preset.protocol &&
                  currentEndpoint.baseUrl === preset.baseUrl;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                      isPresetActive
                        ? "bg-[var(--theme-primary-fill)] text-white"
                        : "bg-[var(--theme-control-hover)] text-[var(--theme-title)] hover:bg-[var(--theme-control-active)]"
                    }`}
                    onClick={() => {
                      onChangeAiSettings(applyAiUrlPreset(aiSettingsDraft, preset.id));
                      setTestState({ status: "idle", message: "" });
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className={settingsFieldRowClassName}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>{t("settings.ai.baseUrl")}</span>
              <span className={`block ${settingsRowDescClassName}`}>
                {t("settings.ai.customBaseUrlHint")}
              </span>
            </span>
            <span className={settingsFieldControlClassName}>
              <input
                className={settingsInputClassName}
                value={currentEndpoint.baseUrl}
                onChange={(event) => {
                  onChangeAiSettings(
                    updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                      baseUrl: event.target.value,
                    }),
                  );
                  setTestState({ status: "idle", message: "" });
                }}
                placeholder={providerEndpointPlaceholder(aiSettingsDraft.provider)}
                spellCheck={false}
              />
            </span>
          </label>

          <label className={settingsFieldRowClassName}>
            <span className={settingsFieldLabelClassName}>{t("settings.ai.model")}</span>
            <span className={settingsFieldControlClassName}>
              <input
                className={settingsInputClassName}
                value={currentEndpoint.model}
                onChange={(event) => {
                  onChangeAiSettings(
                    updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                      model: event.target.value,
                    }),
                  );
                  setTestState({ status: "idle", message: "" });
                }}
                placeholder={providerModelPlaceholder(aiSettingsDraft.provider)}
                spellCheck={false}
              />
            </span>
          </label>

          <label className={settingsFieldRowClassName}>
            <span className={settingsFieldLabelClassName}>{t("settings.ai.apiKey")}</span>
            <span className={settingsFieldControlClassName}>
              <input
                type="password"
                className={settingsInputClassName}
                value={currentEndpoint.apiKey}
                onChange={(event) => {
                  onChangeAiSettings(
                    updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                      apiKey: event.target.value,
                    }),
                  );
                  setTestState({ status: "idle", message: "" });
                }}
                placeholder={t("settings.ai.apiKeyPlaceholder")}
                spellCheck={false}
              />
            </span>
          </label>

          <div className={settingsRowClassName}>
            <div className="min-w-0 flex-1">
              {testState.status === "success" ? (
                <span className="inline-flex items-center gap-1 text-[12px] text-[var(--theme-tip)]">
                  <CheckCircleIcon className="size-4 shrink-0" aria-hidden="true" />
                  {testState.message}
                </span>
              ) : testState.status === "error" ? (
                <span className="inline-flex items-center gap-1 text-[12px] text-[var(--theme-danger-text)]">
                  <ExclamationCircleIcon className="size-4 shrink-0" aria-hidden="true" />
                  {testState.message}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className={settingsSmallButtonClassName}
              onClick={() => void handleTestConnection()}
              disabled={testState.status === "testing"}
            >
              {testState.status === "testing"
                ? t("settings.ai.testingConnection")
                : t("settings.ai.testConnection")}
            </button>
          </div>
        </div>
      </CollapsibleReveal>

      <AiActivationBeamOverlay
        trigger={beamTrigger}
        cancelToken={beamCancelToken}
        theme={beamTheme}
        onComplete={onBeamComplete}
      />
    </section>
  );
}
