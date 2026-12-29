/**
 * @file mcp-settings-section.test.ts
 * @description 「本地 MCP 连接」迁入 AI 设置页的接线契约。
 *
 * 用户反馈是「设置菜单没必要单独开一个本地连接入口」，因此这里钉住三件事：
 * 1. 独立导航项（`integrations` 标签 + 文案）已被彻底移除，别被无声地加回来；
 * 2. 小节挂在 **AI 设置** 标签页里，且只接收 `mcpBridgeDraft`，不读任何 AI 提供商 / 密钥状态
 *    （否则「关掉 AI」会顺手把本地 MCP 一起关掉）；
 * 3. 四语文案键位齐全，标题就是用户要扫到的「本地 MCP 连接」。
 *
 * 只校验源码接线与文案；真实渲染与保存持久化由 `apps/desktop/e2e/settings-ai-mcp.spec.ts` 覆盖。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { en, ja, zh, zhHant } from "@md-editor/i18n";

const settingsDialogSource = readFileSync(
  new URL("../../../src/components/SettingsDialog.tsx", import.meta.url),
  "utf8",
);
const aiTabSource = readFileSync(
  new URL("../../../src/components/settings/AiSettingsPanel.tsx", import.meta.url),
  "utf8",
);
const mcpPanelSource = readFileSync(
  new URL("../../../src/components/settings/McpBridgeSettings.tsx", import.meta.url),
  "utf8",
);
/** 去掉注释后的代码本体：注释里可以讨论 AI 解耦，代码里不能真的引用 AI 状态。 */
const mcpPanelCode = mcpPanelSource.replaceAll(/\/\*[\s\S]*?\*\//gu, "");

const locales = { zh, "zh-Hant": zhHant, en, ja } as const;

describe("settings navigation", () => {
  it("no longer registers a standalone local-connection tab", () => {
    expect(settingsDialogSource).not.toContain('id: "integrations"');
    expect(settingsDialogSource).not.toContain("settings.tabs.integrations");
  });

  it("drops the retired navigation copy from every locale", () => {
    for (const [name, locale] of Object.entries(locales)) {
      const tabs = locale.settings.tabs as Record<string, string | undefined>;
      expect(`${name}.integrations=${tabs.integrations}`).toBe(`${name}.integrations=undefined`);
      expect(`${name}.integrationsDesc=${tabs.integrationsDesc}`).toBe(
        `${name}.integrationsDesc=undefined`,
      );
      // 扫描入口靠标签页描述，保留 AI 标签页里对本地 MCP 的提示。
      expect(tabs.aiDesc).toMatch(/MCP/u);
    }
  });
});

describe("AI tab placement", () => {
  const aiTabStart = settingsDialogSource.indexOf('id: "ai"');
  const shortcutsTabStart = settingsDialogSource.indexOf('id: "shortcuts"');
  const aiTabUse = settingsDialogSource.indexOf("<AiSettingsTab");

  it("renders the MCP section inside the AI tab panel", () => {
    expect(aiTabStart).toBeGreaterThan(-1);
    expect(shortcutsTabStart).toBeGreaterThan(aiTabStart);
    expect(aiTabUse).toBeGreaterThan(aiTabStart);
    expect(aiTabUse).toBeLessThan(shortcutsTabStart);
    expect(settingsDialogSource).toContain('import("./settings/AiSettingsPanel")');
    expect(settingsDialogSource).not.toMatch(
      /from "\.\/settings\/(AiSettingsPanel|McpBridgeSettings)"/u,
    );
    expect(aiTabSource).toMatch(
      /function AiSettingsTab[\s\S]*?<AiSettingsPanel \{\.\.\.ai\} \/>[\s\S]*?<McpBridgeSettings \{\.\.\.mcp\} \/>/u,
    );
  });

  it("keeps the section free of AI provider, key and local-model state", () => {
    const aiTabBlock = settingsDialogSource.slice(aiTabStart, shortcutsTabStart);
    expect(aiTabBlock).toMatch(
      /mcp=\{\{\s*settings: ctrl\.mcpBridgeDraft,\s*onChange: ctrl\.setMcpBridgeDraft,?\s*\}\}/u,
    );

    // 小节自身同样不碰 AI 状态，只是恰好被摆在同一标签页。
    expect(mcpPanelCode).not.toMatch(/@md-editor\/ai|AiSettings|aiSettingsDraft/u);
  });

  it("keeps the section scannable and self-describing", () => {
    expect(mcpPanelSource).toContain('t("mcp.settings.title")');
    expect(mcpPanelSource).toContain('t("mcp.settings.description")');
    expect(mcpPanelSource).toContain('data-testid="mcp-bridge-settings"');
  });
});

describe("mcp section copy", () => {
  it("has a title and description in every locale", () => {
    for (const [name, locale] of Object.entries(locales)) {
      const settings = locale.mcp.settings as Record<string, string>;
      expect(`${name}:${settings.title.length > 0}`).toBe(`${name}:true`);
      expect(`${name}:${settings.description.length > 0}`).toBe(`${name}:true`);
      expect(`${name}:${settings.enable.length > 0}`).toBe(`${name}:true`);
    }
  });

  it("names the section after the local MCP connection", () => {
    expect(zh.mcp.settings.title).toContain("MCP");
    expect(en.mcp.settings.title).toContain("MCP");
    expect(ja.mcp.settings.title).toContain("MCP");
    expect(zhHant.mcp.settings.title).toContain("MCP");
  });
});
