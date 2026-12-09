/**
 * @file McpBridgeSettings.tsx
 * @description AI 设置页内的「本地 MCP 连接」小节：一个 opt-in 开关 + 连接所需的最小信息。
 *
 * 端点与令牌是**运行态**信息（Rust 每次启动生成/复用），因此这里不把它们存进配置，
 * 而是按需读取 `mcp_bridge_status` 并给出可以直接粘贴进 Codex 配置的片段。
 * 面板本身不启动服务：启动/停止跟随保存后的设置广播，由主窗口的激活钩子执行。
 *
 * 与 AI 解耦：本小节不读取 `AiSettings`，也不受 AI 提供商 / API key / 内置 AI 开关 / 联网状态影响，
 * 它只是被摆在同一标签页里，方便用户在一个地方找到「本机能连什么」。
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
  settingsSubsectionTitleClassName,
} from "@md-editor/app-ui/settings";
import type { McpBridgeSettings as McpBridgeSettingsValue } from "../../app/settings/app-settings";
import { MCP_BRIDGE_STOPPED, readMcpBridgeStatus, type McpBridgeStatus } from "../../mcp/transport";

export interface McpBridgeSettingsProps {
  readonly settings: McpBridgeSettingsValue;
  readonly onChange: (next: McpBridgeSettingsValue) => void;
}

function buildCodexSnippet(status: McpBridgeStatus): string {
  if (!status.running || status.endpoint === null || status.token === null) return "";
  return [
    "[mcp_servers.inkpoint]",
    `url = "${status.endpoint}"`,
    `http_headers = { Authorization = "Bearer ${status.token}" }`,
  ].join("\n");
}

export function McpBridgeSettings({ settings, onChange }: McpBridgeSettingsProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<McpBridgeStatus>(MCP_BRIDGE_STOPPED);
  const [copied, setCopied] = useState(false);

  // 主窗口要等设置保存广播后才启动/停止桥，所以这里读两次：立刻一次 + 稍后一次。
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const next = await readMcpBridgeStatus();
      if (!cancelled) setStatus(next);
    };
    void load();
    const timer = setTimeout(() => void load(), 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [settings.enabled]);

  const snippet = useMemo(() => buildCodexSnippet(status), [status]);

  const copySnippet = () => {
    if (snippet.length === 0) return;
    void navigator.clipboard?.writeText(snippet).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false),
    );
  };

  return (
    <section
      className={settingsModuleClassName}
      aria-labelledby="settings-mcp-bridge-title"
      data-testid="mcp-bridge-settings"
    >
      <h2 id="settings-mcp-bridge-title" className={settingsSectionTitleClassName}>
        {t("mcp.settings.title")}
      </h2>
      <p className={settingsDescriptionClassName}>{t("mcp.settings.description")}</p>

      <div className={settingsCardClassName}>
        <label className={`${settingsRowClassName} cursor-pointer`}>
          <span className="min-w-0 flex-1">
            <span className={settingsFieldLabelClassName}>{t("mcp.settings.enable")}</span>
            <span className={`block ${settingsRowDescClassName}`}>
              {t("mcp.settings.enableHint")}
            </span>
          </span>
          <SettingsCheckboxSwitch
            checked={settings.enabled}
            onChange={(checked) => onChange({ enabled: checked })}
            testId="mcp-bridge-toggle"
          />
        </label>

        {settings.enabled ? (
          <div className={`${settingsRowClassName} flex-col items-stretch gap-2.5`}>
            <div className={settingsSubsectionTitleClassName}>{t("mcp.settings.connection")}</div>
            {status.running ? (
              <>
                <div className="break-all font-mono text-[12px] text-[var(--theme-muted)]">
                  {status.endpoint}
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    className={settingsSmallButtonClassName}
                    onClick={copySnippet}
                    data-testid="mcp-bridge-copy"
                  >
                    {copied ? t("mcp.settings.copied") : t("mcp.settings.copy")}
                  </button>
                  <span className="text-[12px] text-[var(--theme-muted)]">
                    {t("mcp.settings.codexHint")}
                  </span>
                </div>
                <pre className="m-0 max-h-[200px] overflow-auto rounded-lg bg-[var(--theme-code-bg)] p-2.5 font-mono text-[12px] leading-[1.5] text-[var(--theme-text)]">
                  {snippet}
                </pre>
              </>
            ) : (
              <div
                className="text-[12px] text-[var(--theme-muted)]"
                data-testid="mcp-bridge-connection-status"
              >
                {status.error ?? t("mcp.settings.stopped")}
              </div>
            )}
            <p className="m-0 text-[11.5px] leading-[1.5] text-[var(--theme-muted)]">
              {t("mcp.settings.scopeHint")}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
