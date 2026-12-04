/**
 * @file settings-mcp-bridge.test.ts
 * @description 「本地连接 (MCP)」开关的持久化契约：默认关闭、脏数据回落关闭、往返不丢。
 *
 * 这个开关是整套桥的 opt-in 边界：任何一次序列化把它读成 `true`，都会让本机回环端点
 * 在用户不知情时启动，因此这里逐条钉住。
 */
import { describe, expect, it } from "vitest";
import {
  createDefaultSettings,
  DEFAULT_MCP_BRIDGE_SETTINGS,
  normalizeMcpBridgeSettings,
  normalizeSettings,
  toPersistedSettings,
} from "../../src/app/settings/app-settings";

describe("normalizeMcpBridgeSettings", () => {
  it("缺省为关闭", () => {
    expect(DEFAULT_MCP_BRIDGE_SETTINGS).toEqual({ enabled: false });
    expect(normalizeMcpBridgeSettings(undefined)).toEqual({ enabled: false });
    expect(normalizeMcpBridgeSettings(null)).toEqual({ enabled: false });
  });

  it("只接受明确的布尔 true", () => {
    expect(normalizeMcpBridgeSettings({ enabled: true })).toEqual({ enabled: true });
    expect(normalizeMcpBridgeSettings({ enabled: "true" })).toEqual({ enabled: false });
    expect(normalizeMcpBridgeSettings({ enabled: 1 })).toEqual({ enabled: false });
    expect(normalizeMcpBridgeSettings({})).toEqual({ enabled: false });
    expect(normalizeMcpBridgeSettings(true)).toEqual({ enabled: true });
  });
});

describe("settings round trip", () => {
  it("出厂设置里桥是关闭的", () => {
    expect(createDefaultSettings().mcpBridge).toEqual({ enabled: false });
  });

  it("保存后重新加载仍然是开启态", () => {
    const settings = { ...createDefaultSettings(), mcpBridge: { enabled: true } };
    const persisted = toPersistedSettings(settings);
    expect(persisted.mcpBridge).toEqual({ enabled: true });
    expect(normalizeSettings(persisted).mcpBridge).toEqual({ enabled: true });
  });

  it("旧配置（没有该字段）加载后是关闭态", () => {
    const legacy = toPersistedSettings(createDefaultSettings());
    const withoutField = { ...legacy, mcpBridge: undefined };
    expect(normalizeSettings(withoutField).mcpBridge).toEqual({ enabled: false });
  });
});
