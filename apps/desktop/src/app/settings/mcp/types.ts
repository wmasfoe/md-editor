/**
 * @fileoverview 本地 MCP 桥设置模型（opt-in 开关）
 *
 * 默认**关闭**：桥会在本机回环端口上暴露「读取当前选区 / 提交替换」两个操作，
 * 只有用户显式打开后才会启动。设置里只存这一个开关；端点与令牌是运行态信息，
 * 由 Rust 侧生成并通过 `mcp_bridge_status` 读取，不写进配置文件。
 */

export interface McpBridgeSettings {
  /** 是否允许 Codex 等 MCP 客户端连接本机的 Inkpoint。 */
  readonly enabled: boolean;
}

export const DEFAULT_MCP_BRIDGE_SETTINGS: McpBridgeSettings = Object.freeze({
  enabled: false,
});

/** 容忍旧配置 / 部分写入 / 非布尔值：任何一个都无法表达成 `true` 时回落为关闭。 */
export function normalizeMcpBridgeSettings(input: unknown): McpBridgeSettings {
  if (typeof input === "boolean") {
    return { enabled: input };
  }
  if (typeof input !== "object" || input === null) {
    return DEFAULT_MCP_BRIDGE_SETTINGS;
  }
  const enabled = (input as { enabled?: unknown }).enabled;
  return { enabled: enabled === true };
}
