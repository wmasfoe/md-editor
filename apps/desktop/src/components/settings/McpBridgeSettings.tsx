/**
 * @file McpBridgeSettings.tsx
 * @description 「本地连接 (MCP)」设置面板：一个 opt-in 开关 + 连接所需的最小信息。
 *
 * 端点与令牌是**运行态**信息（Rust 每次启动生成/复用），因此这里不把它们存进配置，
 * 而是按需读取 `mcp_bridge_status` 并给出可以直接粘贴进 Codex 配置的片段。
 * 面板本身不启动服务：启动/停止跟随保存后的设置广播，由主窗口的激活钩子执行。
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "@md-editor/i18n";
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
    <div className="space-y-4" data-testid="mcp-bridge-settings">
      <section className="rounded-lg border border-[var(--theme-border)] p-4">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1"
            checked={settings.enabled}
            onChange={(event) => onChange({ enabled: event.target.checked })}
            data-testid="mcp-bridge-toggle"
          />
          <span className="text-[13px] leading-[1.55]">
            <span className="block font-medium text-[var(--theme-title)]">
              {t("mcp.settings.enable")}
            </span>
            <span className="block text-[var(--theme-muted)]">{t("mcp.settings.enableHint")}</span>
          </span>
        </label>
      </section>

      {settings.enabled ? (
        <section className="rounded-lg border border-[var(--theme-border)] p-4">
          <div className="mb-2 text-[13px] font-medium text-[var(--theme-title)]">
            {t("mcp.settings.connection")}
          </div>
          {status.running ? (
            <>
              <div className="break-all font-mono text-[12px] text-[var(--theme-muted)]">
                {status.endpoint}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  className="rounded-md border border-[var(--theme-border)] px-2 py-1 text-[12px]"
                  onClick={copySnippet}
                  data-testid="mcp-bridge-copy"
                >
                  {copied ? t("mcp.settings.copied") : t("mcp.settings.copy")}
                </button>
                <span className="text-[12px] text-[var(--theme-muted)]">
                  {t("mcp.settings.codexHint")}
                </span>
              </div>
              <pre className="mt-2 max-h-[200px] overflow-auto rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg,var(--theme-surface))] p-2 font-mono text-[12px] leading-[1.5]">
                {snippet}
              </pre>
            </>
          ) : (
            <div className="text-[12px] text-[var(--theme-muted)]">
              {status.error ?? t("mcp.settings.stopped")}
            </div>
          )}
          <p className="mt-3 text-[12px] leading-[1.5] text-[var(--theme-muted)]">
            {t("mcp.settings.scopeHint")}
          </p>
        </section>
      ) : null}
    </div>
  );
}
