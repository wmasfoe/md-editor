/**
 * @file settings-ai-mcp.spec.ts
 * @description 「本地 MCP 连接」作为 AI 设置内小节的浏览器实测（Tauri mock 环境）。
 *
 * 覆盖：
 * - 侧边导航不再有独立的「本地连接」入口（也是这次用户追问的本体）；
 * - AI 设置标签页里，AI 选项与本地 MCP 小节可以同时看到、同时操作；
 * - 开关打开后才出现连接配置区，且保存后重新加载仍然是开启态（持久化）。
 *
 * 限制：浏览器模式没有 Tauri 传输层，`mcp_bridge_status` 恒为停止态，因此这里只能验证
 * 「连接配置区出现 + 停止态提示」；真实回环端点/令牌片段需要在原生应用里手工确认，
 * 见 `docs/agent/architecture/local_mcp_bridge.md`。
 */
import { expect, test } from "@playwright/test";

const SETTINGS_URL = "/?window=settings";
// 导航标签简化为「AI」，分区标题仍是「AI 设置」（与设置页分组一致）。
const AI_TAB = "AI";
const AI_SECTION_TITLE = "AI 设置";
const MCP_SECTION_TITLE = "本地 MCP 连接";
const MCP_STOPPED_HINT = "本地 MCP 连接尚未启动";

test.describe("settings: local MCP connection inside AI settings", () => {
  test("S-MCP-1: standalone local-connection entry is gone, MCP section sits in AI settings", async ({
    page,
  }) => {
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();

    // 导航项：编辑/外观/插件/AI/快捷键/更新/通用，没有独立的本地连接。
    const tabList = page.getByRole("tablist", { name: "设置" });
    await expect(tabList.getByRole("tab")).toHaveCount(7);
    await expect(page.getByRole("tab", { name: "本地连接", exact: true })).toHaveCount(0);
    await expect(page.getByText("本地连接", { exact: true })).toHaveCount(0);

    await page.getByRole("tab", { name: AI_TAB, exact: true }).click();
    // AI 选项与 MCP 小节在同一个标签页里同时可见可用。
    await expect(page.getByRole("heading", { name: AI_SECTION_TITLE, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: MCP_SECTION_TITLE, exact: true })).toBeVisible();
    await expect(page.getByText("语法、标点修复", { exact: true })).toBeVisible();
    const aiToggle = page.getByRole("checkbox", { name: "语法、标点修复" });
    await expect(aiToggle).toBeChecked();

    // 默认关闭：没有连接配置区。
    const mcpToggle = page.getByTestId("mcp-bridge-toggle");
    await expect(mcpToggle).not.toBeChecked();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toHaveCount(0);

    // 打开开关 → 立刻出现连接配置区（本浏览器环境为停止态提示）。
    await mcpToggle.check();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toContainText(MCP_STOPPED_HINT);
    await expect(mcpToggle).toBeChecked();

    // 同一页里 AI 选项仍然可操作（互不干扰）。
    await aiToggle.uncheck();
    await expect(aiToggle).not.toBeChecked();
    await expect(mcpToggle).toBeChecked();
  });

  test("S-MCP-2: AI option and MCP switch are saved together and survive a reload", async ({
    page,
  }) => {
    await page.goto(SETTINGS_URL);
    await page.getByRole("tab", { name: AI_TAB, exact: true }).click();

    const aiToggle = page.getByRole("checkbox", { name: "语法、标点修复" });
    const mcpToggle = page.getByTestId("mcp-bridge-toggle");
    await expect(aiToggle).toBeChecked();
    await expect(mcpToggle).not.toBeChecked();

    await aiToggle.uncheck();
    await mcpToggle.check();
    await page.getByRole("button", { name: "保存", exact: true }).click();

    await page.reload();
    await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: AI_TAB, exact: true }).click();

    await expect(page.getByTestId("mcp-bridge-toggle")).toBeChecked();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toContainText(MCP_STOPPED_HINT);
    await expect(page.getByRole("checkbox", { name: "语法、标点修复" })).not.toBeChecked();
  });
});
